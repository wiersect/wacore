import { Boom } from '@hapi/boom'
import { createConnection, type Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import type { proto } from 'protococktail'
import type { WiersectStoreContract } from '../Store/sqlite-store'
import type {
	AuthenticationCreds,
	AuthenticationState,
	BaileysEventEmitter,
	BaileysEventMap,
	GroupMetadata,
	SignalDataSet,
	SignalDataTypeMap,
	WAMessage,
	WAMessageKey
} from '../Types'
import { initAuthCreds } from '../Utils/auth-utils'
import { BufferJSON } from '../Utils/generics'
import { jidNormalizedUser } from '../WABinary'

export type RespValue = string | number | null | RespValue[]

export type RedisCommandExecutor = {
	exec: (args: (string | Buffer | number)[]) => Promise<RespValue>
	close: () => Promise<void> | void
}

export type RespRedisConnectionOptions = {
	host?: string
	port?: number
	username?: string
	password?: string
	db?: number
	tls?: boolean
	rejectUnauthorized?: boolean
	connectTimeoutMs?: number
}

const CRLF = Buffer.from('\r\n', 'ascii')

/**
 * Parses a `redis://` or `rediss://` connection URL into `RespRedisConnectionOptions`.
 */
export const parseRedisUrl = (urlString: string): RespRedisConnectionOptions => {
	const parsed = new URL(urlString)
	if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
		throw new Boom(`Unsupported Redis protocol: ${parsed.protocol}`, { statusCode: 400 })
	}

	const dbSegment = parsed.pathname.replace(/^\//, '').trim()
	const db = dbSegment ? Number(dbSegment) : 0
	if (!Number.isInteger(db) || db < 0) {
		throw new Boom(`Invalid Redis database index in URL: "${dbSegment}"`, { statusCode: 400 })
	}

	return {
		host: parsed.hostname || '127.0.0.1',
		port: parsed.port ? Number(parsed.port) : 6379,
		username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
		password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
		db,
		tls: parsed.protocol === 'rediss:'
	}
}

/**
 * Encodes a Redis command array into a RESP2 wire buffer.
 */
export const encodeRespCommand = (args: (string | Buffer | number)[]): Buffer => {
	const chunks: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'ascii')]
	for (const arg of args) {
		const buf = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), 'utf8')
		chunks.push(Buffer.from(`$${buf.length}\r\n`, 'ascii'), buf, CRLF)
	}

	return Buffer.concat(chunks)
}

type ParseResult = {
	value: RespValue
	isError?: boolean
	nextOffset: number
}

const findCrlf = (buf: Buffer, start: number): number => {
	for (let i = start; i + 1 < buf.length; i++) {
		if (buf[i] === 0x0d && buf[i + 1] === 0x0a) {
			return i
		}
	}

	return -1
}

/**
 * Incrementally parses one complete RESP2 frame from `buf` starting at `offset`.
 * Returns `undefined` when more TCP bytes are required.
 */
export const tryParseRespFrame = (buf: Buffer, offset = 0): ParseResult | undefined => {
	if (offset >= buf.length) {
		return undefined
	}

	const prefix = buf[offset]
	const lineEnd = findCrlf(buf, offset + 1)
	if (lineEnd === -1) {
		return undefined
	}

	const line = buf.subarray(offset + 1, lineEnd).toString('utf8')

	// + Simple String
	if (prefix === 0x2b) {
		return { value: line, nextOffset: lineEnd + 2 }
	}

	// - Error
	if (prefix === 0x2d) {
		return { value: line, isError: true, nextOffset: lineEnd + 2 }
	}

	// : Integer
	if (prefix === 0x3a) {
		return { value: Number(line), nextOffset: lineEnd + 2 }
	}

	// $ Bulk String
	if (prefix === 0x24) {
		const byteLen = Number(line)
		if (byteLen === -1) {
			return { value: null, nextOffset: lineEnd + 2 }
		}

		const dataStart = lineEnd + 2
		const dataEnd = dataStart + byteLen
		if (dataEnd + 2 > buf.length) {
			return undefined
		}

		return {
			value: buf.subarray(dataStart, dataEnd).toString('utf8'),
			nextOffset: dataEnd + 2
		}
	}

	// * Array
	if (prefix === 0x2a) {
		const count = Number(line)
		if (count === -1) {
			return { value: null, nextOffset: lineEnd + 2 }
		}

		const items: RespValue[] = []
		let cursor = lineEnd + 2
		for (let i = 0; i < count; i++) {
			const elem = tryParseRespFrame(buf, cursor)
			if (!elem) {
				return undefined
			}

			if (elem.isError) {
				return { value: elem.value, isError: true, nextOffset: elem.nextOffset }
			}

			items.push(elem.value)
			cursor = elem.nextOffset
		}

		return { value: items, nextOffset: cursor }
	}

	throw new Boom(`Invalid RESP2 frame prefix byte: 0x${prefix?.toString(16)}`, { statusCode: 500 })
}

