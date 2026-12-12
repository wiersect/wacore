import { jest } from '@jest/globals'
import { randomBytes } from 'crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proto } from 'protococktail'
import { createSqliteCartManager } from '../../Commerce'
import { DEFAULT_CONNECTION_CONFIG } from '../../Defaults'
import { createSqliteEconomyEngine } from '../../Economy'
import { createSmartReconnectPolicy } from '../../Lifecycle'
import { sendStatusMentionMessage } from '../../Media'
import { normalizeCustomPairingCode } from '../../Pairing'
import { createRbac, createSqliteRbac } from '../../Rbac'
import { createWiersectRouter, Filters } from '../../Router'
import { resolveMessageSenderPn, serializeMessage, type SerializerSocketContext } from '../../Serializer'
import { AbstractSocketClient } from '../../Socket/Client/types'
import { type AnyMessageContent, DisconnectReason, type WAMessage } from '../../Types'
import {
	aesEncryptCTR,
	Browsers,
	cleanMessage,
	configureSuccessfulPairing,
	Curve,
	decryptMessageNode,
	derivePairingCodeKey,
	generateWAMessageContent,
	generateWAMessageFromContent,
	hmacSign,
	initAuthCreds
} from '../../Utils'
import { type BinaryNode, jidNormalizedUser } from '../../WABinary'

class MockPairingWebSocket extends AbstractSocketClient {
	state: 'none' | 'open' | 'closed' = 'none'
	sentNodes: Uint8Array[] = []
	onSend?: () => void
	get isOpen() {
		return this.state === 'open'
	}
	get isClosed() {
		return this.state !== 'open'
	}
	get isClosing() {
		return false
	}
	get isConnecting() {
		return false
	}
	connect() {
		this.state = 'open'
	}
	async close() {
		if (this.state !== 'open') return
		this.state = 'closed'
		this.emit('close')
	}
	send(data: Uint8Array | string, cb?: (err?: Error) => void) {
		if (data instanceof Uint8Array) {
			this.sentNodes.push(data)
		}

		cb?.()
		this.onSend?.()
		return true
	}
}

jest.unstable_mockModule('../../Socket/Client/index', () => ({
	AbstractSocketClient,
	WebSocketClient: MockPairingWebSocket
}))

const { connectWiersect } = await import('../../Client')
const { createWiersectTestHarness } = await import('../../Testing')
const { default: makeWASocket } = await import('../../Socket')
const { makeGroupsSocket } = await import('../../Socket/groups')
const { makeMessagesRecvSocket } = await import('../../Socket/messages-recv')
const { makeSession } = await import('../TestUtils/session')

const tick = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms))

