import { jest } from '@jest/globals'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import P from 'pino'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../../Branding'
import { createWebhookDispatcher, createWiersectBridge, signWebhookPayload, verifyWebhookSignature } from '../../Bridge'
import { connectWiersect, createWiersectClient } from '../../Client'
import { createWiersectFleet } from '../../Fleet'
import { antiCallPlugin, autoReadPlugin, defineWiersectPlugin, moderationPlugin } from '../../Plugins'
import { WiersectSendQueue } from '../../Queue'
import { createWiersectRouter } from '../../Router'
import { createWiersectStage, createWizardScene, type WizardContext } from '../../Scenes'
import { createWiersectScheduler, matchesCron } from '../../Scheduler'
import { useWiersectAuthState } from '../../Session'
import { createWiersectSqliteStore } from '../../Store'
import { createWiersectTelemetry } from '../../Telemetry'
import type { BaileysEventEmitter, WAMessage } from '../../Types'
import {
	decryptVaultPayload,
	encryptVaultPayload,
	rotateVaultPassphrase,
	useEncryptedVaultAuthState
} from '../../Vault'

const waitImmediate = () => new Promise(resolve => setImmediate(resolve))

describe('@wiersect/wacore v2.0.0 platform subsystems', () => {
	describe('Encrypted Session Vault (AES-256-GCM + scrypt + AAD)', () => {
		it('encrypts, decrypts, rejects wrong passphrase & tampered AAD/ciphertext, persists & rotates keys', async () => {
			const secret = 'wiersect-ultra-passphrase'
			const plaintext = Buffer.from(JSON.stringify({ token: 'secret-signal-key', n: 42 }), 'utf8')

			const blob = await encryptVaultPayload(plaintext, secret, { costLog2: 12 })
			expect(blob.subarray(0, 4).toString('ascii')).toBe('WVAC')
			expect(blob[4]).toBe(2)

			const decrypted = await decryptVaultPayload(blob, secret)
			expect(decrypted.equals(plaintext)).toBe(true)

			await expect(decryptVaultPayload(blob, 'wrong-passphrase')).rejects.toThrow(/Failed to decrypt session vault/)

			// Tamper with header AAD (salt byte)
			const tamperedHeader = Buffer.from(blob)
			tamperedHeader[10] = tamperedHeader[10]! ^ 0xff
			await expect(decryptVaultPayload(tamperedHeader, secret)).rejects.toThrow(/Failed to decrypt session vault/)

			// Tamper with ciphertext
			const tamperedCt = Buffer.from(blob)
			tamperedCt[tamperedCt.length - 1] = tamperedCt[tamperedCt.length - 1]! ^ 0x01
			await expect(decryptVaultPayload(tamperedCt, secret)).rejects.toThrow(/Failed to decrypt session vault/)

			const dir = await fs.mkdtemp(join(tmpdir(), 'wiersect-vault-'))
			try {
				const vaultPath = join(dir, 'bot.vault')
				const vault = await useEncryptedVaultAuthState({
					filePath: vaultPath,
					passphrase: secret,
					flushDebounceMs: 0,
					kdf: { costLog2: 12 }
				})

				vault.state.creds.registered = true
				vault.state.creds.me = { id: '628111222333:1@s.whatsapp.net', name: 'Vault Bot' }
				await vault.state.keys.set({ 'lid-mapping': { '628111': '90001' } })
				await vault.saveCreds()
				await vault.close()

				// Confirm file on disk is NOT plaintext JSON
				const rawDisk = await fs.readFile(vaultPath)
				expect(rawDisk.toString('utf8')).not.toContain('Vault Bot')
				expect(rawDisk.subarray(0, 4).toString('ascii')).toBe('WVAC')

				// Rotate passphrase
				const nextSecret = 'rotated-secret-2026'
				await rotateVaultPassphrase(vaultPath, secret, nextSecret, { costLog2: 12 })
				await expect(
					useEncryptedVaultAuthState({ filePath: vaultPath, passphrase: secret, kdf: { costLog2: 12 } })
				).rejects.toThrow(/Failed to decrypt session vault/)

				const reopened = await useEncryptedVaultAuthState({
					filePath: vaultPath,
					passphrase: nextSecret,
					kdf: { costLog2: 12 }
				})
				expect(reopened.state.creds.me?.name).toBe('Vault Bot')
				expect(await reopened.state.keys.get('lid-mapping', ['628111'])).toEqual({ '628111': '90001' })
				await reopened.close()

				// Folder -> Vault automatic migration through useWiersectAuthState
				const legacyFolder = join(dir, 'legacy')
				const folderAuth = await useWiersectAuthState(legacyFolder)
				folderAuth.state.creds.registered = true
				folderAuth.state.creds.me = { id: '628444555666:0@s.whatsapp.net', name: 'Legacy Bot' }
				await folderAuth.state.keys.set({ 'lid-mapping': { '628444': '80008' } })
				await folderAuth.saveCreds()

				const migratedVault = await useWiersectAuthState({
					type: 'vault',
					filePath: join(dir, 'migrated.vault'),
					passphrase: 'migration-pass',
					migrateFromFolder: legacyFolder,
					kdf: { costLog2: 12 }
				})
				expect(migratedVault.backend).toBe('vault')
				expect(migratedVault.state.creds.me?.name).toBe('Legacy Bot')
				expect(await migratedVault.state.keys.get('lid-mapping', ['628444'])).toEqual({ '628444': '80008' })
				await migratedVault.close()
			} finally {
				await fs.rm(dir, { recursive: true, force: true })
			}
		})
	})

	describe('SQLite Persistent Store (WiersectSqliteStore)', () => {
		it('persists messages/chats/groups across reopen, searches messages, prunes old rows, and supports getMessage', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'wiersect-sqlite-store-'))
			try {
				const dbPath = join(dir, 'store.db')
				const store = await createWiersectSqliteStore({ dbPath, maxMessagesPerChat: 10 })
				const ev = new EventEmitter() as unknown as BaileysEventEmitter
				const unbind = store.bind(ev)

				ev.emit('chats.upsert', [{ id: '628111@s.whatsapp.net', name: 'Raka' }])
				ev.emit('contacts.upsert', [{ id: '628111@s.whatsapp.net', name: 'Raka', notify: 'Raka' }])
				ev.emit('groups.upsert', [
					{ id: '120363999@g.us', owner: undefined, subject: 'Wiersect Dev', participants: [] }
				])

				const makeMsg = (id: string, text: string, ts: number): WAMessage => ({
					key: { remoteJid: '628111@s.whatsapp.net', id, fromMe: false },
					messageTimestamp: ts,
					message: { conversation: text }
				})

				const batch: WAMessage[] = []
				for (let i = 1; i <= 12; i++) {
					batch.push(makeMsg(`MSG-${i}`, i === 11 ? 'Invoice #9921 lunas' : `Pesan ke-${i}`, 1700000000 + i))
				}

				ev.emit('messages.upsert', { type: 'notify', messages: batch })

				// Max 10 retained per chat -> oldest 2 pruned
				expect(store.getChatHistory('628111@s.whatsapp.net', 20)).toHaveLength(10)
				expect(store.loadMessage('628111@s.whatsapp.net', 'MSG-1')).toBeUndefined()
				expect(store.loadMessage('628111@s.whatsapp.net', 'MSG-12')?.message?.conversation).toBe('Pesan ke-12')

				// Search messages
				const hits = store.searchMessages('invoice #9921', { jid: '628111@s.whatsapp.net' })
				expect(hits).toHaveLength(1)
				expect(hits[0]?.key.id).toBe('MSG-11')

				// getMessage + cachedGroupMetadata
				const retryPayload = await store.getMessage({ remoteJid: '628111@s.whatsapp.net', id: 'MSG-11' })
				expect(retryPayload?.conversation).toBe('Invoice #9921 lunas')
				const cachedGroup = await store.cachedGroupMetadata('120363999@g.us')
				expect(cachedGroup?.subject).toBe('Wiersect Dev')

				expect(store.getStats()).toEqual({ chats: 1, contacts: 1, messages: 10, groups: 1 })
				unbind()
				store.close()

				// Reopen from disk to confirm durability
				const reopened = await createWiersectSqliteStore({ dbPath })
				expect(reopened.searchMessages('lunas')).toHaveLength(1)
				reopened.close()
			} finally {
				await fs.rm(dir, { recursive: true, force: true })
			}
		})
	})

	describe('Priority Queue v2 & Telemetry + Prometheus Exporter', () => {
		it('executes high-priority items ahead of low-priority items and recovers transient errors via retries', async () => {
			const queue = new WiersectSendQueue({
				minDelayMs: 5,
				jitterMs: 0,
				maxConcurrent: 1,
				maxRetries: 2,
				retryDelayMs: 10
			})
			queue.pause()

			const order: string[] = []
			const pLow = queue.enqueue(
				async () => {
					order.push('low')
					return 'low'
				},
				{ priority: 'low', jid: 'chat-a' }
			)
			const pNormal = queue.enqueue(
				async () => {
					order.push('normal')
					return 'normal'
				},
				{ priority: 'normal', jid: 'chat-a' }
			)
			const pHigh = queue.enqueue(
				async () => {
					order.push('high')
					return 'high'
				},
				{ priority: 'high', jid: 'chat-b' }
			)

			let attempts = 0
			const pFlaky = queue.enqueue(
				async () => {
					attempts++
					if (attempts === 1) {
						throw new Error('transient network blip')
					}

					order.push('recovered')
					return 'ok'
				},
				{ priority: 'normal' }
			)

			queue.resume()
			await Promise.all([pLow, pNormal, pHigh, pFlaky])

			expect(order).toEqual(['high', 'normal', 'recovered', 'low'])
			expect(queue.getStats()).toMatchObject({
				completedCount: 4,
				failedCount: 0,
				retriedCount: 1
			})
		})

		it('tracks live counters, latency percentiles, and exports valid Prometheus text', () => {
			const telemetry = createWiersectTelemetry()
			const ev = new EventEmitter() as unknown as BaileysEventEmitter
			const unbind = telemetry.bind(ev)

			ev.emit('messages.upsert', {
				type: 'notify',
				messages: [
					{
						key: { remoteJid: '6281@s.whatsapp.net', id: 'T1', fromMe: false },
						message: { conversation: 'hello' }
					},
					{
						key: { remoteJid: '6281@s.whatsapp.net', id: 'T2', fromMe: false },
						message: { buttonsResponseMessage: { selectedButtonId: 'ok', selectedDisplayText: 'OK' } }
					}
				]
			})
			ev.emit('connection.update', { connection: 'close' })
			ev.emit('connection.update', { connection: 'connecting' })
			telemetry.recordOutgoing(3)
			telemetry.recordCommandLatency(12)
			telemetry.recordCommandLatency(45)
			telemetry.recordError()

			const snap = telemetry.getSnapshot({ queueSize: 2, connectionStatus: 'open' })
			expect(snap.messagesReceived).toBe(2)
			expect(snap.messagesSent).toBe(3)
			expect(snap.buttonClicks).toBe(1)
			expect(snap.commandsExecuted).toBe(2)
			expect(snap.commandErrors).toBe(1)
			expect(snap.reconnectCount).toBe(1)
			expect(snap.commandLatency.maxMs).toBe(45)

			const prom = telemetry.toPrometheusText('wiersect_wacore', { queueSize: 2 })
			expect(prom).toContain('wiersect_wacore_messages_received_total 2')
			expect(prom).toContain('wiersect_wacore_messages_sent_total 3')
			expect(prom).toContain('wiersect_wacore_command_latency_p95_ms 45')
			expect(prom).toContain('wiersect_wacore_queue_size 2')

			unbind()
		})
	})

	describe('Conversational Wizard Scenes (WiersectStage)', () => {
		it('runs multi-step wizard state, handles !cancel escape, and respects TTL expiration', async () => {
			const replies: string[] = []
			const mockSock = {
				authState: { creds: { me: { id: '628000:1@s.whatsapp.net' } } },
				sendMessage: jest.fn(async (_jid: string, content: { text?: string }) => {
					if (content.text) replies.push(content.text)
					return undefined
				})
			}

			const signup = createWizardScene(
				'signup',
				async ctx => {
					await ctx.reply('Step 1: Enter name')
					ctx.wizard.next()
				},
				async ctx => {
					ctx.wizard.state.name = ctx.text
					await ctx.reply(`Step 2: Confirm ${ctx.text}`)
					ctx.wizard.next()
				},
				async ctx => {
					await ctx.reply(`Done:${String(ctx.wizard.state.name)}:${ctx.text}`)
					ctx.scene.leave()
				}
			)

			const cancelled: string[] = []
			const stage = createWiersectStage([signup], {
				ttlMs: 60_000,
				onCancel: (_ctx, id) => {
					cancelled.push(id)
				}
			})

			const router = createWiersectRouter({ prefixes: ['!'] })
			router.use(stage.middleware())
			router.command('start', async ctx => {
				await (ctx as WizardContext).scene.enter('signup')
			})

			const send = (text: string, sender = '628999@s.whatsapp.net') =>
				router.dispatch(mockSock as never, {
					key: { remoteJid: sender, id: `W-${Math.random()}`, fromMe: false },
					message: { conversation: text }
				})

			await send('!start')
			await send('Budi')
			await send('YES')
			expect(replies).toEqual(['Step 1: Enter name', 'Step 2: Confirm Budi', 'Done:Budi:YES'])
			expect(stage.getActiveSession('628999@s.whatsapp.net', '628999@s.whatsapp.net')).toBeUndefined()

			// Enter again and cancel mid-way
			await send('!start')
			await send('!cancel')
			expect(cancelled).toEqual(['signup'])
			expect(stage.getActiveSession('628999@s.whatsapp.net', '628999@s.whatsapp.net')).toBeUndefined()
		})
	})

	describe('Cron & Broadcast Scheduler (WiersectScheduler)', () => {
		it('evaluates 5-field cron expressions accurately and runs paced broadcasts with AbortSignal', async () => {
			const sample = new Date(2026, 11, 7, 8, 15, 0) // Mon Dec 7 2026, 08:15 (day 1 = Monday)
			expect(matchesCron('15 8 * * 1', sample)).toBe(true)
			expect(matchesCron('*/5 8-10 7 12 1-5', sample)).toBe(true)
			expect(matchesCron('0,15,30 8 * * *', sample)).toBe(true)
			expect(matchesCron('20 8 * * *', sample)).toBe(false)
			expect(matchesCron('15 8 * * 0', sample)).toBe(false)

			const sentTo: string[] = []
			const scheduler = createWiersectScheduler({
				sendMessage: async jid => {
					sentTo.push(jid)
					return undefined
				}
			})

			let cronHits = 0
			scheduler.scheduleCron('morning', '15 8 * * 1', () => {
				cronHits++
			})
			scheduler.tickCron(sample)
			// Same minute should not fire twice
			scheduler.tickCron(sample)
			expect(cronHits).toBe(1)

			const controller = new AbortController()
			const progress: number[] = []
			const result = await scheduler.broadcast(
				['a@s.whatsapp.net', 'b@s.whatsapp.net', 'c@s.whatsapp.net'],
				{ text: 'Promo!' },
				{
					delayMs: 0,
					jitterMs: 0,
					signal: controller.signal,
					onProgress: done => {
						progress.push(done)
						if (done === 2) {
							controller.abort()
						}
					}
				}
			)

			expect(result.sent).toEqual(['a@s.whatsapp.net', 'b@s.whatsapp.net'])
			expect(result.aborted).toBe(true)
			expect(progress).toEqual([1, 2])
			expect(sentTo).toEqual(['a@s.whatsapp.net', 'b@s.whatsapp.net'])

			scheduler.stopAll()
		})
	})

	describe('Plugins (antiCallPlugin, moderationPlugin, autoReadPlugin & lifecycle)', () => {
		it('enforces anti-call, group anti-link/anti-flood moderation, auto-read, and plugin teardown', async () => {
			const mem = await useWiersectAuthState(':memory:')
			const client = createWiersectClient({
				auth: mem.state,
				autoConnect: false,
				logger: P({ level: 'silent' })
			})

			const rejectSpy = jest.fn(async () => undefined)
			const sendSpy = jest.fn(async () => undefined)
			const groupUpdateSpy = jest.fn(async () => [])
			const readSpy = jest.fn(async () => undefined)

			const ev = client.ev
			const mockHost = {
				authState: client.authState,
				ev,
				sendMessage: sendSpy,
				rejectCall: rejectSpy,
				groupParticipantsUpdate: groupUpdateSpy,
				readMessages: readSpy
			}

			const stopAntiCall = await antiCallPlugin({
				whitelist: ['628777@s.whatsapp.net'],
				replyMessage: 'No calls please'
			}).setup(mockHost)

			const violations: string[] = []
			const stopMod = await moderationPlugin({
				antiGroupLink: true,
				maxMessagesInWindow: 2,
				windowMs: 10_000,
				action: 'kick',
				onViolation: v => {
					violations.push(v.reason)
				}
			}).setup(mockHost)

			const stopRead = await autoReadPlugin().setup(mockHost)

			// Whitelisted caller should NOT be rejected; unknown caller SHOULD be rejected
			ev.emit('call', [
				{
					id: 'C1',
					chatId: '628777@s.whatsapp.net',
					from: '628777@s.whatsapp.net',
					date: new Date(),
					status: 'offer',
					offline: false
				},
				{
					id: 'C2',
					chatId: '628888@s.whatsapp.net',
					from: '628888@s.whatsapp.net',
					date: new Date(),
					status: 'offer',
					offline: false
				}
			])

			// Group invite link triggers delete + kick
			ev.emit('messages.upsert', {
				type: 'notify',
				messages: [
					{
						key: {
							remoteJid: '120363111@g.us',
							id: 'BAD-LINK-1',
							fromMe: false,
							participant: '628333@s.whatsapp.net'
						},
						message: { conversation: 'Join grup https://chat.whatsapp.com/AbCdEfGhIjKlMnOp' }
					}
				]
			})

			await waitImmediate()
			expect(rejectSpy).toHaveBeenCalledTimes(1)
			expect(rejectSpy).toHaveBeenCalledWith('C2', '628888@s.whatsapp.net')
			expect(sendSpy).toHaveBeenCalledWith('628888@s.whatsapp.net', { text: 'No calls please' })
			expect(groupUpdateSpy).toHaveBeenCalledWith('120363111@g.us', ['628333@s.whatsapp.net'], 'remove')
			expect(violations).toEqual(['group_link'])
			expect(readSpy).toHaveBeenCalled()

			// Custom plugin registration + teardown on client.end()
			let tornDown = false
			await client.register(
				defineWiersectPlugin({
					name: 'custom-test-plugin',
					setup: () => () => {
						tornDown = true
					}
				})
			)

			await stopAntiCall?.()
			await stopMod?.()
			await stopRead?.()
			await client.end(undefined)
			expect(tornDown).toBe(true)
		})
	})

	describe('Signed Webhooks, Embedded HTTP Bridge & Multi-Account Fleet', () => {
		it('signs and verifies HMAC-SHA256 webhooks with replay window and dispatches with retries + dead-letter', async () => {
			const secret = 'whsec_wiersect_2026'
			const nowSec = Math.floor(Date.now() / 1000)
			const body = '{"event":"message.received"}'
			const sig = signWebhookPayload(body, secret, nowSec)

			expect(verifyWebhookSignature(body, sig, secret, nowSec)).toBe(true)
			expect(verifyWebhookSignature(body + '!', sig, secret, nowSec)).toBe(false)
			expect(verifyWebhookSignature(body, sig, 'wrong-secret', nowSec)).toBe(false)
			expect(verifyWebhookSignature(body, sig, secret, nowSec - 1000, 300)).toBe(false)

			const deadLetters: number[] = []
			const fetchSpy = jest
				.spyOn(globalThis, 'fetch')
				.mockResolvedValueOnce(new Response('err', { status: 503 }))
				.mockResolvedValueOnce(new Response('ok', { status: 200 }))
				.mockResolvedValue(new Response('down', { status: 500 }))

			try {
				const dispatcher = createWebhookDispatcher({
					url: 'https://hook.wiersect.local/events',
					secret,
					maxRetries: 1,
					retryDelayMs: 10,
					onDeadLetter: info => {
						deadLetters.push(info.attempts)
					}
				})

				const ok = await dispatcher.emitEvent('message.received', { text: 'hi' })
				expect(ok).toBe(true)
				expect(fetchSpy).toHaveBeenCalledTimes(2)

				const fail = await dispatcher.emitEvent('button.clicked', { id: 'buy' })
				expect(fail).toBe(false)
				expect(deadLetters).toEqual([2])
			} finally {
				fetchSpy.mockRestore()
			}
		})

		it('serves /health, /metrics (Prometheus), and authenticated /send/text on WiersectHttpBridge', async () => {
			const telemetry = createWiersectTelemetry()
			telemetry.recordOutgoing(5)
			const sentPayloads: unknown[] = []
			const bridge = createWiersectBridge(
				{
					status: 'open',
					user: { id: '628111@s.whatsapp.net', name: 'BridgeBot' },
					telemetry,
					sendQueue: { size: 1, pending: 0 },
					sendMessage: async (jid, content) => {
						sentPayloads.push({ jid, content })
						return { key: { remoteJid: jid, id: 'HTTP-SENT-1', fromMe: true } }
					}
				},
				{ apiKey: 'secret-api-key', publicHealth: true }
			)

			const { url } = await bridge.start(0, '127.0.0.1')
			try {
				const healthRes = await fetch(`${url}/health`)
				expect(healthRes.status).toBe(200)
				const healthJson = (await healthRes.json()) as { engine: string; version: string; ok: boolean }
				expect(healthJson).toMatchObject({ ok: true, engine: WIERSECT_NAME, version: WIERSECT_VERSION })

				const unauthRes = await fetch(`${url}/metrics`)
				expect(unauthRes.status).toBe(401)

				const promRes = await fetch(`${url}/metrics?format=prometheus`, {
					headers: { Authorization: 'Bearer secret-api-key' }
				})
				expect(promRes.status).toBe(200)
				const promText = await promRes.text()
				expect(promText).toContain('wiersect_wacore_messages_sent_total 5')

				const sendRes = await fetch(`${url}/send/text`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json', 'X-API-Key': 'secret-api-key' },
					body: JSON.stringify({ jid: '628222@s.whatsapp.net', text: 'From REST Bridge' })
				})
				expect(sendRes.status).toBe(200)
				expect(await sendRes.json()).toEqual({ ok: true, id: 'HTTP-SENT-1' })
				expect(sentPayloads).toEqual([{ jid: '628222@s.whatsapp.net', content: { text: 'From REST Bridge' } }])
			} finally {
				await bridge.stop()
			}
		})

		it('orchestrates multiple bots in WiersectFleet with round-robin dispatch and automatic failover', async () => {
			const fleet = createWiersectFleet()
			const botA = await connectWiersect({ session: ':memory:', autoConnect: false, logger: P({ level: 'silent' }) })
			const botB = await connectWiersect({ session: ':memory:', autoConnect: false, logger: P({ level: 'silent' }) })

			let failBotA = false
			botA.sendMessage = jest.fn(async (jid: string) => {
				if (failBotA) {
					throw new Error('Bot A offline')
				}

				return { key: { remoteJid: jid, id: 'A-1', fromMe: true } }
			})

			botB.sendMessage = jest.fn(async (jid: string) => {
				return { key: { remoteJid: jid, id: 'B-1', fromMe: true } }
			})

			fleet.attach('bot-a', botA).attach('bot-b', botB)
			expect(fleet.size).toBe(2)
			expect(fleet.list().map(b => b.botId)).toEqual(['bot-a', 'bot-b'])

			// Round-robin alternates bot-a -> bot-b
			const first = await fleet.dispatchSend('6281@s.whatsapp.net', { text: '1' })
			const second = await fleet.dispatchSend('6281@s.whatsapp.net', { text: '2' })
			expect(first.botId).toBe('bot-a')
			expect(second.botId).toBe('bot-b')

			// Failover from bot-a to bot-b when bot-a fails
			failBotA = true
			const failoverRes = await fleet.dispatchSend('6281@s.whatsapp.net', { text: '3' }, { preferredBotId: 'bot-a' })
			expect(failoverRes.botId).toBe('bot-b')
			expect(failoverRes.message?.key.id).toBe('B-1')

			// Aggregated fleet message bus
			const seenOnBus: string[] = []
			fleet.on('message', ({ botId, message }) => {
				seenOnBus.push(`${botId}:${message.text}`)
			})
			botB.ev.emit('messages.upsert', {
				type: 'notify',
				messages: [
					{
						key: { remoteJid: '6285@s.whatsapp.net', id: 'F-MSG-1', fromMe: false },
						message: { conversation: 'fleet-hello' }
					}
				]
			})
			await waitImmediate()
			expect(seenOnBus).toEqual(['bot-b:fleet-hello'])

			await fleet.stopAll()
			expect(fleet.size).toBe(0)
		})
	})
})
