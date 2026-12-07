import { afterEach, describe, expect, it } from '@jest/globals'
import { createServer, type Server, type Socket } from 'node:net'
import { createCarousel, createInteractive } from '../../Interactive'
import { createCompositeAuthState, createWriteBehindAuthState } from '../../Persistence'
import { antiCallPlugin, moderationPlugin } from '../../Plugins'
import {
	createRespRedisClient,
	createWiersectRedisStore,
	encodeRespCommand,
	parseRedisUrl,
	type RespValue,
	tryParseRespFrame,
	useRedisAuthState
} from '../../Redis'
import { useMemoryAuthState, useWiersectAuthState } from '../../Session'
import { createWiersectTestHarness } from '../../Testing'
import type { GroupMetadata, WAMessage, WAMessageKey } from '../../Types'
import { STORIES_JID } from '../../WABinary'

/**
 * Lightweight in-process RESP2 TCP server for deterministic Redis protocol & integration testing.
 */
class MockRespServer {
	private server: Server
	private readonly sockets = new Set<Socket>()
	private readonly dbs = new Map<number, Map<string, string | Map<string, string>>>()
	private readonly authPassword: string
	public readonly commands: string[][] = []
	public port = 0

	constructor(password = 'secret') {
		this.authPassword = password
		this.server = createServer(socket => this.handleConnection(socket))
	}

	async start(): Promise<number> {
		await new Promise<void>(resolve => {
			this.server.listen(0, '127.0.0.1', () => resolve())
		})
		const addr = this.server.address()
		this.port = typeof addr === 'object' && addr ? addr.port : 0
		return this.port
	}

	async stop(): Promise<void> {
		for (const socket of this.sockets) {
			socket.destroy()
		}

		this.sockets.clear()
		await new Promise<void>(resolve => {
			this.server.close(() => resolve())
		})
	}

	private getDb(index: number): Map<string, string | Map<string, string>> {
		let store = this.dbs.get(index)
		if (!store) {
			store = new Map()
			this.dbs.set(index, store)
		}

		return store
	}

	private encodeBulk(val: string | null): Buffer {
		if (val === null) {
			return Buffer.from('$-1\r\n', 'ascii')
		}

		const buf = Buffer.from(val, 'utf8')
		return Buffer.concat([Buffer.from(`$${buf.length}\r\n`, 'ascii'), buf, Buffer.from('\r\n', 'ascii')])
	}

	private encodeArray(items: (string | null)[]): Buffer {
		const parts: Buffer[] = [Buffer.from(`*${items.length}\r\n`, 'ascii')]
		for (const item of items) {
			parts.push(this.encodeBulk(item))
		}

		return Buffer.concat(parts)
	}

	private executeCommand(
		db: Map<string, string | Map<string, string>>,
		cmd: string,
		args: string[],
		socket: Socket
	): void {
		if (cmd === 'PING') {
			socket.write('+PONG\r\n')
		} else if (cmd === 'GET') {
			const val = db.get(args[1]!)
			socket.write(this.encodeBulk(typeof val === 'string' ? val : null))
		} else if (cmd === 'SET') {
			db.set(args[1]!, args[2]!)
			socket.write('+OK\r\n')
		} else if (cmd === 'DEL') {
			let removed = 0
			for (const key of args.slice(1)) {
				if (db.delete(key)) {
					removed++
				}
			}

			socket.write(`:${removed}\r\n`)
		} else if (cmd === 'HSET') {
			const key = args[1]!
			let hash = db.get(key)
			if (!(hash instanceof Map)) {
				hash = new Map<string, string>()
				db.set(key, hash)
			}

			let added = 0
			for (let i = 2; i + 1 < args.length; i += 2) {
				if (!hash.has(args[i]!)) {
					added++
				}

				hash.set(args[i]!, args[i + 1]!)
			}

			socket.write(`:${added}\r\n`)
		} else if (cmd === 'HMGET') {
			const hash = db.get(args[1]!)
			const out = args.slice(2).map(field => (hash instanceof Map ? (hash.get(field) ?? null) : null))
			socket.write(this.encodeArray(out))
		} else if (cmd === 'HDEL') {
			const hash = db.get(args[1]!)
			let removed = 0
			if (hash instanceof Map) {
				for (const field of args.slice(2)) {
					if (hash.delete(field)) {
						removed++
					}
				}
			}

			socket.write(`:${removed}\r\n`)
		} else if (cmd === 'HGETALL') {
			const hash = db.get(args[1]!)
			const out: string[] = []
			if (hash instanceof Map) {
				for (const [k, v] of hash.entries()) {
					out.push(k, v)
				}
			}

			socket.write(this.encodeArray(out))
		} else if (cmd === 'HKEYS') {
			const hash = db.get(args[1]!)
			const out = hash instanceof Map ? Array.from(hash.keys()) : []
			socket.write(this.encodeArray(out))
		} else if (cmd === 'EXPIRE') {
			socket.write(db.has(args[1]!) ? ':1\r\n' : ':0\r\n')
		} else {
			socket.write(`-ERR unknown command '${cmd}'\r\n`)
		}
	}

