import { Boom } from '@hapi/boom'
import { proto } from 'protococktail'
import { extractMessageText } from '../Serializer'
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

export type SqlDialect = 'postgres' | 'mysql'

export type SqlRow = Record<string, unknown>

export type SqlQueryResult<TRow extends SqlRow = SqlRow> = { rows: TRow[] } | TRow[] | [TRow[], unknown]

export type SqlExecutor = {
	query: (sql: string, params?: unknown[]) => Promise<SqlQueryResult>
	close?: () => Promise<void> | void
}

export type SqlAuthStateOptions = {
	dialect: SqlDialect
	executor: SqlExecutor
	/** Multi-tenant session isolation identifier (default: `'default'`) */
	sessionId?: string
	/** Table name prefix validated to `[A-Za-z0-9_]+` (default: `'wacore_'`) */
	tablePrefix?: string
	/** Automatically run idempotent `CREATE TABLE IF NOT EXISTS` DDL on init (default: `true`) */
	autoCreateTables?: boolean
	/** Close the executor when `auth.close()` is called (default: `false`) */
	ownsExecutor?: boolean
}

export type SqlStoreOptions = SqlAuthStateOptions & {
	/** Warm in-memory L1 message cache bound (default: `500`) */
	l1CacheSize?: number
}

export type SqlStoredMessageSummary = {
	chatJid: string
	msgId: string
	senderJid?: string
	timestamp: number
	text: string
	message: WAMessage
}

const VALID_PREFIX_REGEX = /^[A-Za-z0-9_]+$/
const SQL_UPSERT_CHUNK_ROWS = 500
const SQL_IN_CHUNK_IDS = 1000
const HTTP_KV_CONCURRENCY = 20

const parseSignalPayload = <T extends keyof SignalDataTypeMap>(type: T, raw: string): SignalDataTypeMap[T] => {
	let value: unknown = JSON.parse(raw, BufferJSON.reviver)
	if (type === 'app-state-sync-key' && value !== null && value !== undefined) {
		value = proto.Message.AppStateSyncKeyData.fromObject(value)
	}

	return value as SignalDataTypeMap[T]
}

const applyGroupParticipantsUpdate = (
	existing: GroupMetadata,
	{ participants, action }: BaileysEventMap['group-participants.update']
): GroupMetadata => {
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

	return { ...existing, participants: nextParticipants }
}

const runInChunks = async <T>(items: T[], chunkSize: number, fn: (item: T) => Promise<void>): Promise<void> => {
	for (let offset = 0; offset < items.length; offset += chunkSize) {
		const chunk = items.slice(offset, offset + chunkSize)
		await Promise.all(chunk.map(item => fn(item)))
	}
}

const assertSafePrefix = (prefix: string): string => {
	if (!VALID_PREFIX_REGEX.test(prefix)) {
		throw new Boom(`Invalid SQL tablePrefix "${prefix}": only [A-Za-z0-9_] characters are allowed`, {
			statusCode: 400
		})
	}

	return prefix
}

const extractRows = (result: SqlQueryResult): SqlRow[] => {
	if (!result) {
		return []
	}

	if (Array.isArray(result)) {
		if (result.length > 0 && Array.isArray(result[0])) {
			return result[0]
		}

		return result as SqlRow[]
	}

	if ('rows' in result && Array.isArray(result.rows)) {
		return result.rows
	}

	return []
}

const makePlaceholder = (dialect: SqlDialect, index: number): string => (dialect === 'postgres' ? `$${index}` : '?')

const makePlaceholders = (dialect: SqlDialect, count: number, startIndex = 1): string => {
	const parts: string[] = []
	for (let i = 0; i < count; i++) {
		parts.push(makePlaceholder(dialect, startIndex + i))
	}

	return parts.join(', ')
}

const buildAuthUpsertSql = (dialect: SqlDialect, table: string, rowCount: number): string => {
	const tupleGroups: string[] = []
	let paramIdx = 1
	for (let i = 0; i < rowCount; i++) {
		const p1 = makePlaceholder(dialect, paramIdx++)
		const p2 = makePlaceholder(dialect, paramIdx++)
		const p3 = makePlaceholder(dialect, paramIdx++)
		const p4 = makePlaceholder(dialect, paramIdx++)
		const p5 = makePlaceholder(dialect, paramIdx++)
		tupleGroups.push(`(${p1}, ${p2}, ${p3}, ${p4}, ${p5})`)
	}

	const base = `INSERT INTO ${table} (session_id, category, item_id, payload, updated_at) VALUES ${tupleGroups.join(', ')}`
	if (dialect === 'postgres') {
		return `${base} ON CONFLICT (session_id, category, item_id) DO UPDATE SET payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at`
	}

	return `${base} ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)`
}

const toTimestampSec = (ts: WAMessage['messageTimestamp']): number => {
	if (typeof ts === 'number') {
		return ts
	}

	if (typeof ts === 'bigint') {
		return Number(ts)
	}

	if (ts && typeof ts === 'object' && 'toNumber' in ts && typeof ts.toNumber === 'function') {
		return ts.toNumber()
	}

	return Math.floor(Date.now() / 1000)
}

