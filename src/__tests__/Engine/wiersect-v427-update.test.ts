import { afterEach, describe, expect, it } from '@jest/globals'
import { WIERSECT_VERSION } from '../../Branding'
import { DEFAULT_CONNECTION_CONFIG } from '../../Defaults'
import { renderQrPng } from '../../Qr'
import type { SentinelXGameName, SentinelXGameQuestion } from '../../SentinelX'
import { createSentinelXClient, extractGameQuestion, sentinelxPlugin } from '../../SentinelX'
import { createWiersectTestHarness } from '../../Testing'

const jsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	})

describe('@wiersect/wacore v4.2.7 WA Web sync & SentinelX native local API update', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('syncs WhatsApp Web protocol version to [2, 3000, 1058683571] and exposes valid semver WIERSECT_VERSION', () => {
		expect(WIERSECT_VERSION).toMatch(/^4\.2\.\d+$/)
		expect(DEFAULT_CONNECTION_CONFIG.version).toEqual([2, 3000, 1058683571])
	})

	it('uses POST /api/v1/ai-image by default and supports direct multipart upload via directUpload & invokeMultipart()', async () => {
		const samplePng = renderQrPng('v427-multipart', { scale: 2, margin: 1 })
		let uploadCount = 0
		let pollCount = 0
		const recorded: Array<{
			method: string
			path: string
			isFormData: boolean
			fields?: Record<string, string>
			hasFile?: boolean
			jsonBody?: Record<string, unknown>
		}> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))
			const method = init?.method ?? 'GET'

			if (parsed.pathname === '/api/v1/upload') {
				uploadCount++
				return jsonResponse({
					status: true,
					data: { url: `https://tools.sentinelx.me/file/temp-${uploadCount}.png` }
				})
			}

			if (parsed.pathname === '/api/v1/job-status' && parsed.searchParams.get('job_id') === 'job-mp-face') {
				pollCount++
				if (pollCount < 2) {
					return jsonResponse({ status: 'processing', job_id: 'job-mp-face' }, 202)
				}

				return jsonResponse({
					status: true,
					cost: 12,
					quota_left: 88,
					data: {
						result: {
							url: 'https://tools.sentinelx.me/file/face-direct.png',
							mime: 'image/png',
							mode: 'remini-face',
							model: 'CodeFormer + YuNet',
							faces_restored: 3
						}
					}
				})
			}

			if (init?.body instanceof FormData) {
				const fields: Record<string, string> = {}
				let hasFile = false
				init.body.forEach((value, key) => {
					if (key === 'file' && typeof value !== 'string') {
						hasFile = true
					} else if (typeof value === 'string') {
						fields[key] = value
					}
				})
				recorded.push({ method, path: parsed.pathname, isFormData: true, fields, hasFile })

				if (parsed.pathname === '/api/v1/tools/remini-face') {
					return jsonResponse({ type: 'async', job_id: 'job-mp-face', endpoint: '/api/tools/remini-face' }, 202)
				}

				return jsonResponse({
					status: true,
					cost: parsed.pathname === '/api/v1/ai-image' ? 40 : 10,
					quota_left: 50,
					data: {
						url: `https://tools.sentinelx.me/file${parsed.pathname.replace('/api/v1', '')}.png`,
						mime: 'image/png',
						summary: 'Background dihapus + outline stiker putih'
					}
				})
			}

			const jsonBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
			recorded.push({ method, path: parsed.pathname, isFormData: false, jsonBody })

			return jsonResponse({
				status: true,
				cost: 40,
				quota_left: 60,
				data: {
					url: 'https://tools.sentinelx.me/file/ai-edit-json.png',
					mime: 'image/png',
					summary: 'Gaya cyberpunk + bokeh DSLR diterapkan',
					edits: ['style:cyberpunk', 'bokeh']
				}
			})
		}

		const sx = createSentinelXClient({
			apiKey: 'sx_v427_key',
			pollIntervalMs: 50,
			fetchImpl: mockFetch
		})

		// 1. Default ai.editImage: uploads via /upload then sends POST JSON { url, prompt }
		const jsonEdit = await sx.ai.editImage(samplePng, 'gaya cyberpunk + bokeh DSLR')
		expect(uploadCount).toBe(1)
		expect(jsonEdit.url).toBe('https://tools.sentinelx.me/file/ai-edit-json.png')
		expect(jsonEdit.data.summary).toBe('Gaya cyberpunk + bokeh DSLR diterapkan')
		expect(jsonEdit.cost).toBe(40)
		expect(recorded[0]).toEqual({
			method: 'POST',
			path: '/api/v1/ai-image',
			isFormData: false,
			jsonBody: {
				url: 'https://tools.sentinelx.me/file/temp-1.png',
				prompt: 'gaya cyberpunk + bokeh DSLR'
			}
		})

		// 2. Direct multipart ai.editImage: single POST FormData (no extra /upload round-trip)
		const directEdit = await sx.ai.editImage(samplePng, 'hapus bg lalu kasih outline stiker', { directUpload: true })
		expect(uploadCount).toBe(1)
		expect(directEdit.data.summary).toBe('Background dihapus + outline stiker putih')
		expect(recorded[1]).toEqual({
			method: 'POST',
			path: '/api/v1/ai-image',
			isFormData: true,
			hasFile: true,
			fields: { prompt: 'hapus bg lalu kasih outline stiker' }
		})

		// 3. Direct multipart reminiFace with fidelity + async 202 polling + faces_restored
		const directFace = await sx.tools.reminiFace(samplePng, { fidelity: 0.65, directUpload: true })
		expect(uploadCount).toBe(1)
		expect(pollCount).toBe(2)
		expect(directFace.url).toBe('https://tools.sentinelx.me/file/face-direct.png')
		expect(directFace.data.faces_restored).toBe(3)
		expect(directFace.data.model).toBe('CodeFormer + YuNet')
		expect(recorded[2]).toEqual({
			method: 'POST',
			path: '/api/v1/tools/remini-face',
			isFormData: true,
			hasFile: true,
			fields: { fidelity: '0.65' }
		})

		// 4. Direct multipart remini, reminiAnime, and generic invokeMultipart()
		await sx.tools.remini(samplePng, { directUpload: true })
		await sx.tools.reminiAnime(samplePng, { directUpload: true })
		await sx.invokeMultipart('tools/removebg', samplePng, { format: 'png' })
		expect(uploadCount).toBe(1)
		expect(recorded.slice(3).map(r => ({ path: r.path, isFormData: r.isFormData, hasFile: r.hasFile }))).toEqual([
			{ path: '/api/v1/tools/remini', isFormData: true, hasFile: true },
			{ path: '/api/v1/tools/remini-anime', isFormData: true, hasFile: true },
			{ path: '/api/v1/tools/removebg', isFormData: true, hasFile: true }
		])
		expect(recorded[5]?.fields).toEqual({ format: 'png' })
	})

	it('extracts native stalker.whatsappBusiness foto_profil and upgraded iTunes / Wikimedia game media URLs', async () => {
		const mockFetch: typeof fetch = async input => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/stalker/whatsapp-busines-info') {
				return jsonResponse({
					status: true,
					data: {
						number: parsed.searchParams.get('number'),
						e164: '+6281234567890',
						country: 'Indonesia',
						operator: 'Telkomsel',
						account_type: 'Official Business Account',
						is_business: true,
						is_official: true,
						nama_bisnis: 'Wiersect Labs',
						foto_profil: 'https://pps.whatsapp.net/v/t61.24694-24/avatar'
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebaklagu') {
				return jsonResponse({
					status: true,
					data: {
						data: {
							soal: 'Tebak judul lagu dari cuplikan audio berikut!',
							jawaban: 'Laskar Pelangi',
							artist: 'Nidji',
							audio: 'https://audio-ssl.itunes.apple.com/itunes-assets/Music/v4/sample/mzaf_12345.plus.aac.p.m4a'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebakkabupaten') {
				return jsonResponse({
					status: true,
					data: {
						data: {
							soal: 'Kabupaten manakah pemilik lambang resmi ini?',
							jawaban: 'Kabupaten Bandung',
							img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Lambang_Kabupaten_Bandung.png'
						}
					}
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		const sx = createSentinelXClient({ apiKey: 'sx_native_key', fetchImpl: mockFetch })

		const waBiz = await sx.stalker.whatsappBusiness('081234567890')
		expect(waBiz.data.nama_bisnis).toBe('Wiersect Labs')
		expect(waBiz.data.is_official).toBe(true)
		expect(waBiz.data.operator).toBe('Telkomsel')
		expect(waBiz.url).toBe('https://pps.whatsapp.net/v/t61.24694-24/avatar')
		expect(waBiz.mime).toBe('image/jpeg')

		const lagu = await sx.games.play('tebaklagu')
		expect(lagu.url).toContain('audio-ssl.itunes.apple.com')
		expect(lagu.mime).toBe('audio/mp4')
		const qLagu = extractGameQuestion(lagu)
		expect(qLagu.audio).toBe(lagu.url)
		expect(qLagu.mediaUrl).toBe(lagu.url)
		expect(qLagu.jawaban).toBe('Laskar Pelangi')

		const kab = await sx.games.play('tebakkabupaten')
		expect(kab.url).toContain('commons.wikimedia.org/wiki/Special:FilePath/')
		expect(kab.mime).toBe('image/png')
		const qKab = extractGameQuestion(kab)
		expect(qKab.img).toBe(kab.url)
		expect(qKab.jawaban).toBe('Kabupaten Bandung')
	})

	it('wires !editimg, faces_restored caption on !reminiface, !tebaklagu, and !tebakkabupaten in sentinelxPlugin', async () => {
		const samplePng = renderQrPng('plugin-v427', { scale: 2, margin: 1 })
		const sampleM4a = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20])
		const seenGames: Array<{ game: SentinelXGameName; question: SentinelXGameQuestion }> = []
		let aiImageMethod = ''

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/upload') {
				return jsonResponse({ status: true, data: { url: 'https://tools.sentinelx.me/file/up.png' } })
			}

			if (parsed.pathname === '/api/v1/ai-image') {
				aiImageMethod = init?.method ?? 'GET'
				return jsonResponse({
					status: true,
					data: {
						url: 'https://tools.sentinelx.me/file/edited.png',
						mime: 'image/png',
						summary: 'Gaya cinematic + golden hour berhasil diterapkan'
					}
				})
			}

			if (parsed.pathname === '/api/v1/tools/remini-face') {
				return jsonResponse({
					status: true,
					data: {
						url: 'https://tools.sentinelx.me/file/face-hd.png',
						mime: 'image/png',
						faces_restored: 2
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebaklagu') {
				return jsonResponse({
					status: true,
					data: {
						data: {
							soal: 'Tebak judul lagu ini!',
							jawaban: 'Separuh Aku',
							audio: 'https://audio-ssl.itunes.apple.com/preview/separuh-aku.m4a'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebakkabupaten') {
				return jsonResponse({
					status: true,
					data: {
						data: {
							soal: 'Tebak kabupaten dari lambang berikut!',
							jawaban: 'Kabupaten Sleman',
							img: 'https://commons.wikimedia.org/wiki/Special:FilePath/Lambang_Kabupaten_Sleman.png'
						}
					}
				})
			}

			if (parsed.pathname.endsWith('.m4a')) {
				return new Response(new Uint8Array(sampleM4a), {
					status: 200,
					headers: { 'Content-Type': 'audio/mp4' }
				})
			}

			if (parsed.pathname.endsWith('.png')) {
				return new Response(new Uint8Array(samplePng), {
					status: 200,
					headers: { 'Content-Type': 'image/png' }
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		const harness = createWiersectTestHarness({
			sentinelx: { apiKey: 'sx_plugin_v427', fetchImpl: mockFetch }
		})
		cleanups.push(() => harness.close())

		harness.client.router.use(async (ctx, next) => {
			ctx.download = async () => samplePng
			await next()
		})

		await harness.client.register(
			sentinelxPlugin({
				categories: ['ai', 'tools', 'games'],
				onGameQuestion: (_ctx, game, question) => {
					seenGames.push({ game, question })
				}
			})
		)

		// 1. !editimg without prompt shows usage
		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!editimg')
		expect((harness.lastSent()?.content as { text?: string })?.text).toContain('!editimg <prompt>')

		// 2. !editimg with image sends edited photo + summary caption via POST /ai-image
		harness.clearOutbox()
		await harness.injectRaw({
			key: { remoteJid: '628111@s.whatsapp.net', id: 'EDIT-1', fromMe: false },
			message: {
				imageMessage: {
					caption: '!editimg ubah jadi cinematic golden hour',
					mimetype: 'image/png'
				}
			}
		})
		const editedOut = await harness.waitForOutbox(entry => 'image' in entry.content)
		expect(aiImageMethod).toBe('POST')
		expect(Buffer.isBuffer((editedOut.content as { image?: unknown }).image)).toBe(true)
		expect((editedOut.content as { caption?: string }).caption).toBe('Gaya cinematic + golden hour berhasil diterapkan')

		// 3. !reminiface includes faces_restored count in caption
		harness.clearOutbox()
		await harness.injectRaw({
			key: { remoteJid: '628111@s.whatsapp.net', id: 'FACE-1', fromMe: false },
			message: {
				imageMessage: {
					caption: '!reminiface 0.7',
					mimetype: 'image/png'
				}
			}
		})
		const faceOut = await harness.waitForOutbox(entry => 'image' in entry.content)
		expect((faceOut.content as { caption?: string }).caption).toContain('2 wajah direstorasi')

		// 4. !tebaklagu sends audio/mp4 Buffer + prompt text & triggers onGameQuestion
		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!tebaklagu')
		const audioOut = await harness.waitForOutbox(entry => 'audio' in entry.content)
		const promptOut = await harness.waitForOutbox(
			entry => 'text' in entry.content && String((entry.content as { text?: string }).text).includes('Tebak Lagu')
		)
		expect(Buffer.isBuffer((audioOut.content as { audio?: unknown }).audio)).toBe(true)
		expect((audioOut.content as { mimetype?: string }).mimetype).toBe('audio/mp4')
		expect((promptOut.content as { text?: string }).text).toContain('Tebak judul lagu ini!')

		// 5. !tebakkabupaten sends crest image Buffer + prompt caption & triggers onGameQuestion
		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!tebakkabupaten')
		const kabOut = await harness.waitForOutbox(entry => 'image' in entry.content)
		expect(Buffer.isBuffer((kabOut.content as { image?: unknown }).image)).toBe(true)
		expect((kabOut.content as { caption?: string }).caption).toContain('Tebak Kabupaten')
		expect((kabOut.content as { caption?: string }).caption).not.toContain('Kabupaten Sleman')

		expect(seenGames.map(g => g.game)).toEqual(['tebaklagu', 'tebakkabupaten'])
		expect(seenGames[0]?.question.jawaban).toBe('Separuh Aku')
		expect(seenGames[1]?.question.jawaban).toBe('Kabupaten Sleman')

		// 6. Clean teardown removes all new commands
		expect(await harness.client.unregister('wiersect:sentinelx')).toBe(true)
		const remaining = new Set(harness.client.router.getCommands().map(c => c.name))
		expect(remaining.has('editimg')).toBe(false)
		expect(remaining.has('tebaklagu')).toBe(false)
		expect(remaining.has('tebakkabupaten')).toBe(false)
		expect(remaining.has('reminiface')).toBe(false)
	})
})