	private handleConnection(socket: Socket): void {
		this.sockets.add(socket)
		socket.on('close', () => this.sockets.delete(socket))

		let buf: Buffer = Buffer.alloc(0)
		let authed = !this.authPassword
		let dbIndex = 0

		socket.on('data', chunk => {
			const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
			buf = buf.length === 0 ? incoming : Buffer.concat([buf, incoming])

			while (buf.length > 0) {
				const frame = tryParseRespFrame(buf, 0)
				if (!frame) {
					break
				}

				buf = frame.nextOffset >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(frame.nextOffset))
				const args = Array.isArray(frame.value) ? frame.value.map(v => String(v ?? '')) : []
				if (args.length === 0) {
					continue
				}

				this.commands.push(args)
				const cmd = args[0]!.toUpperCase()

				if (cmd === 'AUTH') {
					const pwd = args.length >= 3 ? args[2] : args[1]
					if (pwd === this.authPassword) {
						authed = true
						socket.write('+OK\r\n')
					} else {
						socket.write('-ERR invalid password\r\n')
					}

					continue
				}

				if (!authed) {
					socket.write('-NOAUTH Authentication required.\r\n')
					continue
				}

				if (cmd === 'SELECT') {
					dbIndex = Number(args[1] ?? 0)
					socket.write('+OK\r\n')
					continue
				}

				this.executeCommand(this.getDb(dbIndex), cmd, args, socket)
			}
		})
	}
}