/**
 * Multi-tenant SQL `AuthenticationState` adapter supporting PostgreSQL (`$1`, `ON CONFLICT`)
 * and MySQL/MariaDB (`?`, `ON DUPLICATE KEY UPDATE`) with zero mandatory driver dependencies.
 */
export const useSqlAuthState = async (
	options: SqlAuthStateOptions
): Promise<{
	state: AuthenticationState
	saveCreds: () => Promise<void>
	close: () => Promise<void>
}> => {
	const dialect = options.dialect
	const executor = options.executor
	const sessionId = options.sessionId ?? 'default'
	const prefix = assertSafePrefix(options.tablePrefix ?? 'wacore_')
	const table = `${prefix}auth_kv`

	const textType = dialect === 'mysql' ? 'LONGTEXT' : 'TEXT'

	if (options.autoCreateTables !== false) {
		await executor.query(
			`CREATE TABLE IF NOT EXISTS ${table} (
				session_id VARCHAR(128) NOT NULL,
				category VARCHAR(64) NOT NULL,
				item_id VARCHAR(255) NOT NULL,
				payload ${textType} NOT NULL,
				updated_at BIGINT NOT NULL,
				PRIMARY KEY (session_id, category, item_id)
			)`
		)
	}

	const loadCredsRes = await executor.query(
		`SELECT payload FROM ${table} WHERE session_id = ${makePlaceholder(dialect, 1)} AND category = ${makePlaceholder(dialect, 2)} AND item_id = ${makePlaceholder(dialect, 3)}`,
		[sessionId, 'creds', 'main']
	)
	const credsRows = extractRows(loadCredsRes)
	const rawCreds = credsRows[0]?.payload
	const creds: AuthenticationCreds =
		typeof rawCreds === 'string' && rawCreds.length > 0
			? (JSON.parse(rawCreds, BufferJSON.reviver) as AuthenticationCreds)
			: initAuthCreds()

	const saveCreds = async (): Promise<void> => {
		const sql = buildAuthUpsertSql(dialect, table, 1)
		await executor.query(sql, [sessionId, 'creds', 'main', JSON.stringify(creds, BufferJSON.replacer), Date.now()])
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const data: { [id: string]: SignalDataTypeMap[T] } = {}
			if (ids.length === 0) {
				return data
			}

			for (let offset = 0; offset < ids.length; offset += SQL_IN_CHUNK_IDS) {
				const chunk = ids.slice(offset, offset + SQL_IN_CHUNK_IDS)
				const inPlaceholders = makePlaceholders(dialect, chunk.length, 3)
				const sql = `SELECT item_id, payload FROM ${table} WHERE session_id = ${makePlaceholder(dialect, 1)} AND category = ${makePlaceholder(dialect, 2)} AND item_id IN (${inPlaceholders})`
				const res = await executor.query(sql, [sessionId, type, ...chunk])
				for (const row of extractRows(res)) {
					const itemId = row.item_id
					const payload = row.payload
					if (typeof itemId === 'string' && typeof payload === 'string') {
						data[itemId] = parseSignalPayload(type, payload)
					}
				}
			}

			return data
		},
		set: async (data: SignalDataSet) => {
			const upsertParams: unknown[] = []
			let upsertCount = 0
			const deletesByCategory = new Map<string, string[]>()
			const now = Date.now()

			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				for (const [id, value] of Object.entries(entries)) {
					if (value === null || value === undefined) {
						const bucket = deletesByCategory.get(category) ?? []
						bucket.push(id)
						deletesByCategory.set(category, bucket)
					} else {
						upsertParams.push(sessionId, category, id, JSON.stringify(value, BufferJSON.replacer), now)
						upsertCount++
					}
				}
			}

			for (let offset = 0; offset < upsertCount; offset += SQL_UPSERT_CHUNK_ROWS) {
				const chunkRows = Math.min(SQL_UPSERT_CHUNK_ROWS, upsertCount - offset)
				const chunkParams = upsertParams.slice(offset * 5, (offset + chunkRows) * 5)
				await executor.query(buildAuthUpsertSql(dialect, table, chunkRows), chunkParams)
			}

			for (const [category, delIds] of deletesByCategory.entries()) {
				for (let offset = 0; offset < delIds.length; offset += SQL_IN_CHUNK_IDS) {
					const chunk = delIds.slice(offset, offset + SQL_IN_CHUNK_IDS)
					const inPlaceholders = makePlaceholders(dialect, chunk.length, 3)
					const sql = `DELETE FROM ${table} WHERE session_id = ${makePlaceholder(dialect, 1)} AND category = ${makePlaceholder(dialect, 2)} AND item_id IN (${inPlaceholders})`
					await executor.query(sql, [sessionId, category, ...chunk])
				}
			}
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const sql = `SELECT item_id, payload FROM ${table} WHERE session_id = ${makePlaceholder(dialect, 1)} AND category = ${makePlaceholder(dialect, 2)}`
			const res = await executor.query(sql, [sessionId, type])
			for (const row of extractRows(res)) {
				if (typeof row.item_id === 'string' && typeof row.payload === 'string') {
					yield [row.item_id, parseSignalPayload(type, row.payload)] as const
				}
			}
		},
		async *listIds(type) {
			const sql = `SELECT item_id FROM ${table} WHERE session_id = ${makePlaceholder(dialect, 1)} AND category = ${makePlaceholder(dialect, 2)}`
			const res = await executor.query(sql, [sessionId, type])
			for (const row of extractRows(res)) {
				if (typeof row.item_id === 'string') {
					yield row.item_id
				}
			}
		},
		clear: async () => {
			const sql = `DELETE FROM ${table} WHERE session_id = ${makePlaceholder(dialect, 1)} AND category <> ${makePlaceholder(dialect, 2)}`
			await executor.query(sql, [sessionId, 'creds'])
		}
	}

	return {
		state: { creds, keys },
		saveCreds,
		close: async () => {
			if (options.ownsExecutor) {
				await executor.close?.()
			}
		}
	}
}

