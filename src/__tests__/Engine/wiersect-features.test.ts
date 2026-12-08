import { jest } from '@jest/globals'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import P from 'pino'
import { proto } from 'protococktail'
import {
	createWiersectLogger,
	formatPairingBanner,
	renderWiersectBanner,
	WIERSECT_NAME,
	WIERSECT_VERSION
} from '../../Branding'
import { awaitButton, awaitMessage, createMessageCollector } from '../../Collector'
import { createSmartReconnectPolicy } from '../../Lifecycle'
import { sendAlbumMessage, sendStatusMentionMessage } from '../../Media'
import { normalizeCustomPairingCode, normalizePhoneNumber, requestCustomPairingCode } from '../../Pairing'
import { WiersectSendQueue } from '../../Queue'
import { createWiersectStore } from '../../Store'
import type { BaileysEventEmitter, GroupMetadata, MediaConnInfo } from '../../Types'
import { DisconnectReason } from '../../Types'
import { Browsers } from '../../Utils/browser-utils'
import { type BinaryNode, getBinaryNodeChild, getBinaryNodeChildren, STORIES_JID } from '../../WABinary'

const me = '11111:1@s.whatsapp.net'
const peer = '22222@s.whatsapp.net'
const group = '33333@g.us'
const sendNode = jest.fn<(node: BinaryNode) => Promise<void>>()
const registerConnectionEndHandler = jest.fn<(handler: () => void) => void>()
const registerSocketEndHandler = jest.fn<(handler: () => void) => void>()

const mediaConn: MediaConnInfo = {
	auth: 'test-auth',
	ttl: 60,
	hosts: [{ hostname: 'upload.example.test', maxContentLengthBytes: 1024 }],
	fetchDate: new Date()
}

jest.unstable_mockModule('../../Socket/newsletter', () => ({
	makeNewsletterSocket: () => ({
		authState: {
			creds: { me: { id: me } },
			keys: {
				get: async (type: string, ids: string[]) =>
					type === 'tctoken'
						? Object.fromEntries(ids.map(id => [id, { senderTimestamp: Math.floor(Date.now() / 1000) }]))
						: {},
				set: async () => {}
			}
		},
		groupMetadata: async (jid: string): Promise<GroupMetadata> => ({
			id: jid,
			owner: undefined,
			subject: 'Wiersect Group',
			participants: [{ id: peer, admin: null }]
		}),
		executeUSyncQuery: async () => ({ list: [] }),
		signalRepository: {
			lidMapping: { getLIDForPN: async () => null, getPNForLID: async () => null },
			validateSession: async () => ({ exists: true }),
			encryptMessage: async ({ data }: { data: Uint8Array }) => ({ type: 'msg', ciphertext: data }),
			encryptGroupMessage: async ({ data }: { data: Uint8Array }) => ({
				ciphertext: data,
				senderKeyDistributionMessage: new Uint8Array([1, 2, 3])
			})
		},
		serverProps: {},
		ev: new EventEmitter(),
		ws: new EventEmitter(),
		refreshMediaConn: async () => mediaConn,
		getMediaHost: () => 'upload.example.test',
		registerSocketEndHandler,
		registerConnectionEndHandler,
		sendNode
	})
}))

const { DEFAULT_CONNECTION_CONFIG } = await import('../../Defaults')
const { makeMessagesSocket } = await import('../../Socket/messages-send')

