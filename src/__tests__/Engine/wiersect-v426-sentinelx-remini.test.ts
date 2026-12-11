import { afterEach, describe, expect, it } from '@jest/globals'
import { renderQrPng } from '../../Qr'
import { createSentinelXClient, SentinelXApiError, sentinelxPlugin } from '../../SentinelX'
import { createWiersectTestHarness } from '../../Testing'

const jsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	})

describe('@wiersect/wacore v4.2.6 SentinelX SOTA Remini suite (remini, remini-face, remini-anime)', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('supports tools.remini, tools.reminiFace (with optional fidelity 0.0-1.0 & async 202 polling), and tools.reminiAnime', async () => {
		const samplePng = renderQrPng('sota-remini', { scale: 2, margin: 1 })
		let uploadCount = 0
		let facePolls = 0
		const requests: Array<{ path: string; body: Record<string, unknown> }> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/upload') {
				uploadCount++
				const form = init?.body as FormData
				if (!form.get('file')) {
					return jsonResponse({ status: false, message: 'The file field is required.' }, 422)
				}

				return jsonResponse({
					status: true,
					data: { url: `https://tools.sentinelx.me/file/in-${uploadCount}.png` }
				})
			}

			if (parsed.pathname === '/api/v1/tools/remini') {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>
				requests.push({ path: parsed.pathname, body })
				return jsonResponse({
					status: true,
					cost: 10,
					quota_left: 90,
					data: { url: 'https://tools.sentinelx.me/file/out-ultrasharp.png', mime: 'image/png' }
				})
			}

			if (parsed.pathname === '/api/v1/tools/remini-face') {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>
				requests.push({ path: parsed.pathname, body })
				if (body.fidelity === 0.45) {
					return jsonResponse({ type: 'async', job_id: 'job-face-1', endpoint: '/api/tools/remini-face' }, 202)
				}

				return jsonResponse({
					status: true,
					cost: 12,
					quota_left: 78,
					data: { url: 'https://tools.sentinelx.me/file/out-codeformer.png', mime: 'image/png' }
				})
			}

			if (parsed.pathname === '/api/v1/job-status' && parsed.searchParams.get('job_id') === 'job-face-1') {
				facePolls++
				if (facePolls < 2) {
					return jsonResponse({ status: 'processing', job_id: 'job-face-1' }, 202)
				}

				return jsonResponse({
					status: true,
					cost: 12,
					quota_left: 66,
					data: {
						result: {
							url: 'https://tools.sentinelx.me/file/out-codeformer-async.png',
							mime: 'image/png'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/tools/remini-anime') {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>
				requests.push({ path: parsed.pathname, body })
				return jsonResponse({
					status: true,
					cost: 10,
					quota_left: 56,
					data: { url: 'https://tools.sentinelx.me/file/out-anime.png', mime: 'image/png' }
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		const sx = createSentinelXClient({
			apiKey: 'sx_remini_key',
			pollIntervalMs: 50,
			fetchImpl: mockFetch
		})

		// 1. 4x-UltraSharp general photo HD
		const rPhoto = await sx.tools.remini(samplePng)
		expect(rPhoto.url).toBe('https://tools.sentinelx.me/file/out-ultrasharp.png')
		expect(rPhoto.cost).toBe(10)
		expect(rPhoto.quotaLeft).toBe(90)

		// 2. CodeFormer HD face (default fidelity omitted)
		const rFaceDefault = await sx.tools.reminiFace(samplePng)
		expect(rFaceDefault.url).toBe('https://tools.sentinelx.me/file/out-codeformer.png')
		expect(rFaceDefault.cost).toBe(12)

		// 3. CodeFormer HD face (numeric fidelity arg)
		await sx.tools.reminiFace(samplePng, 0.8)

		// 4. CodeFormer HD face (options object + async 202 polling)
		const rFaceAsync = await sx.tools.reminiFace(samplePng, { fidelity: 0.45 })
		expect(rFaceAsync.url).toBe('https://tools.sentinelx.me/file/out-codeformer-async.png')
		expect(rFaceAsync.jobId).toBe('job-face-1')
		expect(rFaceAsync.cost).toBe(12)
		expect(facePolls).toBe(2)

		// 5. RealESRGAN Anime & Game 4x upscaler
		const rAnime = await sx.tools.reminiAnime(samplePng)
		expect(rAnime.url).toBe('https://tools.sentinelx.me/file/out-anime.png')
		expect(rAnime.cost).toBe(10)

		expect(requests).toEqual([
			{ path: '/api/v1/tools/remini', body: { url: 'https://tools.sentinelx.me/file/in-1.png' } },
			{ path: '/api/v1/tools/remini-face', body: { url: 'https://tools.sentinelx.me/file/in-2.png' } },
			{ path: '/api/v1/tools/remini-face', body: { url: 'https://tools.sentinelx.me/file/in-3.png', fidelity: 0.8 } },
			{ path: '/api/v1/tools/remini-face', body: { url: 'https://tools.sentinelx.me/file/in-4.png', fidelity: 0.45 } },
			{ path: '/api/v1/tools/remini-anime', body: { url: 'https://tools.sentinelx.me/file/in-5.png' } }
		])

		// 6. Invalid fidelity rejected client-side BEFORE uploading or spending quota
		const uploadsBeforeInvalid = uploadCount
		await expect(sx.tools.reminiFace(samplePng, -0.1)).rejects.toBeInstanceOf(SentinelXApiError)
		await expect(sx.tools.reminiFace(samplePng, 1.2)).rejects.toMatchObject({ statusCode: 400 })
		await expect(sx.tools.reminiFace(samplePng, { fidelity: Number.NaN })).rejects.toMatchObject({ statusCode: 400 })
		expect(uploadCount).toBe(uploadsBeforeInvalid)
	})

	it('wires !reminiface [fidelity] and !reminianime commands in sentinelxPlugin with clean teardown', async () => {
		const samplePng = renderQrPng('plugin-remini', { scale: 2, margin: 1 })
		const seenBodies: Array<{ path: string; body: Record<string, unknown> }> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/upload') {
				return jsonResponse({ status: true, data: { url: 'https://tools.sentinelx.me/file/in.png' } })
			}

			if (parsed.pathname === '/api/v1/tools/remini-face' || parsed.pathname === '/api/v1/tools/remini-anime') {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>
				seenBodies.push({ path: parsed.pathname, body })
				return jsonResponse({
					status: true,
					data: { url: 'https://tools.sentinelx.me/file/hd-result.png', mime: 'image/png' }
				})
			}

			if (parsed.pathname === '/file/hd-result.png') {
				return new Response(new Uint8Array(samplePng), {
					status: 200,
					headers: { 'Content-Type': 'image/png' }
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		const harness = createWiersectTestHarness({
			sentinelx: { apiKey: 'sx_plugin_remini', fetchImpl: mockFetch }
		})
		cleanups.push(() => harness.close())

		harness.client.router.use(async (ctx, next) => {
			ctx.download = async () => samplePng
			await next()
		})

		await harness.client.register(sentinelxPlugin({ categories: ['tools'] }))

		const injectImageCommand = (id: string, caption: string) =>
			harness.injectRaw({
				key: { remoteJid: '628111@s.whatsapp.net', id, fromMe: false },
				message: {
					imageMessage: {
						caption,
						mimetype: 'image/png'
					}
				}
			})

		// Invalid fidelity is rejected politely without calling the API
		harness.clearOutbox()
		await injectImageCommand('IMG-1', '!reminiface 2.5')
		expect((harness.lastSent()?.content as { text?: string })?.text).toContain('0.0')
		expect(seenBodies).toHaveLength(0)

		// Valid !reminiface 0.75 sends HD face Buffer
		harness.clearOutbox()
		await injectImageCommand('IMG-2', '!reminiface 0.75')
		const faceOut = await harness.waitForOutbox(entry => 'image' in entry.content)
		expect(Buffer.isBuffer((faceOut.content as { image?: unknown }).image)).toBe(true)
		expect((faceOut.content as { caption?: string }).caption).toContain('CodeFormer')

		// Valid !reminianime sends HD anime Buffer
		harness.clearOutbox()
		await injectImageCommand('IMG-3', '!reminianime')
		const animeOut = await harness.waitForOutbox(entry => 'image' in entry.content)
		expect(Buffer.isBuffer((animeOut.content as { image?: unknown }).image)).toBe(true)
		expect((animeOut.content as { caption?: string }).caption).toContain('RealESRGAN')

		expect(seenBodies).toEqual([
			{ path: '/api/v1/tools/remini-face', body: { url: 'https://tools.sentinelx.me/file/in.png', fidelity: 0.75 } },
			{ path: '/api/v1/tools/remini-anime', body: { url: 'https://tools.sentinelx.me/file/in.png' } }
		])

		// Clean plugin teardown removes new commands
		expect(await harness.client.unregister('wiersect:sentinelx')).toBe(true)
		expect(harness.client.router.getCommands().some(c => c.name === 'reminiface' || c.name === 'reminianime')).toBe(
			false
		)
	})
})