type PendingCommand = {
	resolve: (val: RespValue) => void
	reject: (err: unknown) => void
}

/**
 * Pure zero-dependency RESP2 TCP/TLS Redis client built on Node's `node:net` and `node:tls`.
 * Supports `redis://` & `rediss://`, `AUTH`, `SELECT`, pipelining, and automatic handshake.
 */
export class WiersectRespClient implements RedisCommandExecutor {
	private readonly opts: Required<
		Pick<RespRedisConnectionOptions, 'host' | 'port' | 'db' | 'tls' | 'connectTimeoutMs'>
	> &
		Pick<RespRedisConnectionOptions, 'username' | 'password' | 'rejectUnauthorized'>

	private socket?: Socket | TLSSocket
	private connectPromise?: Promise<void>
	private readBuffer: Buffer = Buffer.alloc(0)
	private readonly inFlight: PendingCommand[] = []
	private closed = false

	constructor(urlOrOptions: string | RespRedisConnectionOptions = 'redis://127.0.0.1:6379') {
		const resolved = typeof urlOrOptions === 'string' ? parseRedisUrl(urlOrOptions) : urlOrOptions
		this.opts = {
			host: resolved.host ?? '127.0.0.1',
			port: resolved.port ?? 6379,
			db: resolved.db ?? 0,
			tls: resolved.tls ?? false,
			connectTimeoutMs: resolved.connectTimeoutMs ?? 10_000,
			username: resolved.username,
			password: resolved.password,
			rejectUnauthorized: resolved.rejectUnauthorized
		}
	}

	private failAllPending(error: unknown): void {
		const pending = this.inFlight.splice(0, this.inFlight.length)
		for (const item of pending) {
			item.reject(error)
		}
	}

	private onData(chunk: Buffer): void {
		this.readBuffer = this.readBuffer.length === 0 ? chunk : Buffer.concat([this.readBuffer, chunk])

		while (this.readBuffer.length > 0 && this.inFlight.length > 0) {
			let parsed: ParseResult | undefined
			try {
				parsed = tryParseRespFrame(this.readBuffer, 0)
			} catch (error) {
				this.readBuffer = Buffer.alloc(0)
				this.failAllPending(error)
				this.socket?.destroy()
				return
			}

			if (!parsed) {
				break
			}

			this.readBuffer =
				parsed.nextOffset >= this.readBuffer.length
					? Buffer.alloc(0)
					: Buffer.from(this.readBuffer.subarray(parsed.nextOffset))

			const next = this.inFlight.shift()!
			if (parsed.isError) {
				next.reject(new Boom(`Redis error: ${String(parsed.value)}`, { statusCode: 500 }))
			} else {
				next.resolve(parsed.value)
			}
		}
	}

	private sendRaw(socket: Socket | TLSSocket, args: (string | Buffer | number)[]): Promise<RespValue> {
		return new Promise<RespValue>((resolve, reject) => {
			this.inFlight.push({ resolve, reject })
			socket.write(encodeRespCommand(args), err => {
				if (err) {
					const idx = this.inFlight.findIndex(p => p.resolve === resolve)
					if (idx >= 0) {
						this.inFlight.splice(idx, 1)
					}

					reject(err)
				}
			})
		})
	}

