import { Boom } from '@hapi/boom'
import { createConnection, type Socket } from 'node:net'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import { proto } from 'protococktail'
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
		host: parsed.hostname.replace(/^\[|\]$/g, '') || '127.0.0.1',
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
		if (!/^-?\d+$/.test(line)) {
			throw new Boom(`Invalid RESP2 integer frame: "${line}"`, { statusCode: 500 })
		}

		const num = Number(line)
		if (!Number.isSafeInteger(num)) {
			throw new Boom(`RESP2 integer out of safe range: "${line}"`, { statusCode: 500 })
		}

		return { value: num, nextOffset: lineEnd + 2 }
	}

	// $ Bulk String
	if (prefix === 0x24) {
		if (!/^-?\d+$/.test(line)) {
			throw new Boom(`Invalid RESP2 bulk string length: "${line}"`, { statusCode: 500 })
		}

		const byteLen = Number(line)
		if (!Number.isSafeInteger(byteLen) || byteLen < -1) {
			throw new Boom(`Invalid RESP2 bulk string length: ${line}`, { statusCode: 500 })
		}

		if (byteLen === -1) {
			return { value: null, nextOffset: lineEnd + 2 }
		}

		const dataStart = lineEnd + 2
		const dataEnd = dataStart + byteLen
		if (dataEnd + 2 > buf.length) {
			return undefined
		}

		if (buf[dataEnd] !== 0x0d || buf[dataEnd + 1] !== 0x0a) {
			throw new Boom('Malformed RESP2 bulk string: missing trailing CRLF', { statusCode: 500 })
		}

		return {
			value: buf.subarray(dataStart, dataEnd).toString('utf8'),
			nextOffset: dataEnd + 2
		}
	}

	// * Array
	if (prefix === 0x2a) {
		if (!/^-?\d+$/.test(line)) {
			throw new Boom(`Invalid RESP2 array length: "${line}"`, { statusCode: 500 })
		}

		const count = Number(line)
		if (!Number.isSafeInteger(count) || count < -1) {
			throw new Boom(`Invalid RESP2 array length: ${line}`, { statusCode: 500 })
		}

		if (count === -1) {
			return { value: null, nextOffset: lineEnd + 2 }
		}

		const items: RespValue[] = []
		let firstError: RespValue | undefined
		let hasError = false
		let cursor = lineEnd + 2
		for (let i = 0; i < count; i++) {
			const elem = tryParseRespFrame(buf, cursor)
			if (!elem) {
				return undefined
			}

			cursor = elem.nextOffset
			if (elem.isError) {
				if (!hasError) {
					hasError = true
					firstError = elem.value
				}
			} else {
				items.push(elem.value)
			}
		}

		if (hasError) {
			return { value: firstError ?? 'ERR', isError: true, nextOffset: cursor }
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
	private connectingSocket?: Socket | TLSSocket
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
				;(this.socket ?? this.connectingSocket)?.destroy()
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

		if (this.connectPromise) {
			return this.connectPromise
		}

		if (this.socket && !this.socket.destroyed) {
			return Promise.resolve()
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

			this.connectingSocket = socket
			socket.setNoDelay(true)

			let settled = false
			const finishResolve = () => {
				if (settled) return
				settled = true
				clearTimeout(timeout)
				if (this.connectingSocket === socket) {
					this.connectingSocket = undefined
				}

				this.connectPromise = undefined
				resolve()
			}

			const finishReject = (err: unknown) => {
				if (settled) return
				settled = true
				clearTimeout(timeout)
				if (this.connectingSocket === socket) {
					this.connectingSocket = undefined
				}

				this.connectPromise = undefined
				reject(err)
			}

			const timeout = setTimeout(() => {
				const err = new Boom('Redis connection timed out', { statusCode: 408 })
				socket.destroy(err)
				finishReject(err)
			}, this.opts.connectTimeoutMs)
			timeout.unref?.()

			socket.on('data', chunk => this.onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
			socket.on('close', () => {
				if (this.socket === socket) {
					this.socket = undefined
				}

				if (this.connectingSocket === socket) {
					this.connectingSocket = undefined
				}

				this.readBuffer = Buffer.alloc(0)
				const closeErr = new Boom('Redis connection closed', { statusCode: 503 })
				this.failAllPending(closeErr)
				finishReject(closeErr)
			})

			socket.on('error', err => {
				this.readBuffer = Buffer.alloc(0)
				this.failAllPending(err)
				if (!socket.destroyed) {
					socket.destroy()
				}

				finishReject(err)
			})

			const onConnected = () => {
				if (this.closed) {
					const closedErr = new Boom('Redis client is closed', { statusCode: 499 })
					socket.destroy()
					finishReject(closedErr)
					return
				}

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
						if (this.closed || socket.destroyed) {
							const closedErr = new Boom('Redis client is closed', { statusCode: 499 })
							if (!socket.destroyed) {
								socket.destroy()
							}

							finishReject(closedErr)
							return
						}

						this.socket = socket
						finishResolve()
					})
					.catch(err => {
						if (!socket.destroyed) {
							socket.destroy()
						}

						finishReject(err)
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
		const connecting = this.connectingSocket
		this.connectingSocket = undefined
		const socket = this.socket
		this.socket = undefined
		this.connectPromise = undefined

		if (connecting && connecting !== socket && !connecting.destroyed) {
			connecting.destroy()
		}

		if (!socket || socket.destroyed) {
			this.readBuffer = Buffer.alloc(0)
			this.failAllPending(new Boom('Redis client closed', { statusCode: 499 }))
			return
		}

		await new Promise<void>(resolve => {
			const timer = setTimeout(() => {
				if (!socket.destroyed) {
					socket.destroy()
				}

				resolve()
			}, 250)
			timer.unref?.()

			socket.once('close', () => {
				clearTimeout(timer)
				resolve()
			})
			socket.end()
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

const parseSignalValue = <T extends keyof SignalDataTypeMap>(type: T, raw: string): SignalDataTypeMap[T] => {
	let value: unknown = JSON.parse(raw, BufferJSON.reviver)
	if (type === 'app-state-sync-key' && value !== null && value !== undefined) {
		value = proto.Message.AppStateSyncKeyData.fromObject(value)
	}

	return value as SignalDataTypeMap[T]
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
						data[ids[i]!] = parseSignalValue(type, val)
					}
				}
			}

			return data
		},
		set: async (data: SignalDataSet) => {
			let touched = false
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
					touched = true
					await client.exec(['HSET', keyName, ...toSet])
					if (ttlSec) {
						await client.exec(['EXPIRE', keyName, ttlSec])
					}
				}

				if (toDel.length > 0) {
					touched = true
					await client.exec(['HDEL', keyName, ...toDel])
				}
			}

			if (ttlSec && touched) {
				await client.exec(['EXPIRE', credsKey, ttlSec])
			}
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const key = hashKey(type)
			const yielded = new Set<string>()
			let cursor = '0'
			let useFallback = false

			do {
				let res: RespValue
				try {
					res = await client.exec(['HSCAN', key, cursor, 'COUNT', 200])
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error)
					if (cursor === '0' && /unknown command/i.test(msg)) {
						useFallback = true
						break
					}

					throw error
				}

				if (!Array.isArray(res) || res.length < 2 || !Array.isArray(res[1])) {
					break
				}

				cursor = String(res[0] ?? '0')
				const entries = res[1]
				for (let i = 0; i + 1 < entries.length; i += 2) {
					const id = String(entries[i])
					const raw = entries[i + 1]
					if (!yielded.has(id) && typeof raw === 'string') {
						yielded.add(id)
						yield [id, parseSignalValue(type, raw)] as const
					}
				}
			} while (cursor !== '0')

			if (useFallback) {
				const flat = await client.exec(['HGETALL', key])
				if (!Array.isArray(flat)) {
					return
				}

				for (let i = 0; i + 1 < flat.length; i += 2) {
					const id = String(flat[i])
					const raw = flat[i + 1]
					if (typeof raw === 'string') {
						yield [id, parseSignalValue(type, raw)] as const
					}
				}
			}
		},
		async *listIds(type) {
			const key = hashKey(type)
			const yielded = new Set<string>()
			let cursor = '0'
			let useFallback = false

			do {
				let res: RespValue
				try {
					res = await client.exec(['HSCAN', key, cursor, 'COUNT', 200])
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error)
					if (cursor === '0' && /unknown command/i.test(msg)) {
						useFallback = true
						break
					}

					throw error
				}

				if (!Array.isArray(res) || res.length < 2 || !Array.isArray(res[1])) {
					break
				}

				cursor = String(res[0] ?? '0')
				const entries = res[1]
				for (let i = 0; i + 1 < entries.length; i += 2) {
					const id = entries[i]
					if (typeof id === 'string' && !yielded.has(id)) {
						yielded.add(id)
						yield id
					}
				}
			} while (cursor !== '0')

			if (useFallback) {
				const ids = await client.exec(['HKEYS', key])
				if (!Array.isArray(ids)) {
					return
				}

				for (const id of ids) {
					if (typeof id === 'string') {
						yield id
					}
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

	private putL1Group(key: string, meta: GroupMetadata): void {
		if (this.l1Groups.has(key)) {
			this.l1Groups.delete(key)
		}

		this.l1Groups.set(key, meta)
		while (this.l1Groups.size > this.l1CacheSize) {
			const oldest = this.l1Groups.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.l1Groups.delete(oldest)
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
		this.putL1Group(key, meta)
		await this.client.exec(['SET', key, JSON.stringify(meta, BufferJSON.replacer), 'EX', this.ttlSec])
	}

	async deleteMessage(jid: string, id: string): Promise<void> {
		const key = this.msgKey(jid, id)
		this.l1Messages.delete(key)
		await this.client.exec(['DEL', key])
	}

	async deleteChatMessages(jid: string): Promise<void> {
		const chatPrefix = `${this.prefix}:msg:${jidNormalizedUser(jid) || jid}:`
		for (const key of Array.from(this.l1Messages.keys())) {
			if (key.startsWith(chatPrefix)) {
				this.l1Messages.delete(key)
			}
		}

		let cursor = '0'
		do {
			let res: RespValue
			try {
				res = await this.client.exec(['SCAN', cursor, 'MATCH', `${chatPrefix}*`, 'COUNT', 200])
			} catch {
				break
			}

			if (!Array.isArray(res) || res.length < 2 || !Array.isArray(res[1])) {
				break
			}

			cursor = String(res[0] ?? '0')
			const matchedKeys = res[1].filter((k): k is string => typeof k === 'string')
			if (matchedKeys.length > 0) {
				await this.client.exec(['DEL', ...matchedKeys])
			}
		} while (cursor !== '0')
	}

	private async updateMessage(key: WAMessageKey, update: Partial<WAMessage>): Promise<void> {
		if (!key.remoteJid || !key.id) {
			return
		}

		const existing = await this.loadMessageAsync(key.remoteJid, key.id)
		if (existing) {
			await this.upsertMessage({ ...existing, ...update, key: { ...existing.key, ...key } })
		}
	}

	private async updateGroupMetadata(update: Partial<GroupMetadata>): Promise<void> {
		if (!update.id) {
			return
		}

		const existing = await this.cachedGroupMetadata(update.id)
		if (existing) {
			await this.upsertGroupMetadata({ ...existing, ...update, id: existing.id })
		}
	}

	private async updateGroupParticipants({
		id,
		participants,
		action
	}: BaileysEventMap['group-participants.update']): Promise<void> {
		const existing = await this.cachedGroupMetadata(id)
		if (!existing) {
			return
		}

		const affectedIds = new Set(participants.map(p => jidNormalizedUser(p.id) || p.id))
		let nextParticipants = (existing.participants ?? []).slice()
		if (action === 'add') {
			const existingIds = new Set(nextParticipants.map(p => jidNormalizedUser(p.id) || p.id))
			for (const participant of participants) {
				const normalizedId = jidNormalizedUser(participant.id) || participant.id
				if (!existingIds.has(normalizedId)) {
					existingIds.add(normalizedId)
					nextParticipants.push({ ...participant })
				}
			}
		} else if (action === 'remove') {
			nextParticipants = nextParticipants.filter(p => !affectedIds.has(jidNormalizedUser(p.id) || p.id))
		} else if (action === 'promote' || action === 'demote') {
			const adminRole = action === 'promote' ? 'admin' : null
			nextParticipants = nextParticipants.map(participant =>
				affectedIds.has(jidNormalizedUser(participant.id) || participant.id)
					? { ...participant, admin: adminRole }
					: participant
			)
		}

		await this.upsertGroupMetadata({ ...existing, participants: nextParticipants })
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
		this.putL1Group(key, parsed)
		return parsed
	}

	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onUpsert = ({ messages }: BaileysEventMap['messages.upsert']) => {
			for (const msg of messages) {
				void this.upsertMessage(msg).catch(() => {})
			}
		}

		const onHistory = ({ messages }: BaileysEventMap['messaging-history.set']) => {
			for (let i = messages.length - 1; i >= 0; i--) {
				const msg = messages[i]
				if (msg) {
					void this.upsertMessage(msg).catch(() => {})
				}
			}
		}

		const onMessagesUpdate = (updates: BaileysEventMap['messages.update']) => {
			for (const { key, update } of updates) {
				void this.updateMessage(key, update).catch(() => {})
			}
		}

		const onMessagesDelete = (item: BaileysEventMap['messages.delete']) => {
			if ('all' in item && item.all) {
				void this.deleteChatMessages(item.jid).catch(() => {})
				return
			}

			if ('keys' in item) {
				for (const key of item.keys) {
					if (key.remoteJid && key.id) {
						void this.deleteMessage(key.remoteJid, key.id).catch(() => {})
					}
				}
			}
		}

		const onChatsDelete = (jids: BaileysEventMap['chats.delete']) => {
			for (const jid of jids) {
				void this.deleteChatMessages(jid).catch(() => {})
			}
		}

		const onGroupsUpsert = (groups: BaileysEventMap['groups.upsert']) => {
			for (const group of groups) {
				void this.upsertGroupMetadata(group).catch(() => {})
			}
		}

		const onGroupsUpdate = (updates: BaileysEventMap['groups.update']) => {
			for (const update of updates) {
				void this.updateGroupMetadata(update).catch(() => {})
			}
		}

		const onGroupParticipantsUpdate = (event: BaileysEventMap['group-participants.update']) => {
			void this.updateGroupParticipants(event).catch(() => {})
		}

		ev.on('messages.upsert', onUpsert)
		ev.on('messaging-history.set', onHistory)
		ev.on('messages.update', onMessagesUpdate)
		ev.on('messages.delete', onMessagesDelete)
		ev.on('chats.delete', onChatsDelete)
		ev.on('groups.upsert', onGroupsUpsert)
		ev.on('groups.update', onGroupsUpdate)
		ev.on('group-participants.update', onGroupParticipantsUpdate)

		return () => {
			ev.off('messages.upsert', onUpsert)
			ev.off('messaging-history.set', onHistory)
			ev.off('messages.update', onMessagesUpdate)
			ev.off('messages.delete', onMessagesDelete)
			ev.off('chats.delete', onChatsDelete)
			ev.off('groups.upsert', onGroupsUpsert)
			ev.off('groups.update', onGroupsUpdate)
			ev.off('group-participants.update', onGroupParticipantsUpdate)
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
