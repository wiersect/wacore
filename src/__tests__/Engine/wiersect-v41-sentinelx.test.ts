import { afterEach, describe, expect, it } from '@jest/globals'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWiersectAiAgent } from '../../Ai'
import { WIERSECT_VERSION } from '../../Branding'
import { runWiersectCli } from '../../Cli'
import type { JsonRpcResponse } from '../../Mcp'
import { isWebpBuffer } from '../../Media'
import { renderQrPng } from '../../Qr'
import {
	createSentinelXClient,
	DEFAULT_SENTINELX_ORIGIN,
	sentinelxAiProvider,
	SentinelXApiError,
	sentinelxPlugin
} from '../../SentinelX'
import { createWiersectTestHarness } from '../../Testing'

const jsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	})

describe('@wiersect/wacore v4.1.0 opt-in SentinelX Tools ecosystem (@wiersect/wacore/sentinelx)', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('remains 100% opt-in with zero activation when not configured', async () => {
		expect(WIERSECT_VERSION).toBe('4.2.7')
		expect(DEFAULT_SENTINELX_ORIGIN).toBe('https://tools.sentinelx.me')

		const harness = createWiersectTestHarness({ mcp: true })
		cleanups.push(() => harness.close())

		expect(harness.client.sentinelx).toBeUndefined()

		const listResp = (await harness.client.mcp!.handleJsonRpc({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/list'
		})) as JsonRpcResponse | null
		const tools = ((listResp?.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(t => t.name)
		expect(tools.some(name => name.startsWith('wacore_sentinelx_'))).toBe(false)

		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-cli-default-'))
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
		const logs: string[] = []
		const code = await runWiersectCli(['init', dir, '--template', 'basic'], {
			stdout: line => logs.push(line),
			stderr: line => logs.push(line)
		})
		expect(code).toBe(0)
		const envFile = await fs.readFile(join(dir, '.env.example'), 'utf8')
		const entryFile = await fs.readFile(join(dir, 'src/index.ts'), 'utf8')
		expect(envFile).not.toContain('SENTINELX')
		expect(entryFile).not.toContain('sentinelx')
	})

	it('supports Developer (/api/v1) & Free (/api/v1/free) tiers, header vs query auth, all 18 categories, and Account API', async () => {
		const seen: Array<{ url: string; method: string; apiKeyHeader: string | null; accountHeader: string | null }> = []
		const mockFetch: typeof fetch = async (input, init) => {
			const url = String(input)
			const headers = new Headers(init?.headers)
			seen.push({
				url,
				method: init?.method ?? 'GET',
				apiKeyHeader: headers.get('X-API-Key'),
				accountHeader: headers.get('X-Account-Key')
			})
			return jsonResponse({ status: true, data: { ok: true, path: new URL(url).pathname } })
		}

		// Developer tier + header auth (default) + Account API
		const dev = createSentinelXClient({
			apiKey: 'sx_dev_key',
			accountKey: 'sxa_acc_token',
			fetchImpl: mockFetch
		})

		await dev.getMe()
		await dev.listTools()
		await dev.ai.chat('halo')
		await dev.downloader.tiktok('https://tiktok.com/@a/video/1')
		await dev.maker.brat('mantap')
		await dev.tools.ssweb('https://example.com')
		await dev.convert.videoToMp3('https://example.com/v.mp4')
		await dev.games.play('caklontong')
		await dev.islami.jadwalSholat('jakarta')
		await dev.info.autoGempa()
		await dev.news.latest('antara')
		await dev.stalker.instagram('wiersect')
		await dev.search.pinterest('minimalist', 3)
		await dev.primbon.artiNama('Budi')
		await dev.random.uuid(2)
		await dev.anime.random()
		await dev.sound.speak('id-ID', 'halo')
		await dev.text.hash('abc', 'sha256')
		await dev.textpro.single('neon', 'Wacore')
		await dev.database.checkBlacklist('628111')

		// Account Management API (/api/account/v1)
		await dev.account.getProfile()
		await dev.account.getQuota()
		await dev.account.listPackages()
		await dev.account.purchasePackage(3)
		await dev.account.getWhitelist()
		await dev.account.addWhitelistIp('203.0.113.10')
		await dev.account.removeWhitelistIp('203.0.113.10')

		expect(seen.slice(0, 20).every(r => r.url.startsWith('https://tools.sentinelx.me/api/v1/'))).toBe(true)
		expect(seen.slice(0, 20).every(r => r.apiKeyHeader === 'sx_dev_key' && !r.url.includes('apikey='))).toBe(true)
		expect(seen.slice(20).every(r => r.url.startsWith('https://tools.sentinelx.me/api/account/v1/'))).toBe(true)
		expect(seen.slice(20).every(r => r.accountHeader === 'sxa_acc_token')).toBe(true)

		// Free tier + query auth mode
		const free = createSentinelXClient({
			apiKey: 'sx_free_key',
			tier: 'free',
			authMode: 'query',
			fetchImpl: mockFetch
		})
		await free.info.kbbi('komputer')
		const last = seen[seen.length - 1]!
		expect(last.url).toContain('/api/v1/free/information/kbbi')
		expect(last.url).toContain('apikey=sx_free_key')
		expect(last.apiKeyHeader).toBeNull()

		// Account API without accountKey rejects cleanly with 401
		await expect(free.account.getQuota()).rejects.toMatchObject({
			name: 'SentinelXApiError',
			statusCode: 401,
			reason: 'missing_token'
		})
	})

	it('auto-uploads raw PNG Buffers, transparently polls async 202 jobs, and surfaces 502 quota_refunded', async () => {
		const pngBuf = renderQrPng('wacore-sentinelx', { scale: 2, margin: 1 })
		let uploadCount = 0
		let pollAttempts = 0
		const progressEvents: number[] = []
		const postedBodies: Array<{ path: string; body: Record<string, unknown> }> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/upload') {
				uploadCount++
				expect(init?.body).toBeInstanceOf(FormData)
				const form = init?.body as FormData
				if (!form.get('file')) {
					return jsonResponse({ status: false, message: 'The file field is required.' }, 422)
				}

				return jsonResponse({
					status: true,
					data: {
						file_id: `f-${uploadCount}`,
						url: `https://tools.sentinelx.me/file/temp-${uploadCount}.png?uid=1&e=9999&s=sig`
					}
				})
			}

			if (parsed.pathname === '/api/v1/tools/remini' || parsed.pathname === '/api/v1/maker/qc') {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>
				postedBodies.push({ path: parsed.pathname, body })
				if (parsed.pathname === '/api/v1/tools/remini') {
					return jsonResponse({ type: 'async', job_id: 'job-remini-1', endpoint: '/api/tools/remini' }, 202)
				}

				return jsonResponse({
					status: true,
					data: { url: 'https://tools.sentinelx.me/file/qc-out.png?uid=1&e=9999&s=sig', mime: 'image/png' }
				})
			}

			if (parsed.pathname === '/api/v1/downloader/ytmp4') {
				return jsonResponse({ type: 'async', job_id: 'job-fail-502', endpoint: '/api/downloader/ytmp4' }, 202)
			}

			if (parsed.pathname === '/api/v1/job-status') {
				const jobId = parsed.searchParams.get('job_id')
				if (jobId === 'job-remini-1') {
					pollAttempts++
					if (pollAttempts < 2) {
						return jsonResponse({ status: 'pending', job_id: jobId }, 202)
					}

					return jsonResponse({
						status: true,
						data: {
							result: {
								url: 'https://tools.sentinelx.me/file/hd-out.png?uid=1&e=9999&s=sig',
								mime: 'image/png'
							}
						}
					})
				}

				if (jobId === 'job-fail-502') {
					return jsonResponse(
						{
							status: false,
							code: 502,
							message: 'Upstream downloader timeout',
							quota_refunded: true
						},
						502
					)
				}
			}

			return jsonResponse({ status: false, message: 'Not found' }, 404)
		}

		const sx = createSentinelXClient({
			apiKey: 'sx_live_key',
			pollIntervalMs: 50,
			maxPollDurationMs: 3_000,
			fetchImpl: mockFetch,
			onJobProgress: info => progressEvents.push(info.attempt)
		})

		const reminiRes = await sx.tools.remini(pngBuf)
		expect(uploadCount).toBe(1)
		expect(pollAttempts).toBe(2)
		expect(progressEvents).toEqual([1, 2])
		expect(reminiRes.url).toBe('https://tools.sentinelx.me/file/hd-out.png?uid=1&e=9999&s=sig')
		expect(reminiRes.mime).toBe('image/png')
		expect(reminiRes.jobId).toBe('job-remini-1')

		const qcRes = await sx.maker.qc({ name: 'Budi', text: 'Mantap!', pp: pngBuf })
		expect(uploadCount).toBe(2)
		expect(qcRes.url).toContain('qc-out.png')
		expect(postedBodies[1]?.body.pp).toContain('temp-2.png')

		let caughtError: unknown
		try {
			await sx.downloader.ytmp4('https://youtube.com/watch?v=123')
		} catch (err) {
			caughtError = err
		}

		expect(caughtError).toBeInstanceOf(SentinelXApiError)
		expect((caughtError as SentinelXApiError).statusCode).toBe(502)
		expect((caughtError as SentinelXApiError).quotaRefunded).toBe(true)
	})

	it('protects API keys from cross-origin leaks and enforces maxResponseBytes in downloadResult()', async () => {
		const seenHeaders: Array<{ host: string; apiKey: string | null }> = []
		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))
			const headers = new Headers(init?.headers)
			seenHeaders.push({ host: parsed.host, apiKey: headers.get('X-API-Key') })

			if (parsed.pathname === '/file/huge.bin') {
				return new Response(new Uint8Array(4096), {
					status: 200,
					headers: { 'Content-Type': 'application/octet-stream' }
				})
			}

			return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
				status: 200,
				headers: { 'Content-Type': 'image/png' }
			})
		}

		const sx = createSentinelXClient({
			apiKey: 'secret_key',
			maxResponseBytes: 1024,
			fetchImpl: mockFetch
		})

		// Same-origin unsigned /file/ attaches X-API-Key
		const sameOrigin = await sx.downloadResult('https://tools.sentinelx.me/file/private.png')
		expect(sameOrigin.mimeType).toBe('image/png')
		expect(seenHeaders[0]).toEqual({ host: 'tools.sentinelx.me', apiKey: 'secret_key' })

		// Cross-origin URL MUST NEVER receive X-API-Key
		await sx.downloadResult('https://cdn.external.example/media.png')
		expect(seenHeaders[1]).toEqual({ host: 'cdn.external.example', apiKey: null })

		// Oversized response rejected with 413
		await expect(sx.downloadResult('https://tools.sentinelx.me/file/huge.bin')).rejects.toMatchObject({
			statusCode: 413
		})
	})

	it('bridges seamlessly with WiersectAiAgent, sentinelxPlugin, MCP server, and wacore init --with-sentinelx', async () => {
		const samplePng = renderQrPng('sx-brat', { scale: 2, margin: 1 })
		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))
			if (parsed.pathname === '/api/v1/me') {
				return jsonResponse({ status: true, data: { username: 'wiersect', quota: 950 } })
			}

			if (parsed.pathname === '/api/v1/ai' || parsed.pathname === '/api/v1/gpt-nano') {
				const prompt = parsed.searchParams.get('text') ?? ''
				return jsonResponse({ status: true, data: { reply: `SX-AI: ${prompt}` } })
			}

			if (parsed.pathname === '/api/v1/maker/brat' || parsed.pathname === '/api/v1/maker/ttp') {
				return jsonResponse({
					status: true,
					data: { url: 'https://tools.sentinelx.me/file/brat.png?uid=1&e=9999&s=ok', mime: 'image/png' }
				})
			}

			if (parsed.pathname.startsWith('/file/')) {
				return new Response(new Uint8Array(samplePng), {
					status: 200,
					headers: { 'Content-Type': 'image/png' }
				})
			}

			if (parsed.pathname === '/api/v1/information/autogempa') {
				return jsonResponse({
					status: true,
					data: { Wilayah: 'Selatan Jawa', Magnitude: '5.1', Kedalaman: '10 km' }
				})
			}

			if (parsed.pathname === '/api/v1/upload') {
				expect(init?.body).toBeInstanceOf(FormData)
				const form = init?.body as FormData
				if (!form.get('file')) {
					return jsonResponse({ status: false, message: 'The file field is required.' }, 422)
				}

				return jsonResponse({
					status: true,
					data: { url: 'https://tools.sentinelx.me/file/in.png?uid=1&e=9999&s=ok' }
				})
			}

			if (parsed.pathname === '/api/v1/tools/remini') {
				return jsonResponse({
					status: true,
					data: { url: 'https://tools.sentinelx.me/file/remini.png?uid=1&e=9999&s=ok', mime: 'image/png' }
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		// 1. AI provider bridge
		const aiAgent = createWiersectAiAgent({
			provider: sentinelxAiProvider({ apiKey: 'sx_ai_key', model: 'gpt-nano', fetchImpl: mockFetch })
		})
		const aiReply = await aiAgent.chat('sess-1', 'Halo dunia')
		expect(aiReply).toBe('SX-AI: Halo dunia')

		// 2. Client + MCP + Plugin opt-in integration
		const harness = createWiersectTestHarness({
			mcp: true,
			sentinelx: { apiKey: 'sx_bot_key', fetchImpl: mockFetch }
		})
		cleanups.push(() => harness.close())

		expect(harness.client.sentinelx).toBeDefined()

		// MCP automatically exposes wacore_sentinelx_* tools when BOTH mcp & sentinelx are enabled
		const mcpList = (await harness.client.mcp!.handleJsonRpc({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/list'
		})) as JsonRpcResponse | null
		const toolNames = ((mcpList?.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(t => t.name)
		expect(toolNames).toContain('wacore_sentinelx_quota')
		expect(toolNames).toContain('wacore_sentinelx_list_tools')
		expect(toolNames).toContain('wacore_sentinelx_invoke')

		const quotaCall = (await harness.client.mcp!.handleJsonRpc({
			jsonrpc: '2.0',
			id: 2,
			method: 'tools/call',
			params: { name: 'wacore_sentinelx_quota', arguments: {} }
		})) as JsonRpcResponse | null
		const quotaText = (quotaCall?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? ''
		expect(quotaText).toContain('950')

		const invokeCall = (await harness.client.mcp!.handleJsonRpc({
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: {
				name: 'wacore_sentinelx_invoke',
				arguments: {
					method: 'GET',
					path: 'maker/brat',
					params: { text: 'MCP Brat' },
					sendToJid: '628111@s.whatsapp.net'
				}
			}
		})) as JsonRpcResponse | null
		expect((invokeCall?.result as { isError?: boolean })?.isError).not.toBe(true)
		const mcpContent = harness.lastSent()?.content as { image?: unknown }
		expect(Buffer.isBuffer(mcpContent?.image)).toBe(true)

		// 3. Opt-in sentinelxPlugin with category selection + WebP sticker output + clean unregister teardown
		await harness.client.register(sentinelxPlugin({ categories: ['maker', 'info'] }))
		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!brat halo')
		const bratEntry = await harness.waitForOutbox(entry => 'sticker' in entry.content)
		const bratContent = bratEntry.content as { sticker?: unknown }
		expect(Buffer.isBuffer(bratContent?.sticker)).toBe(true)
		expect(isWebpBuffer(bratContent.sticker as Buffer)).toBe(true)

		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!ttp halo')
		const ttpEntry = await harness.waitForOutbox(entry => 'sticker' in entry.content)
		const ttpContent = ttpEntry.content as { sticker?: unknown }
		expect(Buffer.isBuffer(ttpContent?.sticker)).toBe(true)
		expect(isWebpBuffer(ttpContent.sticker as Buffer)).toBe(true)

		await harness.injectText('628111@s.whatsapp.net', '!gempa')
		expect((harness.lastSent()?.content as { text?: string })?.text).toContain('Selatan Jawa')

		// Unregistering removes all SentinelX commands cleanly
		const removed = await harness.client.unregister('wiersect:sentinelx')
		expect(removed).toBe(true)
		expect(harness.client.router.getCommands().some(c => c.name === 'brat' || c.name === 'gempa')).toBe(false)

		// 4. CLI --with-sentinelx opt-in flag
		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-cli-sx-'))
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
		const cliLogs: string[] = []
		const cliCode = await runWiersectCli(['init', dir, '--template', 'basic', '--with-sentinelx'], {
			stdout: line => cliLogs.push(line),
			stderr: line => cliLogs.push(line)
		})
		expect(cliCode).toBe(0)
		const envContent = await fs.readFile(join(dir, '.env.example'), 'utf8')
		const entryContent = await fs.readFile(join(dir, 'src/index.ts'), 'utf8')
		expect(envContent).toContain('SENTINELX_API_KEY=')
		expect(entryContent).toContain('@wiersect/wacore/sentinelx')
		expect(entryContent).toContain('if (process.env.SENTINELX_API_KEY)')
	})
})
