import { afterEach, describe, expect, it } from '@jest/globals'
import { createHmac } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proto } from 'protococktail'
import { anthropicProvider, createWiersectAiAgent, geminiProvider, openaiCompatibleProvider } from '../../Ai'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../../Branding'
import { runWiersectCli } from '../../Cli'
import {
	buildCatalogCarousel,
	buildCheckoutInteractive,
	createCartManager,
	formatReceiptText,
	verifyPaymentSignature
} from '../../Commerce'
import { createPluginLoader } from '../../Loader'
import { afkPlugin, antiDeletePlugin, antiViewOncePlugin, rateLimitPlugin, welcomePlugin } from '../../Plugins'
import { createWiersectTestHarness } from '../../Testing'
import { useEncryptedVaultAuthState } from '../../Vault'

const makeJsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	})

describe('@wiersect/wacore v3.1.0 developer & bot ecosystem', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	describe('Multi-Provider AI Hub & Conversational Memory (@wiersect/wacore/ai)', () => {
		it('runs OpenAI-compatible multi-round tool calls, Gemini vision, Anthropic, and sliding memory on WiersectRouter', async () => {
			let openAiRound = 0
			const mockOpenAiFetch = (async () => {
				openAiRound++
				if (openAiRound === 1) {
					return makeJsonResponse({
						choices: [
							{
								message: {
									content: null,
									tool_calls: [{ id: 'tc_1', function: { name: 'get_price', arguments: '{"sku":"PRO"}' } }]
								}
							}
						]
					})
				}

				return makeJsonResponse({
					choices: [{ message: { content: 'Harga paket PRO adalah Rp75.000.' } }],
					usage: { prompt_tokens: 12, completion_tokens: 8 }
				})
			}) as unknown as typeof fetch

			const agent = createWiersectAiAgent({
				provider: openaiCompatibleProvider({ apiKey: 'test-key', fetchImpl: mockOpenAiFetch }),
				systemPrompt: 'Asisten CS',
				tools: [
					{
						name: 'get_price',
						description: 'Lookup SKU price',
						parameters: { type: 'object', properties: { sku: { type: 'string' } } },
						execute: args => ({ sku: args.sku, price: 75_000 })
					}
				]
			})

			const harness = createWiersectTestHarness()
			cleanups.push(() => harness.close())
			harness.client.router.command('ai', agent.commandHandler())
			harness.client.router.use(agent.middleware({ privateAutoReply: true }))

			const userJid = '628111222333@s.whatsapp.net'
			await harness.injectText(userJid, 'Berapa harga PRO?')
			expect(harness.lastSent()?.content).toEqual({ text: 'Harga paket PRO adalah Rp75.000.' })
			expect(agent.memory.getHistory(`${userJid}::${userJid}`)).toHaveLength(2)

			await harness.injectText(userJid, '!reset')
			expect(agent.memory.getHistory(`${userJid}::${userJid}`)).toHaveLength(0)

			// Verify Gemini provider (with multimodal inlineData)
			let capturedGeminiBody = ''
			const gemProvider = geminiProvider({
				apiKey: 'gem-key',
				fetchImpl: async (_url: unknown, init?: RequestInit) => {
					capturedGeminiBody = String(init?.body ?? '')
					return makeJsonResponse({
						candidates: [{ content: { parts: [{ text: 'Gambar kucing terdeteksi.' }] } }]
					})
				}
			})
			const gemRes = await gemProvider({
				messages: [
					{ role: 'system', content: 'Vision helper' },
					{ role: 'user', content: 'Apa ini?', image: { mimeType: 'image/png', dataBase64: 'AAAA' } }
				]
			})
			expect(gemRes.text).toBe('Gambar kucing terdeteksi.')
			expect(capturedGeminiBody).toContain('inlineData')

			// Verify Anthropic provider
			const anthProvider = anthropicProvider({
				apiKey: 'anth-key',
				fetchImpl: async () =>
					makeJsonResponse({
						content: [{ type: 'text', text: 'Halo dari Anthropic.' }]
					})
			})
			const anthRes = await anthProvider({ messages: [{ role: 'user', content: 'Hi' }] })
			expect(anthRes.text).toBe('Halo dari Anthropic.')
		})
	})

	describe('Hot-Reload Plugin Loader & 6 New Official Plugins (@wiersect/wacore/loader & /plugins)', () => {
		it('loads and hot-reloads directory command files cleanly without duplicating routes', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-cmds-'))
			cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))

			const cmdFile = join(dir, 'greet.mjs')
			await fs.writeFile(
				cmdFile,
				`export default { name: 'greet', aliases: ['hi'], category: 'Fun', execute: async ctx => ctx.reply('V1 Hello!') }\n`,
				'utf8'
			)

			const harness = createWiersectTestHarness()
			cleanups.push(() => harness.close())

			const loader = createPluginLoader(
				{ router: harness.client.router, register: harness.client.register },
				{ directory: dir }
			)
			cleanups.push(() => loader.unwatch())

			const records = await loader.loadAll()
			expect(records).toHaveLength(1)
			expect(records[0]?.commands).toEqual(['greet'])

			await harness.injectText('628111@s.whatsapp.net', '!hi')
			expect(harness.lastSent()?.content).toEqual({ text: 'V1 Hello!' })

			// Hot-reload updated file in-place
			await fs.writeFile(
				cmdFile,
				`export default { name: 'greet', aliases: ['hi'], category: 'Fun', execute: async ctx => ctx.reply('V2 Reloaded!') }\n`,
				'utf8'
			)
			await loader.loadFile(cmdFile)
			expect(harness.client.router.getCommands().filter(c => c.name === 'greet')).toHaveLength(1)

			await harness.injectText('628111@s.whatsapp.net', '!greet')
			expect(harness.lastSent()?.content).toEqual({ text: 'V2 Reloaded!' })
		})

		it('runs welcome, antiDelete, antiViewOnce, afk, and rateLimit plugins end-to-end', async () => {
			const afk = afkPlugin()
			const rateLimit = rateLimitPlugin({
				maxEvents: 2,
				windowMs: 10_000,
				muteDurationMs: 5_000,
				warnMessage: 'Terlalu cepat!'
			})

			const adminJid = '628000999@s.whatsapp.net'
			const harness = createWiersectTestHarness({
				plugins: [
					welcomePlugin({ welcomeText: 'Hi {user} in {group}' }),
					antiDeletePlugin({ reportJid: adminJid, replyInChat: false }),
					antiViewOncePlugin({ forwardJid: adminJid }),
					afk.plugin,
					rateLimit.plugin
				]
			})
			cleanups.push(() => harness.close())

			const groupJid = '120363000123456@g.us'
			const memberA = '628111000111@s.whatsapp.net'
			const memberB = '628222000222@s.whatsapp.net'

			// 1. Welcome plugin
			harness.client.ev.emit('group-participants.update', {
				id: groupJid,
				author: adminJid,
				participants: [{ id: memberA }],
				action: 'add'
			})
			await new Promise(resolve => setImmediate(resolve))
			await new Promise(resolve => setImmediate(resolve))
			expect(
				harness.outbox.some(
					e =>
						e.jid === groupJid &&
						'text' in e.content &&
						typeof e.content.text === 'string' &&
						e.content.text.includes('@628111000111')
				)
			).toBe(true)

			// 2. Anti-Delete plugin recovers revoked message to adminJid
			await harness.injectText(groupJid, 'Rahasia yang dihapus', { id: 'DEL-MSG-1', participant: memberA })
			await harness.injectRaw({
				key: { remoteJid: groupJid, id: 'REVOKE-1', fromMe: false, participant: memberA },
				message: {
					protocolMessage: {
						type: proto.Message.ProtocolMessage.Type.REVOKE,
						key: { remoteJid: groupJid, id: 'DEL-MSG-1', fromMe: false, participant: memberA }
					}
				}
			})
			expect(
				harness.outbox.some(
					e =>
						e.jid === adminJid &&
						'text' in e.content &&
						typeof e.content.text === 'string' &&
						e.content.text.includes('Rahasia yang dihapus')
				)
			).toBe(true)

			// 3. Anti-View-Once detects wrapped viewOnceMessageV2
			await harness.injectRaw({
				key: { remoteJid: groupJid, id: 'VO-1', fromMe: false, participant: memberA },
				message: {
					viewOnceMessageV2: {
						message: { imageMessage: { caption: 'Foto sekali lihat' } }
					}
				}
			})
			expect(
				harness.outbox.some(
					e =>
						e.jid === adminJid &&
						'text' in e.content &&
						typeof e.content.text === 'string' &&
						e.content.text.includes('Foto sekali lihat')
				)
			).toBe(true)

			// 4. AFK plugin notifies on mention and auto-clears on user return
			afk.setAfk(memberA, 'Lagi makan')
			await harness.injectRaw({
				key: { remoteJid: groupJid, id: 'MENTION-1', fromMe: false, participant: memberB },
				message: {
					extendedTextMessage: {
						text: 'Halo @628111000111',
						contextInfo: { mentionedJid: [memberA] }
					}
				}
			})
			expect(
				harness.outbox.some(
					e => 'text' in e.content && typeof e.content.text === 'string' && e.content.text.includes('Lagi makan')
				)
			).toBe(true)

			await harness.injectText(groupJid, 'Aku sudah balik', { participant: memberA })
			expect(afk.getAfk(memberA)).toBeUndefined()

			// 5. Rate-limit plugin mutes bursting sender
			const spammer = '628999888777@s.whatsapp.net'
			await harness.injectText(spammer, 'msg 1')
			await harness.injectText(spammer, 'msg 2')
			await harness.injectText(spammer, 'msg 3')
			expect(rateLimit.isMuted(spammer)).toBe(true)
			expect(harness.lastSent()?.content).toEqual({ text: 'Terlalu cepat!' })
		})
	})

	describe('Commerce Toolkit, Web Dashboard, SSE & Official wacore CLI', () => {
		it('computes cart totals, builds carousel/checkout UI, and verifies HMAC payment webhooks', () => {
			const cart = createCartManager({ currency: 'IDR', taxRate: 0.1 })
			cart
				.registerProduct({ id: 'p1', name: 'VPS Bot', price: 100_000, stock: 5 })
				.registerDiscount({ code: 'DISKON20', type: 'percent', value: 20 })

			cart.addItem('628111@s.whatsapp.net', 'p1', 2)
			const summary = cart.applyDiscount('628111@s.whatsapp.net', 'diskon20')
			expect(summary.subtotal).toBe(200_000)
			expect(summary.discountAmount).toBe(40_000)
			expect(summary.taxAmount).toBe(16_000)
			expect(summary.total).toBe(176_000)

			const order = cart.checkout('628111@s.whatsapp.net')
			expect(order.orderId.startsWith('ORD-')).toBe(true)
			expect(formatReceiptText(order)).toContain(order.orderId)

			const carousel = buildCatalogCarousel(cart.listProducts())
			expect('cards' in carousel && carousel.cards).toHaveLength(1)

			const checkoutCard = buildCheckoutInteractive(order, { paymentCode: 'VA99001122' })
			expect('interactiveButtons' in checkoutCard && checkoutCard.interactiveButtons).toHaveLength(3)

			const payload = JSON.stringify({ orderId: order.orderId, status: 'PAID' })
			const sig = createHmac('sha256', 'webhook-secret').update(payload).digest('hex')
			expect(verifyPaymentSignature({ payload, signature: `sha256=${sig}`, secret: 'webhook-secret' })).toBe(true)
			expect(verifyPaymentSignature({ payload, signature: 'bad-sig', secret: 'webhook-secret' })).toBe(false)
		})

		it('serves Web Admin Dashboard, Outbox DLQ API, and live SSE /events on WiersectHttpBridge', async () => {
			const harness = createWiersectTestHarness({
				inspector: true,
				outbox: { defaultMaxAttempts: 1, pollIntervalMs: 0, autoDrain: false },
				bridge: { port: 0, apiKey: 'dash-secret' },
				chaos: { failNextCount: 1 }
			})
			cleanups.push(() => harness.close())

			const job = await harness.client.sendDurable('628555@s.whatsapp.net', { text: 'DLQ item' })
			await harness.client.outbox!.processDue(Date.now())

			const info = await harness.client.bridge!.start(0, '127.0.0.1')
			cleanups.push(() => harness.client.bridge!.stop())

			const unauth = await fetch(`${info.url}/dashboard`)
			expect(unauth.status).toBe(401)

			const dashRes = await fetch(`${info.url}/dashboard?token=dash-secret`)
			expect(dashRes.status).toBe(200)
			const html = await dashRes.text()
			expect(html).toContain(WIERSECT_NAME)
			expect(html).toContain(WIERSECT_VERSION)
			expect(html).toContain(job.id)

			const outboxRes = await fetch(`${info.url}/outbox?token=dash-secret`)
			const outboxJson = (await outboxRes.json()) as { stats: { dead: number }; deadLetters: { id: string }[] }
			expect(outboxJson.stats.dead).toBe(1)

			// Retry dead letter via HTTP API -> succeeds now that chaos count reached 0
			const retryRes = await fetch(`${info.url}/outbox/retry`, {
				method: 'POST',
				headers: { Authorization: 'Bearer dash-secret', 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: job.id })
			})
			expect(retryRes.status).toBe(200)
			await harness.client.outbox!.processDue(Date.now())
			expect((await harness.client.outbox!.getJob(job.id))?.status).toBe('sent')

			// Verify live SSE stream emits initial ready event
			const ctrl = new AbortController()
			const sseRes = await fetch(`${info.url}/events?token=dash-secret`, { signal: ctrl.signal })
			expect(sseRes.status).toBe(200)
			const reader = sseRes.body!.getReader()
			const firstChunk = await reader.read()
			const sseText = Buffer.from(firstChunk.value ?? new Uint8Array()).toString('utf8')
			await reader.cancel().catch(() => {})
			ctrl.abort()
			expect(sseText).toContain('event: ready')
			expect(sseText).toContain(WIERSECT_VERSION)
		})

		it('executes official wacore CLI commands (version, doctor, init scaffolder, vault inspect)', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-cli-'))
			cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))

			const runCaptured = async (args: string[]) => {
				const out: string[] = []
				const err: string[] = []
				const code = await runWiersectCli(args, {
					cwd: dir,
					stdout: m => out.push(m),
					stderr: m => err.push(m)
				})
				return { code, stdout: out.join('\n'), stderr: err.join('\n') }
			}

			const ver = await runCaptured(['version'])
			expect(ver.code).toBe(0)
			expect(ver.stdout).toBe(`${WIERSECT_NAME} v${WIERSECT_VERSION}`)

			const doc = await runCaptured(['doctor', '--json'])
			expect(doc.code).toBe(0)
			const parsedDoc = JSON.parse(doc.stdout) as { engine: string; version: string; nodeSupported: boolean }
			expect(parsedDoc).toMatchObject({ engine: WIERSECT_NAME, version: WIERSECT_VERSION, nodeSupported: true })

			const init = await runCaptured(['init', 'my-store-bot', '--template', 'store-bot'])
			expect(init.code).toBe(0)
			const entrySrc = await fs.readFile(join(dir, 'my-store-bot', 'src', 'index.ts'), 'utf8')
			const dockerfile = await fs.readFile(join(dir, 'my-store-bot', 'Dockerfile'), 'utf8')
			expect(entrySrc).toContain('@wiersect/wacore')
			expect(entrySrc).toContain('createCartManager')
			expect(dockerfile).toContain('FROM node:22-alpine')

			// Inspect a real WVAC encrypted session vault file
			const vaultPath = join(dir, 'test.vault')
			const vault = await useEncryptedVaultAuthState({
				filePath: vaultPath,
				passphrase: 'cli-inspect-password',
				kdf: { costLog2: 12 }
			})
			await vault.saveCreds()
			await vault.close()

			const inspected = await runCaptured(['vault', 'inspect', vaultPath])
			expect(inspected.code).toBe(0)
			expect(JSON.parse(inspected.stdout)).toMatchObject({ magic: 'WVAC', formatVersion: 2, scryptLogN: 12 })
		})
	})
})