	private ensureConnected(): Promise<void> {
		if (this.closed) {
			return Promise.reject(new Boom('Redis client is closed', { statusCode: 499 }))
		}

		if (this.socket && !this.socket.destroyed) {
			return Promise.resolve()
		}

		if (this.connectPromise) {
			return this.connectPromise
		}

		this.connectPromise = new Promise<void>((resolve, reject) => {
			const socket: Socket | TLSSocket = this.opts.tls
				? tlsConnect({
						host: this.opts.host,
						port: this.opts.port,
						rejectUnauthorized: this.opts.rejectUnauthorized ?? true
					})
				: createConnection({
						host: this.opts.host,
						port: this.opts.port
					})

			socket.setNoDelay(true)

			const timeout = setTimeout(() => {
				socket.destroy(new Boom('Redis connection timed out', { statusCode: 408 }))
			}, this.opts.connectTimeoutMs)
			timeout.unref?.()

			const cleanupInit = () => {
				clearTimeout(timeout)
			}

			socket.on('data', chunk => this.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
			socket.on('close', () => {
				this.socket = undefined
				this.connectPromise = undefined
				this.readBuffer = Buffer.alloc(0)
				this.failAllPending(new Boom('Redis connection closed', { statusCode: 503 }))
			})

			const onInitError = (err: Error) => {
				cleanupInit()
				this.connectPromise = undefined
				reject(err)
			}

			socket.once('error', onInitError)

			const onConnected = () => {
				cleanupInit()
				socket.off('error', onInitError)
				socket.on('error', err => {
					this.failAllPending(err)
				})
				this.socket = socket

				void (async () => {
					if (this.opts.password) {
						if (this.opts.username) {
							await this.sendRaw(socket, ['AUTH', this.opts.username, this.opts.password])
						} else {
							await this.sendRaw(socket, ['AUTH', this.opts.password])
						}
					}

					if (this.opts.db > 0) {
						await this.sendRaw(socket, ['SELECT', this.opts.db])
					}
				})()
					.then(() => {
						this.connectPromise = undefined
						resolve()
					})
					.catch(err => {
						this.connectPromise = undefined
						socket.destroy()
						reject(err)
					})
			}

			if (this.opts.tls) {
				socket.once('secureConnect', onConnected)
			} else {
				socket.once('connect', onConnected)
			}
		})

		return this.connectPromise
	}

	async exec(args: (string | Buffer | number)[]): Promise<RespValue> {
		await this.ensureConnected()
		const socket = this.socket
		if (!socket || socket.destroyed) {
			throw new Boom('Redis socket disconnected', { statusCode: 503 })
		}

		return this.sendRaw(socket, args)
	}

	async ping(): Promise<string> {
		return String(await this.exec(['PING']))
	}

	async get(key: string): Promise<string | null> {
		const res = await this.exec(['GET', key])
		return res === null ? null : String(res)
	}

	async set(key: string, value: string, ttlSec?: number): Promise<void> {
		if (ttlSec && ttlSec > 0) {
			await this.exec(['SET', key, value, 'EX', Math.floor(ttlSec)])
		} else {
			await this.exec(['SET', key, value])
		}
	}

	async del(...keys: string[]): Promise<number> {
		if (keys.length === 0) {
			return 0
		}

		return Number(await this.exec(['DEL', ...keys]))
	}

	async close(): Promise<void> {
		this.closed = true
		const socket = this.socket
		this.socket = undefined
		this.connectPromise = undefined
		if (!socket || socket.destroyed) {
			return
		}

		await new Promise<void>(resolve => {
			socket.once('close', () => resolve())
			socket.end()
			setTimeout(() => {
				if (!socket.destroyed) {
					socket.destroy()
				}

				resolve()
			}, 250).unref?.()
		})
	}
}

export const createRespRedisClient = (urlOrOptions?: string | RespRedisConnectionOptions): WiersectRespClient =>
	new WiersectRespClient(urlOrOptions)

export type RedisAuthStateOptions = {
	/** `redis://` or `rediss://` connection URL (uses built-in zero-dep RESP2 client) */
	url?: string
	/** Or inject an existing `RedisCommandExecutor` */
	client?: RedisCommandExecutor
	/** Key namespace prefix (default: `'wacore:session:default'`) */
	prefix?: string
	/** Optional TTL in seconds applied to Redis keys on writes */
	ttlSec?: number
}

const ALL_KEY_CATEGORIES: (keyof SignalDataTypeMap)[] = [
	'pre-key',
	'session',
	'sender-key',
	'sender-key-memory',
	'app-state-sync-key',
	'app-state-sync-version',
	'lid-mapping',
	'device-list',
	'tctoken',
	'identity-key'
]

/**
 * Multi-tenant Redis-backed `AuthenticationState` using zero external dependencies
 * (built-in RESP2 TCP/TLS client) or an injected `RedisCommandExecutor`.
 */
export const useRedisAuthState = async (
	options: RedisAuthStateOptions
): Promise<{
	state: AuthenticationState
	saveCreds: () => Promise<void>
	close: () => Promise<void>
}> => {
	const ownsClient = !options.client
	const client: RedisCommandExecutor = options.client ?? createRespRedisClient(options.url ?? 'redis://127.0.0.1:6379')
	const prefix = (options.prefix ?? 'wacore:session:default').replace(/:+$/, '')
	const ttlSec = options.ttlSec && options.ttlSec > 0 ? Math.floor(options.ttlSec) : undefined

	const credsKey = `${prefix}:creds`
	const hashKey = (type: string) => `${prefix}:keys:${type}`

	const rawCreds = await client.exec(['GET', credsKey])
	const creds: AuthenticationCreds =
		typeof rawCreds === 'string' && rawCreds.length > 0
			? (JSON.parse(rawCreds, BufferJSON.reviver) as AuthenticationCreds)
			: initAuthCreds()

	const saveCreds = async (): Promise<void> => {
		const encoded = JSON.stringify(creds, BufferJSON.replacer)
		if (ttlSec) {
			await client.exec(['SET', credsKey, encoded, 'EX', ttlSec])
		} else {
			await client.exec(['SET', credsKey, encoded])
		}
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const data: { [id: string]: SignalDataTypeMap[T] } = {}
			if (ids.length === 0) {
				return data
			}

			const rawValues = await client.exec(['HMGET', hashKey(type), ...ids])
			if (Array.isArray(rawValues)) {
				for (let i = 0; i < ids.length; i++) {
					const val = rawValues[i]
					if (typeof val === 'string') {
						data[ids[i]!] = JSON.parse(val, BufferJSON.reviver) as SignalDataTypeMap[T]
					}
				}
			}

			return data
		},
		set: async (data: SignalDataSet) => {
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				const keyName = hashKey(category)
				const toSet: string[] = []
				const toDel: string[] = []

				for (const [id, value] of Object.entries(entries)) {
					if (value === null || value === undefined) {
						toDel.push(id)
					} else {
						toSet.push(id, JSON.stringify(value, BufferJSON.replacer))
					}
				}

				if (toSet.length > 0) {
					await client.exec(['HSET', keyName, ...toSet])
					if (ttlSec) {
						await client.exec(['EXPIRE', keyName, ttlSec])
					}
				}

				if (toDel.length > 0) {
					await client.exec(['HDEL', keyName, ...toDel])
				}
			}
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const flat = await client.exec(['HGETALL', hashKey(type)])
			if (!Array.isArray(flat)) {
				return
			}

			for (let i = 0; i + 1 < flat.length; i += 2) {
				const id = String(flat[i])
				const raw = flat[i + 1]
				if (typeof raw === 'string') {
					yield [id, JSON.parse(raw, BufferJSON.reviver) as SignalDataTypeMap[T]] as const
				}
			}
		},
		async *listIds(type) {
			const ids = await client.exec(['HKEYS', hashKey(type)])
			if (!Array.isArray(ids)) {
				return
			}

			for (const id of ids) {
				if (typeof id === 'string') {
					yield id
				}
			}
		},
		clear: async () => {
			const allKeys = ALL_KEY_CATEGORIES.map(c => hashKey(c))
			await client.exec(['DEL', ...allKeys])
		}
	}

	return {
		state: { creds, keys },
		saveCreds,
		close: async () => {
			if (ownsClient) {
				await client.close()
			}
		}
	}
}