/**
 * Multi-tenant PostgreSQL / MySQL store implementing `WiersectStoreContract`,
 * bounded L1 cache, chat history, and indexed message text search.
 */
export class WiersectSqlStore implements WiersectStoreContract {
	private readonly dialect: SqlDialect
	private readonly executor: SqlExecutor
	private readonly sessionId: string
	private readonly messagesTable: string
	private readonly groupsTable: string
	private readonly ownsExecutor: boolean
	private readonly l1CacheSize: number
	private readonly l1Messages = new Map<string, WAMessage>()
	private readonly l1Groups = new Map<string, GroupMetadata>()

	constructor(options: SqlStoreOptions) {
		this.dialect = options.dialect
		this.executor = options.executor
		this.sessionId = options.sessionId ?? 'default'
		const prefix = assertSafePrefix(options.tablePrefix ?? 'wacore_')
		this.messagesTable = `${prefix}messages`
		this.groupsTable = `${prefix}groups`
		this.ownsExecutor = Boolean(options.ownsExecutor)
		this.l1CacheSize = Math.max(20, options.l1CacheSize ?? 500)
	}

	async ensureSchema(): Promise<void> {
		const textType = this.dialect === 'mysql' ? 'LONGTEXT' : 'TEXT'
		await this.executor.query(
			`CREATE TABLE IF NOT EXISTS ${this.messagesTable} (
				session_id VARCHAR(128) NOT NULL,
				chat_jid VARCHAR(128) NOT NULL,
				msg_id VARCHAR(128) NOT NULL,
				sender_jid VARCHAR(128),
				timestamp_sec BIGINT NOT NULL,
				text_body ${textType} NOT NULL,
				raw_json ${textType} NOT NULL,
				PRIMARY KEY (session_id, chat_jid, msg_id)
			)`
		)
		await this.executor.query(
			`CREATE TABLE IF NOT EXISTS ${this.groupsTable} (
				session_id VARCHAR(128) NOT NULL,
				group_jid VARCHAR(128) NOT NULL,
				subject TEXT NOT NULL,
				raw_json ${textType} NOT NULL,
				PRIMARY KEY (session_id, group_jid)
			)`
		)
	}

	private cacheKey(jid: string, id: string): string {
		return `${jidNormalizedUser(jid) || jid}::${id}`
	}

	private putL1(key: string, msg: WAMessage): void {
		if (this.l1Messages.has(key)) {
			this.l1Messages.delete(key)
		}

		this.l1Messages.set(key, msg)
		while (this.l1Messages.size > this.l1CacheSize) {
			const oldest = this.l1Messages.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.l1Messages.delete(oldest)
		}
	}

	private putL1Group(groupJid: string, meta: GroupMetadata): void {
		if (this.l1Groups.has(groupJid)) {
			this.l1Groups.delete(groupJid)
		}

		this.l1Groups.set(groupJid, meta)
		while (this.l1Groups.size > this.l1CacheSize) {
			const oldest = this.l1Groups.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.l1Groups.delete(oldest)
		}
	}

	async upsertMessage(msg: WAMessage): Promise<void> {
		const rawJid = msg.key?.remoteJid
		const id = msg.key?.id
		if (!rawJid || !id) {
			return
		}

		const chatJid = jidNormalizedUser(rawJid) || rawJid
		const senderJid = msg.key?.participant ? jidNormalizedUser(msg.key.participant) || msg.key.participant : chatJid
		const ts = toTimestampSec(msg.messageTimestamp)
		const textBody = extractMessageText(msg.message)
		const rawJson = JSON.stringify(msg, BufferJSON.replacer)

		this.putL1(this.cacheKey(chatJid, id), msg)

		const ph = makePlaceholders(this.dialect, 7)
		const suffix =
			this.dialect === 'postgres'
				? 'ON CONFLICT (session_id, chat_jid, msg_id) DO UPDATE SET sender_jid = EXCLUDED.sender_jid, timestamp_sec = EXCLUDED.timestamp_sec, text_body = EXCLUDED.text_body, raw_json = EXCLUDED.raw_json'
				: 'ON DUPLICATE KEY UPDATE sender_jid = VALUES(sender_jid), timestamp_sec = VALUES(timestamp_sec), text_body = VALUES(text_body), raw_json = VALUES(raw_json)'

		await this.executor.query(
			`INSERT INTO ${this.messagesTable} (session_id, chat_jid, msg_id, sender_jid, timestamp_sec, text_body, raw_json) VALUES (${ph}) ${suffix}`,
			[this.sessionId, chatJid, id, senderJid, ts, textBody, rawJson]
		)
	}