describe('@wiersect/wacore modules', () => {
	describe('Branding', () => {
		it('renders startup banner, pairing banner, custom logger, and Browsers.wiersect', () => {
			const banner = renderWiersectBanner({ useColor: false })
			expect(banner).toContain(WIERSECT_NAME)
			expect(banner).toContain(WIERSECT_VERSION)
			expect(banner).toContain('Anti-Spam Send Queue')

			const pairing = formatPairingBanner('WIER-SECT', '6281234567890')
			expect(pairing).toContain('WIER-SECT')
			expect(pairing).toContain('+6281234567890')

			expect(Browsers.wiersect('Studio')).toEqual(['Wiersect', 'Studio', WIERSECT_VERSION])
			const logger = createWiersectLogger({ level: 'silent' })
			expect(typeof logger.info).toBe('function')
		})
	})

	describe('Pairing', () => {
		it('normalizes formatted phone numbers and 8-character custom pairing codes', async () => {
			expect(normalizePhoneNumber('+62 812-3456-7890')).toBe('6281234567890')
			expect(() => normalizePhoneNumber('123')).toThrow()

			expect(normalizeCustomPairingCode('w1er-sect')).toEqual({
				code: 'W1ERSECT',
				formatted: 'W1ER-SECT'
			})

			expect(() => normalizeCustomPairingCode('WIERSECT')).toThrow(/0, I, O, or U/)
			expect(() => normalizeCustomPairingCode('BOTWA001')).toThrow(/0, I, O, or U/)
			expect(() => normalizeCustomPairingCode('VELOXMD8')).toThrow(/0, I, O, or U/)
			expect(() => normalizeCustomPairingCode('TESTUUUU')).toThrow(/0, I, O, or U/)

			const padded = normalizeCustomPairingCode('w1er', { padRandom: true })
			expect(padded.code).toMatch(/^W1ER[1-9A-HJ-NP-TV-Z]{4}$/)
			expect(padded.formatted).toMatch(/^W1ER-[1-9A-HJ-NP-TV-Z]{4}$/)

			const random = normalizeCustomPairingCode()
			expect(random.code).toHaveLength(8)
			expect(random.formatted).toMatch(/^[1-9A-HJ-NP-TV-Z]{4}-[1-9A-HJ-NP-TV-Z]{4}$/)

			const requestPairingCode = jest.fn(async (_phone: string, code?: string) => code ?? 'ABCDEFGH')
			const res = await requestCustomPairingCode({ requestPairingCode }, '+62 811-2233-4455', 'w1er-sect')
			expect(requestPairingCode).toHaveBeenCalledWith('6281122334455', 'W1ERSECT')
			expect(res.formatted).toBe('W1ER-SECT')
			expect(res.banner).toContain('W1ER-SECT')
		})
	})

	describe('Queue (Anti-Spam)', () => {
		it('enforces pacing delay, supports pause/resume, and runs onBeforeRun hooks', async () => {
			const queue = new WiersectSendQueue({ minDelayMs: 40, jitterMs: 0, maxConcurrent: 1 })
			const timestamps: number[] = []
			const events: string[] = []

			const p1 = queue.enqueue(
				async () => {
					timestamps.push(Date.now())
					events.push('send-1')
					return 1
				},
				{
					onBeforeRun: async () => {
						events.push('typing-1')
					}
				}
			)

			const p2 = queue.enqueue(async () => {
				timestamps.push(Date.now())
				events.push('send-2')
				return 2
			})

			expect(await Promise.all([p1, p2])).toEqual([1, 2])
			expect(events).toEqual(['typing-1', 'send-1', 'send-2'])
			expect(timestamps[1]! - timestamps[0]!).toBeGreaterThanOrEqual(30)

			queue.pause()
			expect(queue.isPaused).toBe(true)
			let ran = false
			const pausedPromise = queue.enqueue(async () => {
				ran = true
				return 'ok'
			})
			await new Promise(resolve => setTimeout(resolve, 25))
			expect(ran).toBe(false)
			expect(queue.size).toBe(1)

			queue.resume()
			expect(await pausedPromise).toBe('ok')
			expect(ran).toBe(true)
		})
	})

	describe('Store (Memory + Atomic File Persistence)', () => {
		it('binds socket events, evicts oldest messages beyond maxMessagesPerChat, and persists atomically', async () => {
			const store = createWiersectStore({ maxMessagesPerChat: 10 })
			const ev = new EventEmitter() as unknown as BaileysEventEmitter
			const unbind = store.bind(ev)

			ev.emit('chats.upsert', [{ id: peer, name: 'Budi' }])
			ev.emit('contacts.upsert', [{ id: peer, notify: 'Budi WA' }])
			ev.emit('groups.upsert', [
				{ id: group, owner: undefined, subject: 'Tim Dev', participants: [{ id: peer, admin: null }] }
			])

			for (let i = 1; i <= 12; i++) {
				ev.emit('messages.upsert', {
					type: 'notify',
					messages: [
						{
							key: { remoteJid: peer, id: `MSG_${i}`, fromMe: false },
							message: { conversation: `hello ${i}` }
						}
					]
				})
			}

			expect(store.messages.get(peer)?.size).toBe(10)
			expect(store.loadMessage(peer, 'MSG_1')).toBeUndefined()
			expect(store.loadMessage(peer, 'MSG_2')).toBeUndefined()
			expect((await store.getMessage({ remoteJid: peer, id: 'MSG_12' }))?.conversation).toBe('hello 12')
			expect((await store.cachedGroupMetadata(group))?.subject).toBe('Tim Dev')

			const filePath = join(tmpdir(), `wiersect-store-${Date.now()}.json`)
			await store.writeToFile(filePath)

			const reloaded = createWiersectStore({ maxMessagesPerChat: 10 })
			expect(await reloaded.readFromFile(filePath)).toBe(true)
			expect((await reloaded.getMessage({ remoteJid: peer, id: 'MSG_12' }))?.conversation).toBe('hello 12')
			expect((await reloaded.cachedGroupMetadata(group))?.subject).toBe('Tim Dev')

			unbind()
			await fs.unlink(filePath).catch(() => {})
		})
	})

	describe('Collector (awaitMessage, awaitButton, createCollector)', () => {
		it('awaits matching messages and filtered button clicks, and rejects on timeout', async () => {
			const ev = new EventEmitter() as unknown as BaileysEventEmitter

			const msgPromise = awaitMessage(ev, peer, {
				filter: m => m.message?.conversation === 'konfirmasi',
				timeoutMs: 2000
			})

			// Ignored message
			ev.emit('messages.upsert', {
				type: 'notify',
				messages: [{ key: { remoteJid: peer, id: 'A1', fromMe: false }, message: { conversation: 'halo' } }]
			})
			// Matching message
			ev.emit('messages.upsert', {
				type: 'notify',
				messages: [{ key: { remoteJid: peer, id: 'A2', fromMe: false }, message: { conversation: 'konfirmasi' } }]
			})

			const collectedMsg = await msgPromise
			expect(collectedMsg.key.id).toBe('A2')

			const btnPromise = awaitButton(ev, peer, { allowedIds: ['pay_now'], timeoutMs: 2000 })
			ev.emit('messages.upsert', {
				type: 'notify',
				messages: [
					{
						key: { remoteJid: peer, id: 'B1', fromMe: false },
						message: {
							interactiveResponseMessage: {
								body: { text: 'Bayar' },
								nativeFlowResponseMessage: {
									name: 'quick_reply',
									paramsJson: JSON.stringify({ id: 'pay_now' })
								}
							}
						}
					}
				]
			})

			const { button } = await btnPromise
			expect(button.type).toBe('native_flow')
			expect(button.id).toBe('pay_now')

			const collector = createMessageCollector(ev, '*', { max: 2, timeoutMs: 2000 })
			const ended = new Promise<string>(resolve => collector.once('end', (_items, reason: string) => resolve(reason)))
			ev.emit('messages.upsert', {
				type: 'notify',
				messages: [
					{ key: { remoteJid: peer, id: 'C1', fromMe: false }, message: { conversation: '1' } },
					{ key: { remoteJid: peer, id: 'C2', fromMe: false }, message: { conversation: '2' } }
				]
			})
			expect(await ended).toBe('limit')
			expect(collector.collected).toHaveLength(2)

			await expect(awaitMessage(ev, peer, { timeoutMs: 20 })).rejects.toMatchObject({
				output: { statusCode: 408 }
			})
		})
	})

	describe('Lifecycle (createSmartReconnectPolicy)', () => {
		it('returns 0ms on 515, exponential backoff on transient errors, and false on fatal/maxAttempts', () => {
			const attempts: number[] = []
			const fatals: number[] = []
			const policy = createSmartReconnectPolicy({
				maxAttempts: 3,
				baseDelayMs: 500,
				maxDelayMs: 5000,
				jitterMs: 0,
				onReconnectAttempt: ctx => attempts.push(ctx.delayMs),
				onFatalDisconnect: ctx => fatals.push(ctx.statusCode ?? -1)
			})

			expect(
				policy({
					error: undefined,
					statusCode: DisconnectReason.restartRequired,
					initiatedBy: 'server',
					attempt: 1,
					isLoggedIn: true
				})
			).toBe(0)

			expect(
				policy({
					error: undefined,
					statusCode: DisconnectReason.connectionClosed,
					initiatedBy: 'transport',
					attempt: 1,
					isLoggedIn: true
				})
			).toBe(500)

			expect(
				policy({
					error: undefined,
					statusCode: DisconnectReason.connectionClosed,
					initiatedBy: 'transport',
					attempt: 2,
					isLoggedIn: true
				})
			).toBe(1000)

			expect(
				policy({
					error: undefined,
					statusCode: DisconnectReason.connectionClosed,
					initiatedBy: 'transport',
					attempt: 4,
					isLoggedIn: true
				})
			).toBe(false)

			expect(
				policy({
					error: undefined,
					statusCode: DisconnectReason.loggedOut,
					initiatedBy: 'server',
					attempt: 1,
					isLoggedIn: true
				})
			).toBe(false)

			expect(attempts).toEqual([0, 500, 1000])
			expect(fatals).toEqual([DisconnectReason.connectionClosed, DisconnectReason.loggedOut])
		})
	})

	describe('Media (sendAlbum & sendStatusMention)', () => {
		let sock: ReturnType<typeof makeMessagesSocket>
		let fetchUpload: jest.SpiedFunction<typeof fetch>
		let originalBunDescriptor: PropertyDescriptor | undefined

		beforeEach(async () => {
			sendNode.mockResolvedValue(undefined)
			originalBunDescriptor = Object.getOwnPropertyDescriptor(process.versions, 'bun')
			Object.defineProperty(process.versions, 'bun', { value: 'test-runtime', configurable: true })
			fetchUpload = jest
				.spyOn(globalThis, 'fetch')
				.mockImplementation(async () => Response.json({ direct_path: '/test-media', handle: 'upload-handle' }))
			sock = makeMessagesSocket({
				...DEFAULT_CONNECTION_CONFIG,
				emitOwnEvents: false,
				logger: P({ level: 'silent' })
			})
			await sock.userDevicesCache.set('11111', [])
			await sock.userDevicesCache.set('22222', [{ user: '22222', device: 0, server: 's.whatsapp.net' }])
		})

		afterEach(() => {
			for (const [cleanup] of registerSocketEndHandler.mock.calls) cleanup()
			fetchUpload.mockRestore()
			jest.resetAllMocks()
			if (originalBunDescriptor) {
				Object.defineProperty(process.versions, 'bun', originalBunDescriptor)
			} else {
				delete (process.versions as { bun?: string }).bun
			}
		})

		it('sends parent albumMessage and linked MEDIA_ALBUM children via sendAlbumMessage and sendMessage({ album: [...] })', async () => {
			const res = await sendAlbumMessage(
				sock,
				peer,
				[
					{ image: Buffer.from('img-1'), caption: 'Slide 1' },
					{ image: Buffer.from('img-2'), caption: 'Slide 2' }
				],
				{ delayMs: 0 }
			)

			expect(res.parent.message?.albumMessage?.expectedImageCount).toBe(2)
			expect(res.parent.message?.albumMessage?.expectedVideoCount).toBe(0)
			expect(res.messages).toHaveLength(2)
			expect(res.messages[0]?.message?.messageContextInfo?.messageAssociation?.associationType).toBe(
				proto.MessageAssociation.AssociationType.MEDIA_ALBUM
			)
			expect(res.messages[0]?.message?.messageContextInfo?.messageAssociation?.parentMessageKey?.id).toBe(
				res.parent.key.id
			)

			sendNode.mockClear()
			const parentFromSendMessage = await sock.sendMessage(
				peer,
				{
					album: [{ image: Buffer.from('img-a') }, { image: Buffer.from('img-b') }]
				},
				{ albumDelayMs: 0 }
			)
			expect(parentFromSendMessage?.message?.albumMessage?.expectedImageCount).toBe(2)
			// 1 parent + 2 children = 3 outgoing stanzas
			expect(sendNode).toHaveBeenCalledTimes(3)
		})

		it('publishes status to status@broadcast with mentioned_users and sends private & group mention protocol messages', async () => {
			const result = await sendStatusMentionMessage(
				sock,
				[peer, group],
				{ text: 'Halo status mention!' },
				{ delayMs: 0 }
			)

			expect(result.mentionedJids).toEqual([peer, group])
			// 1 status@broadcast + 1 private mention + 1 group mention = 3 stanzas
			expect(sendNode).toHaveBeenCalledTimes(3)

			const broadcastStanza = sendNode.mock.calls[0]![0]
			expect(broadcastStanza.attrs.to).toBe(STORIES_JID)
			const metaNode = getBinaryNodeChild(broadcastStanza, 'meta')
			const mentionedUsers = getBinaryNodeChild(metaNode, 'mentioned_users')
			const toNodes = getBinaryNodeChildren(mentionedUsers, 'to')
			expect(toNodes.map(n => n.attrs.jid)).toEqual([peer, group])

			const privateMentionStanza = sendNode.mock.calls[1]![0]
			expect(privateMentionStanza.attrs.to).toBe(peer)
			expect(getBinaryNodeChild(privateMentionStanza, 'meta')?.attrs).toEqual({ is_status_mention: 'true' })

			const groupMentionStanza = sendNode.mock.calls[2]![0]
			expect(groupMentionStanza.attrs.to).toBe(group)
			expect(getBinaryNodeChild(groupMentionStanza, 'meta')?.attrs).toEqual({ is_group_status_mention: 'true' })
		})
	})
})