export type RedisStoreOptions = {
	url?: string
	client?: RedisCommandExecutor
	prefix?: string
	/** TTL in seconds for stored messages & group metadata in Redis (default: 7 days) */
	ttlSec?: number
	/** Bounded warm in-memory L1 cache size (default: 500 messages) */
	l1CacheSize?: number
}

/**
 * Redis-backed store with bounded L1 cache and native Redis TTL eviction.
 * Implements `WiersectStoreContract` (`bind`, `getMessage`, `cachedGroupMetadata`).
 */
export class WiersectRedisStore implements WiersectStoreContract {
	private readonly client: RedisCommandExecutor
	private readonly ownsClient: boolean
	private readonly prefix: string
	private readonly ttlSec: number
	private readonly l1CacheSize: number
	private readonly l1Messages = new Map<string, WAMessage>()
	private readonly l1Groups = new Map<string, GroupMetadata>()

	constructor(options: RedisStoreOptions = {}) {
		this.ownsClient = !options.client
		this.client = options.client ?? createRespRedisClient(options.url ?? 'redis://127.0.0.1:6379')
		this.prefix = (options.prefix ?? 'wacore:store:default').replace(/:+$/, '')
		this.ttlSec = Math.max(60, Math.floor(options.ttlSec ?? 7 * 24 * 60 * 60))
		this.l1CacheSize = Math.max(20, options.l1CacheSize ?? 500)
	}