	async upsertGroupMetadata(meta: GroupMetadata): Promise<void> {
		if (!meta.id) {
			return
		}

		const groupJid = jidNormalizedUser(meta.id) || meta.id
		this.putL1Group(groupJid, meta)

		const ph = makePlaceholders(this.dialect, 4)
		const suffix =
			this.dialect === 'postgres'
				? 'ON CONFLICT (session_id, group_jid) DO UPDATE SET subject = EXCLUDED.subject, raw_json = EXCLUDED.raw_json'
				: 'ON DUPLICATE KEY UPDATE subject = VALUES(subject), raw_json = VALUES(raw_json)'

		await this.executor.query(
			`INSERT INTO ${this.groupsTable} (session_id, group_jid, subject, raw_json) VALUES (${ph}) ${suffix}`,
			[this.sessionId, groupJid, meta.subject ?? '', JSON.stringify(meta, BufferJSON.replacer)]
		)
	}

	async deleteMessage(jid: string, id: string): Promise<void> {
		const chatJid = jidNormalizedUser(jid) || jid
		this.l1Messages.delete(this.cacheKey(chatJid, id))
		await this.executor.query(
			`DELETE FROM ${this.messagesTable} WHERE session_id = ${makePlaceholder(this.dialect, 1)} AND chat_jid = ${makePlaceholder(this.dialect, 2)} AND msg_id = ${makePlaceholder(this.dialect, 3)}`,
			[this.sessionId, chatJid, id]
		)
	}

	async deleteChatMessages(jid: string): Promise<void> {
		const chatJid = jidNormalizedUser(jid) || jid
		const prefix = `${chatJid}::`
		for (const key of Array.from(this.l1Messages.keys())) {
			if (key.startsWith(prefix)) {
				this.l1Messages.delete(key)
			}
		}

		await this.executor.query(
			`DELETE FROM ${this.messagesTable} WHERE session_id = ${makePlaceholder(this.dialect, 1)} AND chat_jid = ${makePlaceholder(this.dialect, 2)}`,
			[this.sessionId, chatJid]
		)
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

	private async updateGroupParticipants(event: BaileysEventMap['group-participants.update']): Promise<void> {
		const existing = await this.cachedGroupMetadata(event.id)
		if (!existing) {
			return
		}

		await this.upsertGroupMetadata(applyGroupParticipantsUpdate(existing, event))
	}

	loadMessage(jid: string, id: string): WAMessage | undefined {
		const chatJid = jidNormalizedUser(jid) || jid
		return this.l1Messages.get(this.cacheKey(chatJid, id))
	}

	async loadMessageAsync(jid: string, id: string): Promise<WAMessage | undefined> {
		const chatJid = jidNormalizedUser(jid) || jid
		const key = this.cacheKey(chatJid, id)
		const cached = this.l1Messages.get(key)
		if (cached) {
			return cached
		}

		const res = await this.executor.query(
			`SELECT raw_json FROM ${this.messagesTable} WHERE session_id = ${makePlaceholder(this.dialect, 1)} AND chat_jid = ${makePlaceholder(this.dialect, 2)} AND msg_id = ${makePlaceholder(this.dialect, 3)}`,
			[this.sessionId, chatJid, id]
		)
		const raw = extractRows(res)[0]?.raw_json
		if (typeof raw !== 'string') {
			return undefined
		}

		const parsed = JSON.parse(raw, BufferJSON.reviver) as WAMessage
		this.putL1(key, parsed)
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
		const groupJid = jidNormalizedUser(jid) || jid
		const cached = this.l1Groups.get(groupJid)
		if (cached) {
			return cached
		}

		const res = await this.executor.query(
			`SELECT raw_json FROM ${this.groupsTable} WHERE session_id = ${makePlaceholder(this.dialect, 1)} AND group_jid = ${makePlaceholder(this.dialect, 2)}`,
			[this.sessionId, groupJid]
		)
		const raw = extractRows(res)[0]?.raw_json
		if (typeof raw !== 'string') {
			return undefined
		}

		const parsed = JSON.parse(raw, BufferJSON.reviver) as GroupMetadata
		this.putL1Group(groupJid, parsed)
		return parsed
	}

	async getChatHistory(jid: string, limit = 50): Promise<WAMessage[]> {
		const chatJid = jidNormalizedUser(jid) || jid
		const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)))
		const res = await this.executor.query(
			`SELECT raw_json FROM ${this.messagesTable} WHERE session_id = ${makePlaceholder(this.dialect, 1)} AND chat_jid = ${makePlaceholder(this.dialect, 2)} ORDER BY timestamp_sec DESC LIMIT ${makePlaceholder(this.dialect, 3)}`,
			[this.sessionId, chatJid, safeLimit]
		)
		const messages: WAMessage[] = []
		for (const row of extractRows(res)) {
			if (typeof row.raw_json === 'string') {
				messages.push(JSON.parse(row.raw_json, BufferJSON.reviver) as WAMessage)
			}
		}

		return messages
	}

	async searchMessages(query: string, opts: { chatJid?: string; limit?: number } = {}): Promise<WAMessage[]> {
		const trimmed = query.trim()
		if (!trimmed) {
			return []
		}

		const safeLimit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 25)))
		const escaped = trimmed.toLowerCase().replace(/[\\%_]/g, '\\$&')
		const pattern = `%${escaped}%`
		const params: unknown[] = [this.sessionId, pattern]
		let sql = `SELECT raw_json FROM ${this.messagesTable} WHERE session_id = ${makePlaceholder(this.dialect, 1)} AND LOWER(text_body) LIKE ${makePlaceholder(this.dialect, 2)} ESCAPE '\\'`

		if (opts.chatJid) {
			params.push(jidNormalizedUser(opts.chatJid) || opts.chatJid)
			sql += ` AND chat_jid = ${makePlaceholder(this.dialect, 3)}`
		}

		params.push(safeLimit)
		sql += ` ORDER BY timestamp_sec DESC LIMIT ${makePlaceholder(this.dialect, params.length)}`

		const res = await this.executor.query(sql, params)
		const results: WAMessage[] = []
		for (const row of extractRows(res)) {
			if (typeof row.raw_json === 'string') {
				results.push(JSON.parse(row.raw_json, BufferJSON.reviver) as WAMessage)
			}
		}

		return results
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

		const onGroups = (groups: BaileysEventMap['groups.upsert']) => {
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
		ev.on('groups.upsert', onGroups)
		ev.on('groups.update', onGroupsUpdate)
		ev.on('group-participants.update', onGroupParticipantsUpdate)

		return () => {
			ev.off('messages.upsert', onUpsert)
			ev.off('messaging-history.set', onHistory)
			ev.off('messages.update', onMessagesUpdate)
			ev.off('messages.delete', onMessagesDelete)
			ev.off('chats.delete', onChatsDelete)
			ev.off('groups.upsert', onGroups)
			ev.off('groups.update', onGroupsUpdate)
			ev.off('group-participants.update', onGroupParticipantsUpdate)
		}
	}

	close(): void {
		this.l1Messages.clear()
		this.l1Groups.clear()
		if (this.ownsExecutor) {
			void Promise.resolve(this.executor.close?.()).catch(() => {})
		}
	}
}