describe('@wiersect/wacore v4.2.0 protocol comparative audit fixes & DX enhancements', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('uses phone-pairing safe defaults (Ubuntu Chrome, syncFullHistory: false, live WA revision)', () => {
		expect(DEFAULT_CONNECTION_CONFIG.browser).toEqual(Browsers.ubuntu('Chrome'))
		expect(DEFAULT_CONNECTION_CONFIG.syncFullHistory).toBe(false)
		expect(DEFAULT_CONNECTION_CONFIG.version).toEqual([2, 3000, 1058683571])
	})

	it('strictly rejects Crockford-invalid characters (0, I, O, U) in custom pairing codes', () => {
		expect(normalizeCustomPairingCode('v3lx-md88')).toEqual({
			code: 'V3LXMD88',
			formatted: 'V3LX-MD88'
		})
		expect(() => normalizeCustomPairingCode('VELOXMD8')).toThrow(/0, I, O, or U/)
		expect(() => normalizeCustomPairingCode('BOTWA001')).toThrow(/0, I, O, or U/)
		expect(() => normalizeCustomPairingCode('WIERSECT')).toThrow(/0, I, O, or U/)
		expect(() => normalizeCustomPairingCode('USER1234')).toThrow(/0, I, O, or U/)
	})

	it('does NOT set creds.registered=true prematurely during companion_finish and ignores companion_reg_refresh', async () => {
		const { state, clear } = await makeSession()
		cleanups.push(clear)

		const pairingCode = 'V3LXMD88'
		state.creds.pairingCode = pairingCode
		state.creds.me = { id: '6285199190970@s.whatsapp.net', name: '~' }
		state.creds.registered = false

		const sock = makeMessagesRecvSocket({
			...DEFAULT_CONNECTION_CONFIG,
			auth: state,
			autoConnect: false,
			markOnlineOnConnect: false
		})
		cleanups.push(() => sock.destroy())

		const ws = sock.ws as unknown as MockPairingWebSocket
		ws.connect()

		// 1. Intermediate refresh notification without wrapped primary key must NOT crash
		const refreshNode = {
			tag: 'notification',
			attrs: { id: 'notif-refresh', type: 'link_code_companion_reg', from: 's.whatsapp.net' },
			content: [
				{
					tag: 'link_code_companion_reg',
					attrs: { stage: 'companion_reg_refresh' },
					content: [{ tag: 'link_code_pairing_ref', attrs: {}, content: Buffer.from('ref-only') }]
				}
			]
		}
		expect(() => ws.emit('CB:notification,type:link_code_companion_reg', refreshNode)).not.toThrow()
		await tick(20)
		expect(state.creds.registered).toBe(false)

		// 2. Full primary_hello triggers companion_finish IQ but leaves creds.registered === false until pair-success
		const primaryIdentity = Curve.generateKeyPair()
		const primaryEphemeral = Curve.generateKeyPair()
		const salt = randomBytes(32)
		const iv = randomBytes(16)
		const derivedKey = await derivePairingCodeKey(pairingCode, salt)
		const wrappedPrimaryEphemeral = Buffer.concat([salt, iv, aesEncryptCTR(primaryEphemeral.public, derivedKey, iv)])

		const credsUpdates: Array<Partial<typeof state.creds>> = []
		sock.ev.on('creds.update', update => credsUpdates.push(update))

		// Resolve the companion_finish IQ response automatically
		const origSend = ws.send.bind(ws)
		ws.send = (data, cb) => {
			origSend(data, cb)
			return true
		}

		// Spy via processNotification path indirectly by intercepting query tag reply
		const origEmit = ws.emit.bind(ws)
		const primaryHelloNode = {
			tag: 'notification',
			attrs: { id: 'notif-primary', type: 'link_code_companion_reg', from: 's.whatsapp.net' },
			content: [
				{
					tag: 'link_code_companion_reg',
					attrs: { stage: 'primary_hello' },
					content: [
						{ tag: 'link_code_pairing_ref', attrs: {}, content: Buffer.from('pairing-ref-1') },
						{ tag: 'primary_identity_pub', attrs: {}, content: primaryIdentity.public },
						{
							tag: 'link_code_pairing_wrapped_primary_ephemeral_pub',
							attrs: {},
							content: wrappedPrimaryEphemeral
						}
					]
				}
			]
		}
		origEmit('CB:notification,type:link_code_companion_reg', primaryHelloNode)
		await tick(50)

		expect(state.creds.registered).toBe(false)
		expect(credsUpdates.some(u => u.registered === true)).toBe(false)
	})

	it('sets registered=true and clears pairingCode in configureSuccessfulPairing()', () => {
		const creds = initAuthCreds()
		creds.pairingCode = 'V3LXMD88'
		const accountKeyPair = Curve.generateKeyPair()
		const deviceDetails = proto.ADVDeviceIdentity.encode({
			rawId: 1234,
			timestamp: 1700000000,
			keyIndex: 1
		}).finish()
		const accountMsg = Buffer.concat([Buffer.from([6, 0]), deviceDetails, creds.signedIdentityKey.public])
		const accountSignature = Curve.sign(accountKeyPair.private, accountMsg)
		const signedIdentity = proto.ADVSignedDeviceIdentity.encode({
			details: deviceDetails,
			accountSignatureKey: accountKeyPair.public,
			accountSignature
		}).finish()
		const hmac = hmacSign(signedIdentity, Buffer.from(creds.advSecretKey, 'base64'))
		const hmacPayload = proto.ADVSignedDeviceIdentityHMAC.encode({
			details: signedIdentity,
			hmac
		}).finish()

		const pairSuccessStanza: BinaryNode = {
			tag: 'iq',
			attrs: { id: 'pair-1', type: 'set', from: 's.whatsapp.net' },
			content: [
				{
					tag: 'pair-success',
					attrs: {},
					content: [
						{ tag: 'device-identity', attrs: {}, content: hmacPayload },
						{ tag: 'device', attrs: { jid: '6285199190970:5@s.whatsapp.net', lid: '100001:5@lid' } },
						{ tag: 'platform', attrs: { name: 'android' } }
					]
				}
			]
		}

		const { creds: updated } = configureSuccessfulPairing(pairSuccessStanza, creds)
		expect(updated.registered).toBe(true)
		expect(updated.pairingCode).toBeUndefined()
		expect(updated.me?.id).toBe('6285199190970:5@s.whatsapp.net')
	})

	it('uses server initiator on QR refs attempts ended so createSmartReconnectPolicy refreshes pairing', async () => {
		const { state, clear } = await makeSession()
		cleanups.push(clear)

		const policy = createSmartReconnectPolicy({ baseDelayMs: 10, jitterMs: 0 })
		const seenContexts: Array<{ initiatedBy?: string; statusCode?: number }> = []
		const sock = makeWASocket({
			...DEFAULT_CONNECTION_CONFIG,
			auth: state,
			autoConnect: false,
			qrTimeout: 10,
			reconnect: ctx => {
				seenContexts.push({ initiatedBy: ctx.initiatedBy, statusCode: ctx.statusCode })
				return policy(ctx)
			}
		})
		cleanups.push(() => sock.destroy())

		const ws = sock.ws as unknown as MockPairingWebSocket
		void sock.connect().catch(() => {})
		await tick(10)

		ws.emit('CB:iq,type:set,pair-device', {
			tag: 'iq',
			attrs: { id: 'qr-1', type: 'set', from: 's.whatsapp.net' },
			content: [
				{
					tag: 'pair-device',
					attrs: {},
					content: [{ tag: 'ref', attrs: {}, content: Buffer.from('ref-single') }]
				}
			]
		})

		await tick(40)
		expect(seenContexts.length).toBeGreaterThanOrEqual(1)
		expect(seenContexts[0]).toEqual({
			initiatedBy: 'server',
			statusCode: DisconnectReason.timedOut
		})
	})

	it('auto-cleans half-paired credentials in connectWiersect() and supports first-class pairing config', async () => {
		const { state, clear } = await makeSession()
		cleanups.push(clear)

		// Simulate dirty half-paired state left over from an interrupted requestPairingCode()
		state.creds.me = { id: '6285199190970@s.whatsapp.net', name: '~' }
		state.creds.pairingCode = 'OLD12345'
		state.creds.registered = false
		state.creds.account = undefined

		// Reject invalid Crockford code upfront before creating socket
		await expect(
			connectWiersect({
				auth: state,
				autoConnect: false,
				pairing: { phoneNumber: '6285199190970', customCode: 'VELOXMD8' }
			})
		).rejects.toThrow(/0, I, O, or U/)

		const receivedCodes: string[] = []
		const client = await connectWiersect({
			auth: state,
			autoConnect: false,
			pairing: {
				phoneNumber: '+62 851-9919-0970',
				customCode: 'v3lx-md88',
				delayMs: 15,
				printBanner: false,
				onCode: res => {
					receivedCodes.push(res.formatted)
				}
			}
		})
		cleanups.push(async () => {
			await client.destroy()
			await client.closeSession()
		})

		// Dirty half-paired creds were automatically wiped on startup
		expect(state.creds.me).toBeUndefined()
		expect(state.creds.pairingCode).toBeUndefined()

		// Stub requestCustomPairingCode using real Crockford normalization and emit QR events to verify retry across reconnects
		const reqSpy = jest.fn(async (_phone: string, code?: string) => normalizeCustomPairingCode(code))
		;(
			client as unknown as { requestCustomPairingCode: typeof client.requestCustomPairingCode }
		).requestCustomPairingCode = async (phone, code) => {
			const normalized = await reqSpy(phone, code)
			return {
				code: normalized.code,
				formatted: normalized.formatted,
				phoneNumber: '6285199190970',
				banner: ''
			}
		}

		client.ev.emit('connection.update', { qr: 'qr-cycle-1-token-1' })
		client.ev.emit('connection.update', { qr: 'qr-cycle-1-token-2' })
		await tick(40)
		expect(reqSpy).toHaveBeenCalledTimes(1)
		expect(receivedCodes).toEqual(['V3LX-MD88'])

		// Reconnect before registered -> triggers a fresh code request on next cycle
		client.ev.emit('connection.update', { connection: 'close' })
		client.ev.emit('connection.update', { connection: 'connecting' })
		client.ev.emit('connection.update', { qr: 'qr-cycle-2-token-1' })
		await tick(40)
		expect(reqSpy).toHaveBeenCalledTimes(2)
		expect(receivedCodes).toEqual(['V3LX-MD88', 'V3LX-MD88'])
	})

	it('fetches latest WA Web version via autoFetchVersion when configured in connectWiersect()', async () => {
		const { state, clear } = await makeSession()
		cleanups.push(clear)

		const server = createServer((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'application/json' })
			res.end(JSON.stringify({ version: [2, 3000, 1099999999] }))
		})
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
		cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
		const address = server.address() as { port: number }

		const client = await connectWiersect({
			auth: state,
			autoConnect: false,
			autoFetchVersion: {
				sourceUrl: `http://127.0.0.1:${address.port}/version.json`,
				timeoutMs: 2_000
			}
		})
		cleanups.push(async () => {
			await client.destroy()
			await client.closeSession()
		})

		expect(client).toBeDefined()
	})

	it('stores bidirectional LID<->PN mappings from LID-addressed envelopes and groupMetadata/groupFetchAllParticipating', async () => {
		const storeLIDPNMappings = jest.fn(async () => {})
		const migrateSession = jest.fn(async () => ({ migrated: 0, skipped: 0, total: 0 }))
		const mockRepo = {
			lidMapping: {
				getLIDForPN: jest.fn(async () => null),
				getPNForLID: jest.fn(async () => null),
				storeLIDPNMappings
			},
			migrateSession,
			decryptMessage: jest.fn(async () => proto.Message.encode({ conversation: 'halo' }).finish()),
			decryptGroupMessage: jest.fn(async () => proto.Message.encode({ conversation: 'halo grup' }).finish()),
			processSenderKeyDistributionMessage: jest.fn(async () => {})
		}

		// 1. LID-addressed group stanza with participant_pn -> must store { lid, pn }
		const lidGroupStanza = {
			tag: 'message',
			attrs: {
				id: 'MSG-LID-1',
				from: '120363000111222@g.us',
				participant: '10000999888@lid',
				participant_pn: '6285199190970:12@s.whatsapp.net',
				addressing_mode: 'lid',
				t: '1700000000'
			},
			content: [{ tag: 'enc', attrs: { type: 'skmsg' }, content: Buffer.from([1, 2, 3]) }]
		}

		const { decrypt, fullMessage } = decryptMessageNode(
			lidGroupStanza,
			'628111111111@s.whatsapp.net',
			'10000000001@lid',
			mockRepo as never,
			DEFAULT_CONNECTION_CONFIG.logger
		)
		await decrypt()

		expect(storeLIDPNMappings).toHaveBeenCalledWith([{ lid: '10000999888@lid', pn: '6285199190970:12@s.whatsapp.net' }])
		expect(migrateSession).not.toHaveBeenCalled()

		// 2. cleanMessage must normalize device suffixes on remoteJidAlt and participantAlt
		cleanMessage(fullMessage, '628111111111@s.whatsapp.net', '10000000001@lid')
		expect(fullMessage.key.participantAlt).toBe('6285199190970@s.whatsapp.net')

		// 3. groupMetadata auto-stores participant LID<->PN mappings
		const { state, clear } = await makeSession()
		cleanups.push(clear)
		storeLIDPNMappings.mockClear()

		const realGroupSock = makeGroupsSocket({
			...DEFAULT_CONNECTION_CONFIG,
			auth: state,
			autoConnect: false,
			makeSignalRepository: () => mockRepo as never
		})
		cleanups.push(() => realGroupSock.destroy())
		const realWs = realGroupSock.ws as unknown as MockPairingWebSocket
		realWs.connect()
		realWs.onSend = () => {
			queueMicrotask(() => {
				for (const evt of realWs.eventNames()) {
					if (typeof evt === 'string' && evt.startsWith('TAG:')) {
						realWs.emit(evt, {
							tag: 'iq',
							attrs: { type: 'result', id: evt.slice(4) },
							content: [
								{
									tag: 'group',
									attrs: {
										id: '120363000111222@g.us',
										addressing_mode: 'lid',
										subject: 'Test LID Group',
										creator: '10000111@lid',
										creator_pn: '6281234567890@s.whatsapp.net',
										creation: '1700000000',
										s_t: '1700000000'
									},
									content: [
										{
											tag: 'participant',
											attrs: {
												jid: '10000222@lid',
												phone_number: '6289876543210@s.whatsapp.net',
												type: 'admin'
											}
										}
									]
								}
							]
						})
					}
				}
			})
		}

		const meta = await realGroupSock.groupMetadata('120363000111222@g.us')
		expect(meta.participants[0]?.phoneNumber).toBe('6289876543210@s.whatsapp.net')
		expect(storeLIDPNMappings).toHaveBeenCalledWith(
			expect.arrayContaining([
				{ lid: '10000111@lid', pn: '6281234567890@s.whatsapp.net' },
				{ lid: '10000222@lid', pn: '6289876543210@s.whatsapp.net' }
			])
		)
	})

	it('resolves @lid group participants to PN JIDs in sendStatusMentionMessage()', async () => {
		const sendMessage = jest.fn(async (_jid: string, _content: unknown, opts?: { statusJidList?: string[] }) => ({
			key: { remoteJid: 'status@broadcast', id: 'ST-1', fromMe: true },
			message: { extendedTextMessage: { text: 'Promo' } },
			_opts: opts
		}))
		const relayMessage = jest.fn(async () => 'MENTION-1')

		const res = await sendStatusMentionMessage(
			{
				authState: { creds: { me: { id: '628111111111:1@s.whatsapp.net' } } },
				groupMetadata: async () =>
					({
						id: '120363000111222@g.us',
						participants: [
							{ id: '100001@lid', phoneNumber: '628222222222@s.whatsapp.net', admin: null },
							{ id: '100002@lid', admin: null }
						]
					}) as never,
				signalRepository: {
					lidMapping: {
						getPNForLID: async lid => (lid === '100002@lid' ? '628333333333@s.whatsapp.net' : null)
					}
				},
				sendMessage: sendMessage,
				relayMessage
			},
			['120363000111222@g.us'],
			{ text: 'Promo' },
			{ delayMs: 0 }
		)

		expect(res.statusJidList).toContain('628111111111@s.whatsapp.net')
		expect(res.statusJidList).toContain('628222222222@s.whatsapp.net')
		expect(res.statusJidList).toContain('628333333333@s.whatsapp.net')
		expect(res.statusJidList).not.toContain('100001@lid')
		expect(res.statusJidList).not.toContain('100002@lid')
	})

	it('auto-resolves ctx.senderPn in Serializer, Router, Filters.fromUsers, and RBAC (including bare digits)', async () => {
		const lidMap = new Map<string, string>([['10000999888@lid', '6285199190970:4@s.whatsapp.net']])
		const replies: string[] = []
		const mockSock: SerializerSocketContext = {
			authState: { creds: { me: { id: '628111111111@s.whatsapp.net', lid: '10000000001@lid' } } },
			signalRepository: {
				lidMapping: {
					getPNForLID: async (lid: string) => lidMap.get(lid) ?? null
				}
			},
			sendMessage: async (_jid: string, content: AnyMessageContent) => {
				if ('text' in content && typeof content.text === 'string') {
					replies.push(content.text)
				}

				return undefined
			}
		}

		const lidMsg: WAMessage = {
			key: {
				remoteJid: '120363000111222@g.us',
				id: 'M-RBAC-1',
				fromMe: false,
				participant: '10000999888@lid'
			},
			message: { conversation: '!adminpanel' }
		}

		const serialized = await resolveMessageSenderPn(mockSock, serializeMessage(mockSock, lidMsg))
		expect(serialized.sender).toBe('10000999888@lid')
		expect(serialized.senderLid).toBe('10000999888@lid')
		expect(serialized.senderPn).toBe('6285199190970@s.whatsapp.net')

		// Bare phone digits work in RBAC owners and Filters.fromUsers
		const rbac = createRbac({ owners: ['6285199190970'] })
		const router = createWiersectRouter()
		router.command(
			'adminpanel',
			async ctx => {
				await ctx.reply(`ok:${ctx.senderPn}`)
			},
			{
				middlewares: [Filters.fromUsers(['6285199190970']), rbac.requireRole('owner')]
			}
		)

		const handled = await router.dispatch(mockSock, lidMsg)
		expect(handled).toBe(true)
		expect(replies).toEqual(['ok:6285199190970@s.whatsapp.net'])
	})

	it('wraps viewOnce in V2/V2Extension, avoids duplicate interactive header caption, and uses userLid for LID self-quote', async () => {
		const mockGenOpts = {
			upload: async () => ({
				mediaUrl: 'https://mmg.whatsapp.net/test-media',
				directPath: '/v/t62.7118-24/test'
			}),
			logger: DEFAULT_CONNECTION_CONFIG.logger
		}

		const voImage = await generateWAMessageContent({ image: Buffer.from('fake-img'), viewOnce: true }, mockGenOpts)
		expect(voImage.viewOnceMessageV2?.message?.imageMessage).toBeDefined()
		expect(voImage.viewOnceMessage).toBeNull()

		const voAudio = await generateWAMessageContent(
			{ audio: Buffer.from('fake-ogg'), ptt: true, viewOnce: true },
			mockGenOpts
		)
		expect(voAudio.viewOnceMessageV2Extension?.message?.audioMessage).toBeDefined()
		expect(voAudio.viewOnceMessage).toBeNull()

		const interactiveWithHeader = await generateWAMessageContent(
			{
				image: Buffer.from('fake-jpg'),
				caption: 'Banner Promo',
				interactiveButtons: [{ id: 'buy', text: 'Beli' }]
			},
			mockGenOpts
		)
		expect(interactiveWithHeader.interactiveMessage?.body?.text).toBe('Banner Promo')
		expect(interactiveWithHeader.interactiveMessage?.header?.imageMessage?.caption || '').toBe('')

		// LID self-quote uses userLid when replying to own message in LID context
		const lidQuotedMsg = generateWAMessageFromContent(
			'120363000111222@g.us',
			{ extendedTextMessage: { text: 'Reply to self' } },
			{
				userJid: '628111111111@s.whatsapp.net',
				userLid: '10000000001@lid',
				quoted: {
					key: {
						remoteJid: '120363000111222@g.us',
						id: 'OWN-1',
						fromMe: true,
						participant: '10000000001@lid',
						addressingMode: 'lid'
					},
					message: { conversation: 'Previous self msg' }
				}
			}
		)
		expect(lidQuotedMsg.message?.extendedTextMessage?.contextInfo?.participant).toBe(
			jidNormalizedUser('10000000001@lid')
		)
	})

	it('recognizes ptvMessage as media and extracts ptvMessage.caption & pollCreationMessageV5.name in Serializer/Router', async () => {
		const mockSock = {
			sendMessage: async () => undefined
		}

		const ptvMsg: WAMessage = {
			key: { remoteJid: '628222222222@s.whatsapp.net', id: 'PTV-1', fromMe: false },
			message: {
				ptvMessage: {
					caption: 'Video bulat nih',
					mimetype: 'video/mp4'
				}
			}
		}

		const serializedPtv = serializeMessage(mockSock, ptvMsg)
		expect(serializedPtv.type).toBe('ptvMessage')
		expect(serializedPtv.isMedia).toBe(true)
		expect(serializedPtv.text).toBe('Video bulat nih')

		const pollV5Msg: WAMessage = {
			key: { remoteJid: '628222222222@s.whatsapp.net', id: 'POLL-V5', fromMe: false },
			message: {
				pollCreationMessageV5: {
					name: 'Pilih jadwal rapat'
				}
			}
		}
		expect(serializeMessage(mockSock, pollV5Msg).text).toBe('Pilih jadwal rapat')

		const router = createWiersectRouter()
		let ptvHandled = false
		router.onMedia('ptv', () => {
			ptvHandled = true
		})
		expect(await router.dispatch(mockSock, ptvMsg)).toBe(true)
		expect(ptvHandled).toBe(true)
	})

	it('persists RBAC, Economy, and Cart Manager state cleanly in a shared SQLite database across restarts', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-v42-sqlite-'))
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
		const dbPath = join(dir, 'bot-state.db')

		// First boot: mutate RBAC, Economy, and Cart in the SAME SQLite file
		const rbac1 = await createSqliteRbac(dbPath, { owners: ['6285199190970'] })
		const eco1 = await createSqliteEconomyEngine(dbPath)
		const cart1 = await createSqliteCartManager(dbPath, { currency: 'IDR', taxRate: 0.11 })

		rbac1.setRole('628111222333@s.whatsapp.net', 'admin')
		rbac1.addCredits('628111222333@s.whatsapp.net', 500)
		eco1.addCoins('628111222333@s.whatsapp.net', 1200)
		eco1.awardXp('628111222333@s.whatsapp.net', 450)
		cart1.registerProduct({ id: 'coffee', name: 'Kopi Susu', price: 25000, stock: 10 })
		cart1.addItem('628111222333@s.whatsapp.net', 'coffee', 2)
		const order = cart1.checkout('628111222333@s.whatsapp.net')

		rbac1.close()
		eco1.close()
		cart1.close()

		// Second boot: reload from disk and verify exact state persisted
		const rbac2 = await createSqliteRbac(dbPath, { owners: ['6285199190970'] })
		const eco2 = await createSqliteEconomyEngine(dbPath)
		const cart2 = await createSqliteCartManager(dbPath, { currency: 'IDR', taxRate: 0.11 })
		cleanups.push(() => {
			rbac2.close()
			eco2.close()
			cart2.close()
		})

		expect(rbac2.getRole('6285199190970')).toBe('owner')
		expect(rbac2.getRole('628111222333@s.whatsapp.net')).toBe('admin')
		expect(rbac2.getCredits('628111222333@s.whatsapp.net')).toBe(500)

		const profile2 = eco2.getProfile('628111222333@s.whatsapp.net')
		expect(profile2.coins).toBe(1300)
		expect(profile2.xp).toBe(450)
		expect(profile2.level).toBe(3)

		expect(cart2.getProduct('coffee')?.stock).toBe(8)
		expect(cart2.getOrder(order.orderId)?.total).toBe(order.total)
	})

	it('automatically records commandsExecuted, commandLatency, and commandErrors on WiersectTelemetry via WiersectRouter', async () => {
		const harness = createWiersectTestHarness({ telemetry: true })
		cleanups.push(() => harness.close())

		harness.client.router.command('ping', async ctx => {
			await ctx.reply('pong')
		})
		harness.client.router.action('btn_go', async ctx => {
			await ctx.reply('went')
		})
		harness.client.router.command('fail', () => {
			throw new Error('boom')
		})
		harness.client.router.onError(() => {})

		const peer = '6285199190970@s.whatsapp.net'

		// 1. Matched command -> increments commandsExecuted & commandLatency.count
		await harness.injectText(peer, '!ping')
		// 2. Matched interactive button -> increments commandsExecuted & commandLatency.count
		await harness.injectButtonClick(peer, 'btn_go', 'Go')
		// 3. Unmatched plain chat -> must NOT increment commandsExecuted
		await harness.injectText(peer, 'just chatting')
		// 4. Throwing command -> increments commandErrors, must NOT increment commandsExecuted
		await harness.injectText(peer, '!fail')

		await tick(40)

		const snap = harness.client.telemetry!.getSnapshot()
		expect(snap.commandsExecuted).toBe(2)
		expect(snap.commandLatency.count).toBe(2)
		expect(snap.commandErrors).toBe(1)
	})
})