	private msgKey(jid: string, id: string): string {
		return `${this.prefix}:msg:${jidNormalizedUser(jid) || jid}:${id}`
	}

	private groupKey(jid: string): string {
		return `${this.prefix}:group:${jidNormalizedUser(jid) || jid}`
	}

	private putL1Message(compositeKey: string, msg: WAMessage): void {
		if (this.l1Messages.has(compositeKey)) {
			this.l1Messages.delete(compositeKey)
		}

		this.l1Messages.set(compositeKey, msg)
		while (this.l1Messages.size > this.l1CacheSize) {
			const oldest = this.l1Messages.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.l1Messages.delete(oldest)
		}
	}

	async upsertMessage(msg: WAMessage): Promise<void> {
		const jid = msg.key?.remoteJid
		const id = msg.key?.id
		if (!jid || !id) {
			return
		}

		const key = this.msgKey(jid, id)
		this.putL1Message(key, msg)
		await this.client.exec(['SET', key, JSON.stringify(msg, BufferJSON.replacer), 'EX', this.ttlSec])
	}

	async upsertGroupMetadata(meta: GroupMetadata): Promise<void> {
		if (!meta.id) {
			return
		}

		const key = this.groupKey(meta.id)
		this.l1Groups.set(key, meta)
		await this.client.exec(['SET', key, JSON.stringify(meta, BufferJSON.replacer), 'EX', this.ttlSec])
	}

	loadMessage(jid: string, id: string): WAMessage | undefined {
		return this.l1Messages.get(this.msgKey(jid, id))
	}

	async loadMessageAsync(jid: string, id: string): Promise<WAMessage | undefined> {
		const key = this.msgKey(jid, id)
		const cached = this.l1Messages.get(key)
		if (cached) {
			return cached
		}

		const raw = await this.client.exec(['GET', key])
		if (typeof raw !== 'string') {
			return undefined
		}

		const parsed = JSON.parse(raw, BufferJSON.reviver) as WAMessage
		this.putL1Message(key, parsed)
		return parsed
	}

	getMessage = async (key: WAMessageKey): Promise<proto.IMessage | undefined> => {
		if (!key.remoteJid || !key.id) {
			return undefined
		}

		const stored = await this.loadMessageAsync(key.remoteJid, key.id)
		return stored?.message ?? undefined
	}

	cachedGroupMetadata = async (jid: string): Promise<GroupMetadata | undefined> => {
		const key = this.groupKey(jid)
		const cached = this.l1Groups.get(key)
		if (cached) {
			return cached
		}

		const raw = await this.client.exec(['GET', key])
		if (typeof raw !== 'string') {
			return undefined
		}

		const parsed = JSON.parse(raw, BufferJSON.reviver) as GroupMetadata
		this.l1Groups.set(key, parsed)
		return parsed
	}

	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onUpsert = ({ messages }: BaileysEventMap['messages.upsert']) => {
			for (const msg of messages) {
				void this.upsertMessage(msg).catch(() => {})
			}
		}

		const onHistory = ({ messages }: BaileysEventMap['messaging-history.set']) => {
			for (const msg of messages) {
				void this.upsertMessage(msg).catch(() => {})
			}
		}

		const onGroupsUpsert = (groups: BaileysEventMap['groups.upsert']) => {
			for (const group of groups) {
				void this.upsertGroupMetadata(group).catch(() => {})
			}
		}

		ev.on('messages.upsert', onUpsert)
		ev.on('messaging-history.set', onHistory)
		ev.on('groups.upsert', onGroupsUpsert)

		return () => {
			ev.off('messages.upsert', onUpsert)
			ev.off('messaging-history.set', onHistory)
			ev.off('groups.upsert', onGroupsUpsert)
		}
	}

	close(): void {
		this.l1Messages.clear()
		this.l1Groups.clear()
		if (this.ownsClient) {
			void Promise.resolve(this.client.close()).catch(() => {})
		}
	}
}

export const createWiersectRedisStore = (options?: RedisStoreOptions): WiersectRedisStore =>
	new WiersectRedisStore(options)