export const createWiersectSqlStore = async (options: SqlStoreOptions): Promise<WiersectSqlStore> => {
	const store = new WiersectSqlStore(options)
	if (options.autoCreateTables !== false) {
		await store.ensureSchema()
	}

	return store
}

export type DocumentRecord = Record<string, unknown>

export type DocumentCollection<TDoc extends DocumentRecord = DocumentRecord> = {
	findOne: (filter: Record<string, unknown>) => Promise<TDoc | null | undefined>
	updateOne: (
		filter: Record<string, unknown>,
		update: { $set: Record<string, unknown> },
		options?: { upsert?: boolean }
	) => Promise<unknown>
	deleteMany: (filter: Record<string, unknown>) => Promise<unknown>
	find: (filter: Record<string, unknown>) => Promise<TDoc[]> | { toArray: () => Promise<TDoc[]> }
}

const resolveDocumentCursor = async <TDoc extends DocumentRecord>(
	cursorOrPromise: Promise<TDoc[]> | { toArray: () => Promise<TDoc[]> }
): Promise<TDoc[]> => {
	if ('toArray' in cursorOrPromise && typeof cursorOrPromise.toArray === 'function') {
		return cursorOrPromise.toArray()
	}

	return cursorOrPromise as Promise<TDoc[]>
}

export type DocumentAuthStateOptions = {
	collection: DocumentCollection
	sessionId?: string
	close?: () => Promise<void> | void
}

/**
 * Multi-tenant Document / MongoDB `AuthenticationState` adapter using a structural
 * `DocumentCollection` contract compatible with official MongoDB drivers with zero lock-in.
 */
export const useDocumentAuthState = async (
	options: DocumentAuthStateOptions
): Promise<{
	state: AuthenticationState
	saveCreds: () => Promise<void>
	close: () => Promise<void>
}> => {
	const { collection } = options
	const sessionId = options.sessionId ?? 'default'

	const existingCreds = await collection.findOne({ sessionId, category: 'creds', itemId: 'main' })
	const rawCreds = existingCreds?.payload
	const creds: AuthenticationCreds =
		typeof rawCreds === 'string' && rawCreds.length > 0
			? (JSON.parse(rawCreds, BufferJSON.reviver) as AuthenticationCreds)
			: initAuthCreds()

	const saveCreds = async (): Promise<void> => {
		await collection.updateOne(
			{ sessionId, category: 'creds', itemId: 'main' },
			{
				$set: {
					sessionId,
					category: 'creds',
					itemId: 'main',
					payload: JSON.stringify(creds, BufferJSON.replacer),
					updatedAt: Date.now()
				}
			},
			{ upsert: true }
		)
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const data: { [id: string]: SignalDataTypeMap[T] } = {}
			if (ids.length === 0) {
				return data
			}

			const docs = await resolveDocumentCursor(collection.find({ sessionId, category: type, itemId: { $in: ids } }))
			for (const doc of docs) {
				if (typeof doc.itemId === 'string' && typeof doc.payload === 'string') {
					data[doc.itemId] = parseSignalPayload(type, doc.payload)
				}
			}

			return data
		},
		set: async (data: SignalDataSet) => {
			const now = Date.now()
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				const toDelete: string[] = []
				for (const [id, value] of Object.entries(entries)) {
					if (value === null || value === undefined) {
						toDelete.push(id)
					} else {
						await collection.updateOne(
							{ sessionId, category, itemId: id },
							{
								$set: {
									sessionId,
									category,
									itemId: id,
									payload: JSON.stringify(value, BufferJSON.replacer),
									updatedAt: now
								}
							},
							{ upsert: true }
						)
					}
				}

				if (toDelete.length > 0) {
					await collection.deleteMany({ sessionId, category, itemId: { $in: toDelete } })
				}
			}
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const docs = await resolveDocumentCursor(collection.find({ sessionId, category: type }))
			for (const doc of docs) {
				if (typeof doc.itemId === 'string' && typeof doc.payload === 'string') {
					yield [doc.itemId, parseSignalPayload(type, doc.payload)] as const
				}
			}
		},
		async *listIds(type) {
			const docs = await resolveDocumentCursor(collection.find({ sessionId, category: type }))
			for (const doc of docs) {
				if (typeof doc.itemId === 'string') {
					yield doc.itemId
				}
			}
		},
		clear: async () => {
			await collection.deleteMany({ sessionId, category: { $ne: 'creds' } })
		}
	}

	return {
		state: { creds, keys },
		saveCreds,
		close: async () => {
			await options.close?.()
		}
	}
}