describe('@wiersect/wacore v2.1.0 platform modules', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	describe('Domain Coordinators (@wiersect/wacore/coordinators)', () => {
		it('exposes messages, groups, presence, and status coordinators on WiersectClient', async () => {
			const harness = createWiersectTestHarness()
			cleanups.push(() => harness.close())

			const { client } = harness
			const chatJid = '6281234567890@s.whatsapp.net'
			const groupJid = '120363000000000123@g.us'
			const memberJid = '6289876543210@s.whatsapp.net'

			await client.messages.sendText(chatJid, 'Hello Coordinator')
			expect(harness.lastSent()?.content).toEqual({ text: 'Hello Coordinator' })

			const interactive = createInteractive().title('T').body('B').quickReply('Go', 'go_btn')
			await client.messages.sendInteractive(chatJid, interactive)
			expect(harness.lastSent()?.content).toMatchObject({ title: 'T', text: 'B' })

			const carousel = createCarousel()
				.text('Deck')
				.card(c => c.title('C1').quickReply('Pick', 'p1'))
			await client.messages.sendCarousel(chatJid, carousel)
			expect(harness.lastSent()?.content).toMatchObject({ text: 'Deck' })

			const targetKey: WAMessageKey = { remoteJid: chatJid, id: 'MSG-1', fromMe: false }
			await client.messages.react(targetKey, '🔥')
			expect(harness.lastSent()?.content).toEqual({ react: { text: '🔥', key: targetKey } })

			await client.messages.pin(targetKey, 86400)
			expect(harness.lastSent()?.content).toMatchObject({ pin: targetKey, time: 86400 })

			await client.messages.markRead([targetKey])
			expect(harness.readKeys).toEqual([targetKey])

			await client.groups.add(groupJid, [memberJid])
			await client.groups.promote(groupJid, [memberJid])
			await client.groups.demote(groupJid, [memberJid])
			await client.groups.remove(groupJid, [memberJid])
			expect(harness.groupActions.map(a => a.action)).toEqual(['add', 'promote', 'demote', 'remove'])

			await client.presence.simulateTyping(chatJid, 10)
			expect(harness.presenceUpdates).toEqual([
				{ type: 'composing', jid: chatJid },
				{ type: 'paused', jid: chatJid }
			])

			await client.statusCoordinator.sendText('Hello status')
			expect(harness.lastSent()?.jid).toBe(STORIES_JID)
			expect(harness.lastSent()?.content).toEqual({ text: 'Hello status' })
			expect(harness.lastSent()?.options).toMatchObject({ broadcast: true })
		})
	})

	describe('Zero-Dep RESP2 Redis Client, Auth & Store (@wiersect/wacore/redis)', () => {
		it('parses redis:// & rediss:// URLs and encodes/decodes RESP2 frames including CRLF payloads and nulls', () => {
			expect(parseRedisUrl('redis://alice:p%40ss@127.0.0.1:6380/3')).toEqual({
				host: '127.0.0.1',
				port: 6380,
				username: 'alice',
				password: 'p@ss',
				db: 3,
				tls: false
			})
			expect(parseRedisUrl('rediss://cache.example.com')).toMatchObject({
				host: 'cache.example.com',
				port: 6379,
				db: 0,
				tls: true
			})

			const payloadWithCrlf = 'line1\r\nline2\r\nend'
			const wire = encodeRespCommand(['SET', 'k', payloadWithCrlf])
			const parsed = tryParseRespFrame(wire, 0)
			expect(parsed?.value).toEqual(['SET', 'k', payloadWithCrlf])

			const nullFrame = tryParseRespFrame(Buffer.from('$-1\r\n', 'ascii'), 0)
			expect(nullFrame?.value).toBeNull()

			const intFrame = tryParseRespFrame(Buffer.from(':42\r\n', 'ascii'), 0)
			expect(intFrame?.value).toBe(42)

			const arrFrame = tryParseRespFrame(Buffer.from('*2\r\n$3\r\nfoo\r\n$-1\r\n', 'ascii'), 0)
			expect(arrFrame?.value).toEqual(['foo', null] as RespValue)
		})

		it('connects with AUTH & SELECT, persists auth state with BufferJSON, and backs WiersectRedisStore', async () => {
			const server = new MockRespServer('topsecret')
			const port = await server.start()
			cleanups.push(() => server.stop())

			const url = `redis://:topsecret@127.0.0.1:${port}/2`
			const client = createRespRedisClient(url)
			cleanups.push(() => client.close())

			expect(await client.ping()).toBe('PONG')
			await client.set('hello', 'world\r\nline2', 60)
			expect(await client.get('hello')).toBe('world\r\nline2')
			expect(await client.del('hello')).toBe(1)
			expect(await client.get('hello')).toBeNull()
			await expect(client.exec(['UNKNOWN_CMD'])).rejects.toThrow(/Redis error/)

			expect(server.commands.slice(0, 3)).toEqual([['AUTH', 'topsecret'], ['SELECT', '2'], ['PING']])

			// Unified session loader auto-detects redis://
			const auth1 = await useWiersectAuthState(url)
			cleanups.push(() => auth1.close())
			expect(auth1.backend).toBe('redis')

			auth1.state.creds.registered = true
			auth1.state.creds.me = { id: '628111111111@s.whatsapp.net', name: 'Redis Bot' }
			await auth1.saveCreds()

			const rawKey = Buffer.from([1, 2, 3, 4, 255])
			await auth1.state.keys.set({
				'identity-key': {
					'peer-1': rawKey,
					'peer-2': Buffer.from([9, 8, 7])
				}
			})

			const loaded = await auth1.state.keys.get('identity-key', ['peer-1', 'peer-2', 'missing'])
			expect(Buffer.from(loaded['peer-1']!)).toEqual(rawKey)
			expect(loaded['missing']).toBeUndefined()

			const listedIds: string[] = []
			for await (const id of auth1.state.keys.listIds!('identity-key')) {
				listedIds.push(id)
			}

			expect(listedIds.sort()).toEqual(['peer-1', 'peer-2'])

			// Delete key via null
			await auth1.state.keys.set({ 'identity-key': { 'peer-2': null } })
			const afterDel = await auth1.state.keys.get('identity-key', ['peer-2'])
			expect(afterDel['peer-2']).toBeUndefined()

			// Re-open with a fresh Redis auth handle on the same URL/prefix
			const auth2 = await useRedisAuthState({ url })
			cleanups.push(() => auth2.close())
			expect(auth2.state.creds.registered).toBe(true)
			expect(auth2.state.creds.me?.name).toBe('Redis Bot')
			const reloaded = await auth2.state.keys.get('identity-key', ['peer-1'])
			expect(Buffer.from(reloaded['peer-1']!)).toEqual(rawKey)

			// WiersectRedisStore round-trip including cold reload across separate instances
			const storeA = createWiersectRedisStore({ url, prefix: 'wacore:test-store', ttlSec: 120 })
			const storeB = createWiersectRedisStore({ url, prefix: 'wacore:test-store', ttlSec: 120 })
			cleanups.push(() => {
				storeA.close()
				storeB.close()
			})

			const sampleMsg: WAMessage = {
				key: { remoteJid: '6281234567890@s.whatsapp.net', id: 'REDIS-MSG-1', fromMe: false },
				message: { conversation: 'Persisted in Redis' }
			}
			await storeA.upsertMessage(sampleMsg)
			const fromCold = await storeB.getMessage(sampleMsg.key)
			expect(fromCold?.conversation).toBe('Persisted in Redis')

			const meta: GroupMetadata = {
				id: '120363000000999@g.us',
				owner: undefined,
				subject: 'Redis Group',
				participants: []
			}
			await storeA.upsertGroupMetadata(meta)
			const loadedMeta = await storeB.cachedGroupMetadata(meta.id)
			expect(loadedMeta?.subject).toBe('Redis Group')
		})
	})

	describe('Write-Behind & Composite Multi-Backend Persistence (@wiersect/wacore/persistence)', () => {
		it('coalesces bursty Signal key writes in createWriteBehindAuthState with immediate read-through', async () => {
			const backing = useMemoryAuthState()
			let backingSetCalls = 0
			const origSet = backing.state.keys.set
			backing.state.keys.set = async data => {
				backingSetCalls++
				await origSet(data)
			}

			const wb = createWriteBehindAuthState(backing, {
				flushIntervalMs: 120,
				maxPendingWrites: 50
			})
			cleanups.push(() => wb.close())

			for (let i = 0; i < 10; i++) {
				await wb.state.keys.set({
					'lid-mapping': { [`key-${i}`]: `val-${i}` }
				})
			}

			// Overwrite key-0 and delete key-1 while buffered
			await wb.state.keys.set({
				'lid-mapping': { 'key-0': 'val-0-updated', 'key-1': null }
			})

			// Immediate read-through reflects latest buffered state before flush
			const immediate = await wb.state.keys.get('lid-mapping', ['key-0', 'key-1', 'key-9'])
			expect(immediate['key-0']).toBe('val-0-updated')
			expect(immediate['key-1']).toBeUndefined()
			expect(immediate['key-9']).toBe('val-9')
			expect(backingSetCalls).toBe(0)
			expect(wb.pendingCount()).toBeGreaterThan(0)

			await wb.flush()
			expect(backingSetCalls).toBe(1)
			expect(wb.flushCount()).toBe(1)
			expect(wb.pendingCount()).toBe(0)

			const persisted = await backing.state.keys.get('lid-mapping', ['key-0', 'key-1', 'key-9'])
			expect(persisted['key-0']).toBe('val-0-updated')
			expect(persisted['key-1']).toBeUndefined()
			expect(persisted['key-9']).toBe('val-9')
		})

		it('routes Signal key categories across separate backends in createCompositeAuthState', async () => {
			const secureBackend = useMemoryAuthState()
			const cacheBackend = useMemoryAuthState()

			const composite = createCompositeAuthState({
				credsBackend: secureBackend,
				defaultKeysBackend: cacheBackend,
				routes: {
					session: secureBackend,
					'identity-key': secureBackend
				}
			})
			cleanups.push(() => composite.close())

			const sessionBytes = new Uint8Array([10, 20, 30])
			const idBytes = new Uint8Array([40, 50, 60])
			const preKey = { public: new Uint8Array([1, 2]), private: new Uint8Array([3, 4]) }

			await composite.state.keys.set({
				session: { s1: sessionBytes },
				'identity-key': { i1: idBytes },
				'pre-key': { p1: preKey },
				'lid-mapping': { l1: '628111@s.whatsapp.net' }
			})

			// Sensitive keys exist ONLY in secureBackend
			expect((await secureBackend.state.keys.get('session', ['s1']))['s1']).toEqual(sessionBytes)
			expect((await cacheBackend.state.keys.get('session', ['s1']))['s1']).toBeUndefined()
			expect((await secureBackend.state.keys.get('identity-key', ['i1']))['i1']).toEqual(idBytes)

			// High-churn keys exist ONLY in cacheBackend
			expect((await cacheBackend.state.keys.get('pre-key', ['p1']))['p1']).toEqual(preKey)
			expect((await secureBackend.state.keys.get('pre-key', ['p1']))['p1']).toBeUndefined()
			expect((await cacheBackend.state.keys.get('lid-mapping', ['l1']))['l1']).toBe('628111@s.whatsapp.net')

			// Composite reads transparently from the routed backend
			expect((await composite.state.keys.get('session', ['s1']))['s1']).toEqual(sessionBytes)
			expect((await composite.state.keys.get('pre-key', ['p1']))['p1']).toEqual(preKey)
		})
	})

	describe('In-Process Offline Test Harness (@wiersect/wacore/testing)', () => {
		it('tests router commands, interactive button clicks, anti-call, group moderation, and poll votes offline', async () => {
			const harness = createWiersectTestHarness({
				plugins: [
					antiCallPlugin({ replyMessage: 'No calls allowed' }),
					moderationPlugin({ antiGroupLink: true, action: 'kick' })
				]
			})
			cleanups.push(() => harness.close())

			const { client } = harness
			const userJid = '628111222333@s.whatsapp.net'
			const groupJid = '120363000011223344@g.us'
			const spammerJid = '628444555666@s.whatsapp.net'

			client.router.command('ping', async ctx => {
				await ctx.reply('Pong!')
			})
			client.router.action('btn_ok', async ctx => {
				await ctx.reply(`Clicked:${ctx.button?.id}:${ctx.button?.type}`)
			})

			// 1. Router command via injectText + waitForOutbox
			const outboxPromise = harness.waitForOutbox(
				entry => 'text' in entry.content && entry.content.text === 'Pong!',
				1_000
			)
			await harness.injectText(userJid, '!ping')
			const pong = await outboxPromise
			expect(pong.jid).toBe(userJid)

			// 2. Interactive button clicks across all 4 wire formats
			for (const kind of ['native_flow', 'buttons', 'list', 'template'] as const) {
				harness.clearOutbox()
				await harness.injectButtonClick(userJid, 'btn_ok', 'OK', kind)
				const sent = harness.lastSent()
				expect(sent?.content).toEqual({
					text: `Clicked:btn_ok:${kind === 'native_flow' ? 'native_flow' : kind}`
				})
			}

			// 3. Anti-call plugin rejects call and sends notice
			harness.clearOutbox()
			await harness.injectCall(userJid, { id: 'CALL-99' })
			expect(harness.rejectedCalls).toEqual([{ callId: 'CALL-99', callFrom: userJid }])
			expect(harness.lastSent()?.content).toEqual({ text: 'No calls allowed' })

			// 4. Moderation plugin kicks spammer posting WhatsApp group invite link
			await harness.injectText(groupJid, 'Join https://chat.whatsapp.com/ABCDEF123456 now!', {
				participant: spammerJid
			})
			expect(harness.groupActions).toContainEqual({
				jid: groupJid,
				participants: [spammerJid],
				action: 'remove'
			})

			// 5. Poll vote collector resolves via injectPollVote
			const pollKey: WAMessageKey = { remoteJid: groupJid, id: 'POLL-1', fromMe: true }
			const votePromise = client.awaitPollVote(pollKey, { voterJid: userJid, timeoutMs: 1_000 })
			await harness.injectPollVote(pollKey, userJid, ['Option A'])
			const vote = await votePromise
			expect(vote.voterJid).toBe(userJid)
			expect(vote.selectedOptions).toHaveLength(1)
		})
	})
})
