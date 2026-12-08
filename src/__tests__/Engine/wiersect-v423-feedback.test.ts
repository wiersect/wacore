import { afterEach, describe, expect, it } from '@jest/globals'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPluginLoader } from '../../Loader'
import type { JsonRpcResponse } from '../../Mcp'
import { isWebpBuffer } from '../../Media'
import { renderQrPng } from '../../Qr'
import { createRbac } from '../../Rbac'
import { createSentinelXClient, sentinelxPlugin } from '../../SentinelX'
import { createWiersectTestHarness } from '../../Testing'

const jsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	})

describe('@wiersect/wacore v4.2.3 engineering feedback & DX upgrades', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('always uploads multipart field "file" in resolveMediaUrl() across [Upload] SDK methods', async () => {
		const samplePng = renderQrPng('upload-field-check', { scale: 2, margin: 1 })
		const uploadFieldSnapshots: string[][] = []
		const downstreamCalls: Array<{ path: string; body: Record<string, unknown> }> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/upload') {
				const form = init?.body as FormData
				const keys: string[] = []
				form.forEach((_value, key) => {
					keys.push(key)
				})
				uploadFieldSnapshots.push(keys)
				if (!form.get('file')) {
					return jsonResponse({ status: false, message: 'The file field is required.' }, 422)
				}

				return jsonResponse({
					status: true,
					data: {
						file_id: `f-${uploadFieldSnapshots.length}`,
						url: `https://tools.sentinelx.me/file/up-${uploadFieldSnapshots.length}.png`
					}
				})
			}

			const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
			downstreamCalls.push({ path: parsed.pathname, body })
			return jsonResponse({
				status: true,
				data: { url: 'https://tools.sentinelx.me/file/out.png', mime: 'image/png' }
			})
		}

		const sx = createSentinelXClient({ apiKey: 'sx_test_upload', fetchImpl: mockFetch })

		await sx.tools.remini(samplePng)
		await sx.tools.removebg(samplePng)
		await sx.convert.ocr(samplePng, 'ind')
		await sx.ai.editImage(samplePng, 'make sunny')
		await sx.maker.qc({ text: 'Halo', name: 'User', pp: samplePng })
		await sx.maker.welcome({
			name: 'Budi',
			pp: samplePng,
			bg: samplePng
		})

		expect(uploadFieldSnapshots.length).toBe(7)
		for (const keys of uploadFieldSnapshots) {
			expect(keys).toEqual(['file'])
		}

		expect(downstreamCalls.map(c => c.path)).toEqual([
			'/api/v1/tools/remini',
			'/api/v1/tools/removebg',
			'/api/v1/convert/ocr',
			'/api/v1/ai-image',
			'/api/v1/maker/qc',
			'/api/v1/maker/welcome'
		])
		expect(downstreamCalls[4]?.body.pp).toBe('https://tools.sentinelx.me/file/up-5.png')
		expect(downstreamCalls[5]?.body.pp).toBe('https://tools.sentinelx.me/file/up-6.png')
		expect(downstreamCalls[5]?.body.bg).toBe('https://tools.sentinelx.me/file/up-7.png')
	})

	it('extracts media URLs & MIME across downloader, array, nested result, and game shapes without false positives', async () => {
		const downloadedUrls: string[] = []
		const mockFetch: typeof fetch = async input => {
			const parsed = new URL(String(input))
			if (parsed.pathname === '/api/v1/downloader/tiktok') {
				return jsonResponse({
					status: true,
					data: {
						title: 'Clip',
						play_count: 12345,
						nowm: 'https://cdn.tiktok.example/video-hd.mp4'
					}
				})
			}

			if (parsed.pathname === '/api/v1/search/pinterest') {
				return jsonResponse({
					status: true,
					data: [{ caption: 'Pin 1', url: 'https://i.pinimg.example/pin1.jpg' }]
				})
			}

			if (parsed.pathname === '/api/v1/downloader/instagram') {
				return jsonResponse({
					status: true,
					data: {
						result: {
							media: [{ video_url: 'https://cdn.ig.example/reel.mp4' }]
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebakgambar') {
				return jsonResponse({
					status: true,
					data: { gambar: 'https://cdn.game.example/soal-1.png', jawaban: 'KUCING' }
				})
			}

			if (parsed.pathname === '/api/v1/game/tebakbendera') {
				return jsonResponse({
					status: true,
					data: { img: 'https://cdn.game.example/id.png', name: 'Indonesia' }
				})
			}

			if (parsed.pathname === '/api/v1/ai') {
				return jsonResponse({
					status: true,
					data: { play: 'not a url', video: false, reply: 'Plain text answer' }
				})
			}

			downloadedUrls.push(parsed.toString())
			return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), {
				status: 200,
				headers: { 'Content-Type': 'video/mp4' }
			})
		}

		const sx = createSentinelXClient({ apiKey: 'sx_extract', fetchImpl: mockFetch })

		const tt = await sx.downloader.tiktok('https://tiktok.com/@a/video/1')
		expect(tt.url).toBe('https://cdn.tiktok.example/video-hd.mp4')
		expect(tt.mime).toBe('video/mp4')

		const pin = await sx.search.pinterest('cyberpunk')
		expect(pin.url).toBe('https://i.pinimg.example/pin1.jpg')
		expect(pin.mime).toBe('image/jpeg')

		const ig = await sx.downloader.instagram('https://instagram.com/reel/xyz')
		expect(ig.url).toBe('https://cdn.ig.example/reel.mp4')
		expect(ig.mime).toBe('video/mp4')

		const game1 = await sx.games.play('tebakgambar')
		expect(game1.url).toBe('https://cdn.game.example/soal-1.png')
		expect(game1.mime).toBe('image/png')

		const game2 = await sx.invoke('GET', 'game/tebakbendera')
		expect(game2.url).toBe('https://cdn.game.example/id.png')
		expect(game2.mime).toBe('image/png')

		const ai = await sx.ai.chat('halo')
		expect(ai.url).toBeUndefined()

		// downloadResult() also resolves nested/non-"url" result shapes directly
		const dl = await sx.downloadResult({ data: { nowm: 'https://cdn.tiktok.example/video-hd.mp4' } })
		expect(dl.url).toBe('https://cdn.tiktok.example/video-hd.mp4')
		expect(downloadedUrls).toContain('https://cdn.tiktok.example/video-hd.mp4')
	})

	it('downloads unsigned same-origin SentinelX files with X-API-Key in plugin & MCP while preserving external URLs in MCP', async () => {
		const samplePng = renderQrPng('unsigned-file', { scale: 2, margin: 1 })
		const seenFileAuthHeaders: Array<string | null> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))
			const headers = new Headers(init?.headers)

			if (parsed.pathname === '/api/v1/maker/brat') {
				return jsonResponse({
					status: true,
					data: { url: 'https://tools.sentinelx.me/file/unsigned-brat.png', mime: 'image/png' }
				})
			}

			if (parsed.pathname === '/api/v1/search/pinterest') {
				return jsonResponse({
					status: true,
					data: [{ url: 'https://external.cdn.example/photo.jpg' }]
				})
			}

			if (parsed.pathname === '/file/unsigned-brat.png') {
				seenFileAuthHeaders.push(headers.get('X-API-Key'))
				if (headers.get('X-API-Key') !== 'sx_private_key') {
					return jsonResponse({ status: false, message: 'Unauthorized' }, 401)
				}

				return new Response(new Uint8Array(samplePng), {
					status: 200,
					headers: { 'Content-Type': 'image/png' }
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		const harness = createWiersectTestHarness({
			mcp: true,
			sentinelx: { apiKey: 'sx_private_key', fetchImpl: mockFetch }
		})
		cleanups.push(() => harness.close())

		// 1. Default sentinelxPlugin downloads unsigned /file/ with X-API-Key & converts !brat to WebP sticker
		await harness.client.register(sentinelxPlugin({ categories: ['maker'] }))
		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!brat private')
		const stickerEntry = await harness.waitForOutbox(entry => 'sticker' in entry.content)
		const stickerMsg = stickerEntry.content as { sticker?: unknown }
		expect(Buffer.isBuffer(stickerMsg?.sticker)).toBe(true)
		expect(isWebpBuffer(stickerMsg.sticker as Buffer)).toBe(true)
		expect(seenFileAuthHeaders[0]).toBe('sx_private_key')

		// 2. MCP wacore_sentinelx_invoke downloads same-origin unsigned /file/ as Buffer with X-API-Key
		const sameOriginResp = (await harness.client.mcp!.handleJsonRpc({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: {
				name: 'wacore_sentinelx_invoke',
				arguments: { path: 'maker/brat', params: { text: 'mcp' }, sendToJid: '628111@s.whatsapp.net' }
			}
		})) as JsonRpcResponse | null
		expect((sameOriginResp?.result as { isError?: boolean })?.isError).not.toBe(true)
		expect(Buffer.isBuffer((harness.lastSent()?.content as { image?: unknown })?.image)).toBe(true)
		expect(seenFileAuthHeaders[1]).toBe('sx_private_key')

		// 3. MCP wacore_sentinelx_invoke keeps external origin URLs as { url } without downloading
		const extResp = (await harness.client.mcp!.handleJsonRpc({
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: {
				name: 'wacore_sentinelx_invoke',
				arguments: { path: 'search/pinterest', params: { q: 'cat' }, sendToJid: '628111@s.whatsapp.net' }
			}
		})) as JsonRpcResponse | null
		expect((extResp?.result as { isError?: boolean })?.isError).not.toBe(true)
		expect(harness.lastSent()?.content).toEqual({
			image: { url: 'https://external.cdn.example/photo.jpg' }
		})
	})

	it('supports multi-layer pass-through next() and return false in WiersectRouter.hears() while preserving 1-arg handlers', async () => {
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		const trace: string[] = []
		let capturedStringMatch: RegExpExecArray | undefined = ['stale'] as unknown as RegExpExecArray

		// Layer 1: passes through via await next()
		harness.client.router.hears(/^(hello)\s+(.+)$/i, async (ctx, next) => {
			trace.push(`layer1:${ctx.match?.[2]}`)
			await next()
		})

		// Layer 2: string match sees ctx.match reset to undefined and passes through via returning false
		harness.client.router.hears('hello world', ctx => {
			capturedStringMatch = ctx.match
			trace.push('layer2:return-false')
			return false
		})

		// Layer 3: legacy 1-arg handler handles the message and stops chain
		harness.client.router.hears(/^hello/i, async ctx => {
			trace.push('layer3:handled')
			await ctx.reply(`Handled: ${ctx.text}`)
		})

		// Layer 4: must NOT run because Layer 3 handled the message
		harness.client.router.hears(/^.+$/, async () => {
			trace.push('layer4:should-not-run')
		})

		await harness.injectText('628111@s.whatsapp.net', 'hello world')

		expect(trace).toEqual(['layer1:world', 'layer2:return-false', 'layer3:handled'])
		expect(capturedStringMatch).toBeUndefined()
		expect(harness.lastSent()?.content).toEqual({ text: 'Handled: hello world' })

		// When all matching hears routes pass through, dispatch returns false
		const harness2 = createWiersectTestHarness()
		cleanups.push(() => harness2.close())
		harness2.client.router.hears(/^pass$/i, async (_ctx, next) => {
			await next()
		})
		harness2.client.router.hears('pass', () => false)

		const handled = await harness2.client.router.dispatch(harness2.client, {
			key: { remoteJid: '628111@s.whatsapp.net', id: 'M-PASS-1', fromMe: false },
			message: { conversation: 'pass' }
		})
		expect(handled).toBe(false)
	})

	it('provides pure read-only WiersectRbac.getQuotaStatus() across unknown, free, VIP, expired, rollover, banned, and admin users', () => {
		const rbac = createRbac({
			owners: ['628000000001@s.whatsapp.net'],
			dailyQuotas: {
				ai: { free: 5, vip: 50 }
			}
		})

		const day1 = Date.UTC(2026, 5, 10, 10, 0, 0)
		const day2 = Date.UTC(2026, 5, 11, 10, 0, 0)
		const unknownJid = '628999888777@s.whatsapp.net'

		// Unknown user: returns free tier without creating a record in users map
		expect(rbac.getQuotaStatus(unknownJid, 'ai', day1)).toEqual({ used: 0, remaining: 5, limit: 5 })
		expect(rbac.exportSnapshot(day1).some(u => u.jid === unknownJid)).toBe(false)

		// After consuming 2 units
		expect(rbac.consumeQuota(unknownJid, 'ai', 2, day1)).toEqual({ allowed: true, remaining: 3, limit: 5 })
		expect(rbac.getQuotaStatus(unknownJid, 'ai', day1)).toEqual({ used: 2, remaining: 3, limit: 5 })

		// Next UTC day rollover: read-only preview returns 0 used without mutating day1 record
		expect(rbac.getQuotaStatus(unknownJid, 'ai', day2)).toEqual({ used: 0, remaining: 5, limit: 5 })
		expect(rbac.getQuotaStatus(unknownJid, 'ai', day1)).toEqual({ used: 2, remaining: 3, limit: 5 })

		// Active VIP vs future expiration preview MUST NOT wipe vipExpiresAt
		const vipJid = '628777666555@s.whatsapp.net'
		rbac.grantVip(vipJid, 60 * 60 * 1000, day1)
		expect(rbac.getQuotaStatus(vipJid, 'ai', day1)).toEqual({ used: 0, remaining: 50, limit: 50 })
		expect(rbac.getQuotaStatus(vipJid, 'ai', day1 + 2 * 60 * 60 * 1000)).toEqual({ used: 0, remaining: 5, limit: 5 })
		// Confirm VIP is still intact at day1!
		expect(rbac.isVip(vipJid, day1)).toBe(true)
		expect(rbac.getQuotaStatus(vipJid, 'ai', day1)).toEqual({ used: 0, remaining: 50, limit: 50 })

		// Banned, admin/owner, and unconfigured feature
		const bannedJid = '628111222333@s.whatsapp.net'
		rbac.setRole(bannedJid, 'banned')
		expect(rbac.getQuotaStatus(bannedJid, 'ai', day1)).toEqual({ used: 0, remaining: 0, limit: 0 })

		expect(rbac.getQuotaStatus('628000000001@s.whatsapp.net', 'ai', day1)).toEqual({
			used: 0,
			remaining: Number.POSITIVE_INFINITY,
			limit: Number.POSITIVE_INFINITY
		})
		expect(rbac.getQuotaStatus(unknownJid, 'unconfigured_feature', day1)).toEqual({
			used: 0,
			remaining: Number.POSITIVE_INFINITY,
			limit: Number.POSITIVE_INFINITY
		})
	})

	it('ignores helper, underscore, test, spec, .d.ts, and custom-ignored files in WiersectPluginLoader', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-loader-ignore-'))
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))

		await fs.mkdir(join(dir, 'general'), { recursive: true })
		await fs.mkdir(join(dir, '_helpers'), { recursive: true })
		await fs.mkdir(join(dir, '__tests__'), { recursive: true })
		await fs.mkdir(join(dir, 'experimental'), { recursive: true })

		const validCmd = join(dir, 'general', 'ping.mjs')
		const helperFile = join(dir, '_util.mjs')
		const nestedHelper = join(dir, '_helpers', 'shared.mjs')
		const nestedTestsDir = join(dir, '__tests__', 'fake.mjs')
		const testFile = join(dir, 'general', 'ping.test.mjs')
		const specFile = join(dir, 'general', 'ping.spec.mjs')
		const dtsFile = join(dir, 'general', 'types.d.ts')
		const customRegExpSkipped = join(dir, 'experimental', 'draft.mjs')
		const customFnSkipped = join(dir, 'general', 'skipme.mjs')

		const throwIfImported = `throw new Error('Should never be imported by WiersectPluginLoader')\n`
		await fs.writeFile(validCmd, `export default { name: 'ping', execute: async ctx => ctx.reply('pong!') }\n`, 'utf8')
		await fs.writeFile(helperFile, throwIfImported, 'utf8')
		await fs.writeFile(nestedHelper, throwIfImported, 'utf8')
		await fs.writeFile(nestedTestsDir, throwIfImported, 'utf8')
		await fs.writeFile(testFile, throwIfImported, 'utf8')
		await fs.writeFile(specFile, throwIfImported, 'utf8')
		await fs.writeFile(dtsFile, `export declare const x: number\n`, 'utf8')
		await fs.writeFile(customRegExpSkipped, throwIfImported, 'utf8')
		await fs.writeFile(
			customFnSkipped,
			`export default { name: 'skipme', execute: async ctx => ctx.reply('skipped') }\n`,
			'utf8'
		)

		const harness1 = createWiersectTestHarness()
		cleanups.push(() => harness1.close())
		const errors1: unknown[] = []
		const loader1 = createPluginLoader(
			{ router: harness1.client.router },
			{
				directory: dir,
				recursive: true,
				ignore: /(?:^|\/)experimental\//g,
				onError: (_f, err) => errors1.push(err)
			}
		)
		cleanups.push(() => loader1.unwatch())

		const records1 = await loader1.loadAll()
		expect(errors1).toEqual([])
		expect(records1.flatMap(r => r.commands).sort()).toEqual(['ping', 'skipme'])
		// Direct loadFile() also respects default & custom ignore rules
		expect(await loader1.loadFile(helperFile)).toBeUndefined()
		expect(await loader1.loadFile(nestedHelper)).toBeUndefined()
		expect(await loader1.loadFile(testFile)).toBeUndefined()
		expect(await loader1.loadFile(specFile)).toBeUndefined()
		expect(await loader1.loadFile(dtsFile)).toBeUndefined()
		expect(await loader1.loadFile(customRegExpSkipped)).toBeUndefined()

		// Custom predicate ignore function
		const harness2 = createWiersectTestHarness()
		cleanups.push(() => harness2.close())
		const errors2: unknown[] = []
		const loader2 = createPluginLoader(
			{ router: harness2.client.router },
			{
				directory: dir,
				recursive: true,
				ignore: filePath => filePath.includes('experimental') || filePath.endsWith('skipme.mjs'),
				onError: (_f, err) => errors2.push(err)
			}
		)
		cleanups.push(() => loader2.unwatch())

		const records2 = await loader2.loadAll()
		expect(errors2).toEqual([])
		expect(records2.flatMap(r => r.commands)).toEqual(['ping'])
	})
})