export type DocumentStoreOptions = {
	messagesCollection: DocumentCollection
	groupsCollection: DocumentCollection
	sessionId?: string
	/** Warm in-memory L1 cache bound for messages and groups (default: `500`) */
	l1CacheSize?: number
	close?: () => Promise<void> | void
}

/**
 * Multi-tenant Document / MongoDB store implementing `WiersectStoreContract`,
 * chat history queries, and case-insensitive message search.
 */
export class WiersectDocumentStore implements WiersectStoreContract {
	private readonly messagesCollection: DocumentCollection
	private readonly groupsCollection: DocumentCollection
	private readonly sessionId: string
	private readonly l1CacheSize: number
	private readonly onClose?: () => Promise<void> | void
	private readonly l1Messages = new Map<string, WAMessage>()
	private readonly l1Groups = new Map<string, GroupMetadata>()

	constructor(options: DocumentStoreOptions) {
		this.messagesCollection = options.messagesCollection
		this.groupsCollection = options.groupsCollection
		this.sessionId = options.sessionId ?? 'default'
		this.l1CacheSize = Math.max(20, options.l1CacheSize ?? 500)
		this.onClose = options.close
	}

	private cacheKey(jid: string, id: string): string {
		return `${jidNormalizedUser(jid) || jid}::${id}`
	}

	private putL1Message(key: string, msg: WAMessage): void {
		if (this.l1Messages.has(key)) {
			this.l1Messages.delete(key)
		}

		this.l1Messages.set(key, msg)
		while (this.l1Messages.size > this.l1CacheSize) {
			const oldest = this.l1Messages.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.l1Messages.delete(oldest)
		}
	}

	private putL1Group(groupJid: string, meta: GroupMetadata): void {
		if (this.l1Groups.has(groupJid)) {
			this.l1Groups.delete(groupJid)
		}

		this.l1Groups.set(groupJid, meta)
		while (this.l1Groups.size > this.l1CacheSize) {
			const oldest = this.l1Groups.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.l1Groups.delete(oldest)
		}
	}

	loadMessage(jid: string, id: string): WAMessage | undefined {
		return this.l1Messages.get(this.cacheKey(jid, id))
	}

	async loadMessageAsync(jid: string, id: string): Promise<WAMessage | undefined> {
		const chatJid = jidNormalizedUser(jid) || jid
		const key = this.cacheKey(chatJid, id)
		const cached = this.l1Messages.get(key)
		if (cached) {
			return cached
		}

		const doc = await this.messagesCollection.findOne({ sessionId: this.sessionId, chatJid, msgId: id })
		if (typeof doc?.rawJson !== 'string') {
			return undefined
		}

		const parsed = JSON.parse(doc.rawJson, BufferJSON.reviver) as WAMessage
		this.putL1Message(key, parsed)
		return parsed
	}

	async upsertMessage(msg: WAMessage): Promise<void> {
		const rawJid = msg.key?.remoteJid
		const msgId = msg.key?.id
		if (!rawJid || !msgId) {
			return
		}

		const chatJid = jidNormalizedUser(rawJid) || rawJid
		this.putL1Message(this.cacheKey(chatJid, msgId), msg)
		const textBody = extractMessageText(msg.message)
		const timestamp = toTimestampSec(msg.messageTimestamp)
		await this.messagesCollection.updateOne(
			{ sessionId: this.sessionId, chatJid, msgId },
			{
				$set: {
					sessionId: this.sessionId,
					chatJid,
					msgId,
					timestamp,
					textBody,
					rawJson: JSON.stringify(msg, BufferJSON.replacer)
				}
			},
			{ upsert: true }
		)
	}

	async upsertGroupMetadata(meta: GroupMetadata): Promise<void> {
		if (!meta.id) {
			return
		}

		const groupJid = jidNormalizedUser(meta.id) || meta.id
		this.putL1Group(groupJid, meta)
		await this.groupsCollection.updateOne(
			{ sessionId: this.sessionId, groupJid },
			{
				$set: {
					sessionId: this.sessionId,
					groupJid,
					subject: meta.subject ?? '',
					rawJson: JSON.stringify(meta, BufferJSON.replacer)
				}
			},
			{ upsert: true }
		)
	}

	async deleteMessage(jid: string, id: string): Promise<void> {
		const chatJid = jidNormalizedUser(jid) || jid
		this.l1Messages.delete(this.cacheKey(chatJid, id))
		await this.messagesCollection.deleteMany({ sessionId: this.sessionId, chatJid, msgId: id })
	}

	async deleteChatMessages(jid: string): Promise<void> {
		const chatJid = jidNormalizedUser(jid) || jid
		const prefix = `${chatJid}::`
		for (const key of Array.from(this.l1Messages.keys())) {
			if (key.startsWith(prefix)) {
				this.l1Messages.delete(key)
			}
		}

		await this.messagesCollection.deleteMany({ sessionId: this.sessionId, chatJid })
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

	private async updateGroupParticipants(event: BaileysEventMap['group-participants.update']): Promise<void> {
		const existing = await this.cachedGroupMetadata(event.id)
		if (!existing) {
			return
		}

		await this.upsertGroupMetadata(applyGroupParticipantsUpdate(existing, event))
	}

	getMessage = async (key: WAMessageKey): Promise<proto.IMessage | undefined> => {
		if (!key.remoteJid || !key.id) {
			return undefined
		}

		const stored = await this.loadMessageAsync(key.remoteJid, key.id)
		return stored?.message ?? undefined
	}

	cachedGroupMetadata = async (jid: string): Promise<GroupMetadata | undefined> => {
		const groupJid = jidNormalizedUser(jid) || jid
		const cached = this.l1Groups.get(groupJid)
		if (cached) {
			return cached
		}

		const doc = await this.groupsCollection.findOne({ sessionId: this.sessionId, groupJid })
		if (typeof doc?.rawJson !== 'string') {
			return undefined
		}

		const parsed = JSON.parse(doc.rawJson, BufferJSON.reviver) as GroupMetadata
		this.putL1Group(groupJid, parsed)
		return parsed
	}

	async getChatHistory(jid: string, limit = 50): Promise<WAMessage[]> {
		const chatJid = jidNormalizedUser(jid) || jid
		const docs = await resolveDocumentCursor(this.messagesCollection.find({ sessionId: this.sessionId, chatJid }))
		docs.sort((a, b) => Number(b.timestamp ?? 0) - Number(a.timestamp ?? 0))
		return docs
			.slice(0, Math.max(1, limit))
			.filter(d => typeof d.rawJson === 'string')
			.map(d => JSON.parse(d.rawJson as string, BufferJSON.reviver) as WAMessage)
	}

	async searchMessages(query: string, opts: { chatJid?: string; limit?: number } = {}): Promise<WAMessage[]> {
		const trimmed = query.trim()
		if (!trimmed) {
			return []
		}

		const filter: Record<string, unknown> = { sessionId: this.sessionId }
		if (opts.chatJid) {
			filter.chatJid = jidNormalizedUser(opts.chatJid) || opts.chatJid
		}

		const needle = trimmed.toLowerCase()
		const docs = await resolveDocumentCursor(this.messagesCollection.find(filter))
		return docs
			.filter(d => typeof d.textBody === 'string' && d.textBody.toLowerCase().includes(needle))
			.sort((a, b) => Number(b.timestamp ?? 0) - Number(a.timestamp ?? 0))
			.slice(0, Math.max(1, opts.limit ?? 25))
			.filter(d => typeof d.rawJson === 'string')
			.map(d => JSON.parse(d.rawJson as string, BufferJSON.reviver) as WAMessage)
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

		const onGroups = (groups: BaileysEventMap['groups.upsert']) => {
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
		ev.on('groups.upsert', onGroups)
		ev.on('groups.update', onGroupsUpdate)
		ev.on('group-participants.update', onGroupParticipantsUpdate)
		return () => {
			ev.off('messages.upsert', onUpsert)
			ev.off('messaging-history.set', onHistory)
			ev.off('messages.update', onMessagesUpdate)
			ev.off('messages.delete', onMessagesDelete)
			ev.off('chats.delete', onChatsDelete)
			ev.off('groups.upsert', onGroups)
			ev.off('groups.update', onGroupsUpdate)
			ev.off('group-participants.update', onGroupParticipantsUpdate)
		}
	}

	close(): void {
		this.l1Messages.clear()
		this.l1Groups.clear()
		void Promise.resolve(this.onClose?.()).catch(() => {})
	}
}

export const createWiersectDocumentStore = (options: DocumentStoreOptions): WiersectDocumentStore =>
	new WiersectDocumentStore(options)

export type HttpKvAuthStateOptions = {
	/** Base URL of REST KV endpoint (e.g. `https://kv.example.com/kv`) */
	baseUrl: string
	/** Optional Bearer API key */
	apiKey?: string
	/** Key namespace prefix (default: `'wacore:default'`) */
	namespace?: string
	/** Optional custom headers */
	headers?: Record<string, string>
	/** Optional custom `fetch` implementation */
	fetchImpl?: typeof fetch
}

/**
 * Edge & Serverless HTTP REST KV `AuthenticationState` adapter using built-in `fetch`.
 */
export const useHttpKvAuthState = async (
	options: HttpKvAuthStateOptions
): Promise<{
	state: AuthenticationState
	saveCreds: () => Promise<void>
	close: () => Promise<void>
}> => {
	const baseUrl = options.baseUrl.replace(/\/+$/, '')
	const namespace = (options.namespace ?? 'wacore:default').replace(/:+$/, '')
	const fetchFn = options.fetchImpl ?? globalThis.fetch

	const buildHeaders = (withJson = false): Record<string, string> => ({
		...(withJson ? { 'Content-Type': 'application/json' } : {}),
		...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
		...(options.headers ?? {})
	})

	const keyUrl = (key: string) => `${baseUrl}/${encodeURIComponent(key)}`
	const credsKey = `${namespace}:creds`
	const itemKey = (type: string, id: string) => `${namespace}:key:${type}:${id}`
	const categoryPrefix = (type: string) => `${namespace}:key:${type}:`

	const kvGet = async (fullKey: string): Promise<string | null> => {
		const res = await fetchFn(keyUrl(fullKey), { method: 'GET', headers: buildHeaders() })
		if (res.status === 404) {
			return null
		}

		if (!res.ok) {
			throw new Boom(`HTTP KV GET failed (${res.status})`, { statusCode: res.status })
		}

		const text = await res.text()
		if (!text) {
			return null
		}

		try {
			const parsed = JSON.parse(text) as Record<string, unknown>
			if (parsed && typeof parsed === 'object' && 'value' in parsed) {
				if (parsed.value === null || parsed.value === undefined) {
					return null
				}

				if (typeof parsed.value === 'string') {
					return parsed.value
				}
			}
		} catch {
			return text
		}

		return text
	}

	const kvPut = async (fullKey: string, value: string): Promise<void> => {
		const res = await fetchFn(keyUrl(fullKey), {
			method: 'PUT',
			headers: buildHeaders(true),
			body: JSON.stringify({ value })
		})
		if (!res.ok) {
			throw new Boom(`HTTP KV PUT failed (${res.status})`, { statusCode: res.status })
		}
	}

	const kvDelete = async (fullKey: string): Promise<void> => {
		const res = await fetchFn(keyUrl(fullKey), { method: 'DELETE', headers: buildHeaders() })
		if (!res.ok && res.status !== 404) {
			throw new Boom(`HTTP KV DELETE failed (${res.status})`, { statusCode: res.status })
		}
	}

	const kvList = async (prefix: string): Promise<string[]> => {
		const res = await fetchFn(`${baseUrl}?prefix=${encodeURIComponent(prefix)}`, {
			method: 'GET',
			headers: buildHeaders()
		})
		if (res.status === 404) {
			return []
		}

		if (!res.ok) {
			throw new Boom(`HTTP KV LIST failed (${res.status})`, { statusCode: res.status })
		}

		const body = (await res.json()) as { keys?: unknown }
		return Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === 'string') : []
	}

	const rawCreds = await kvGet(credsKey)
	const creds: AuthenticationCreds = rawCreds
		? (JSON.parse(rawCreds, BufferJSON.reviver) as AuthenticationCreds)
		: initAuthCreds()

	const saveCreds = async (): Promise<void> => {
		await kvPut(credsKey, JSON.stringify(creds, BufferJSON.replacer))
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const data: { [id: string]: SignalDataTypeMap[T] } = {}
			await runInChunks(ids, HTTP_KV_CONCURRENCY, async id => {
				const raw = await kvGet(itemKey(type, id))
				if (raw !== null) {
					data[id] = parseSignalPayload(type, raw)
				}
			})
			return data
		},
		set: async (data: SignalDataSet) => {
			const ops: Array<() => Promise<void>> = []
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				for (const [id, value] of Object.entries(entries)) {
					const k = itemKey(category, id)
					if (value === null || value === undefined) {
						ops.push(() => kvDelete(k))
					} else {
						const encoded = JSON.stringify(value, BufferJSON.replacer)
						ops.push(() => kvPut(k, encoded))
					}
				}
			}

			await runInChunks(ops, HTTP_KV_CONCURRENCY, op => op())
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const prefix = categoryPrefix(type)
			const fullKeys = await kvList(prefix)
			for (const fullKey of fullKeys) {
				const raw = await kvGet(fullKey)
				if (raw !== null) {
					const id = fullKey.startsWith(prefix) ? fullKey.slice(prefix.length) : fullKey
					yield [id, parseSignalPayload(type, raw)] as const
				}
			}
		},
		async *listIds(type) {
			const prefix = categoryPrefix(type)
			const fullKeys = await kvList(prefix)
			for (const fullKey of fullKeys) {
				yield fullKey.startsWith(prefix) ? fullKey.slice(prefix.length) : fullKey
			}
		},
		clear: async () => {
			const fullKeys = await kvList(`${namespace}:key:`)
			await runInChunks(fullKeys, HTTP_KV_CONCURRENCY, k => kvDelete(k))
		}
	}

	return {
		state: { creds, keys },
		saveCreds,
		close: async () => {}
	}
}
