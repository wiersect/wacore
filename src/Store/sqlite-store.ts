import type BetterSqlite3Module from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { proto } from 'protococktail'
import { extractMessageText } from '../Serializer'
import type {
	BaileysEventEmitter,
	BaileysEventMap,
	Chat,
	Contact,
	GroupMetadata,
	WAMessage,
	WAMessageKey
} from '../Types'
import { BufferJSON } from '../Utils/generics'
import { jidNormalizedUser } from '../WABinary'

type Database = BetterSqlite3Module.Database
type DatabaseConstructor = typeof BetterSqlite3Module

export type WiersectStoreContract = {
	bind: (ev: Pick<BaileysEventEmitter, 'on' | 'off'>) => () => void
	loadMessage: (jid: string, id: string) => WAMessage | undefined
	getMessage: (key: WAMessageKey) => Promise<proto.IMessage | undefined>
	cachedGroupMetadata: (jid: string) => Promise<GroupMetadata | undefined>
	stopAutoSave?: () => void
	close?: () => void
}

export type WiersectSqliteStoreOptions = {
	/** SQLite database file path or `':memory:'` */
	dbPath: string
	/** Maximum messages retained per chat (default: 1000) */
	maxMessagesPerChat?: number
	/** Optional pre-opened `better-sqlite3` database handle */
	database?: Database
}

export type SqliteMessageSearchOptions = {
	jid?: string
	sender?: string
	limit?: number
}

export type SqliteStoreStats = {
	chats: number
	contacts: number
	messages: number
	groups: number
}

const CREATE_STORE_SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
	id TEXT PRIMARY KEY,
	data TEXT NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts (
	id TEXT PRIMARY KEY,
	name TEXT,
	notify TEXT,
	data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
	jid TEXT NOT NULL,
	id TEXT NOT NULL,
	sender TEXT,
	timestamp INTEGER NOT NULL,
	text TEXT NOT NULL,
	data TEXT NOT NULL,
	PRIMARY KEY (jid, id)
);
CREATE INDEX IF NOT EXISTS idx_messages_jid_ts ON messages (jid, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_messages_text ON messages (text);
CREATE TABLE IF NOT EXISTS group_metadata (
	id TEXT PRIMARY KEY,
	data TEXT NOT NULL
);
`

async function loadBetterSqlite3(): Promise<DatabaseConstructor> {
	try {
		const mod = (await import('better-sqlite3')) as unknown as { default?: DatabaseConstructor } & DatabaseConstructor
		return mod.default ?? mod
	} catch (error) {
		const err = new Error(
			'`better-sqlite3` is required for `WiersectSqliteStore`. Install it with `npm install better-sqlite3`.'
		)
		;(err as { cause?: unknown }).cause = error
		throw err
	}
}

const extractTimestamp = (value: unknown): number => {
	if (typeof value === 'number') {
		return value
	}

	if (typeof value === 'bigint') {
		return Number(value)
	}

	if (typeof value === 'string') {
		const n = Number(value)
		return Number.isFinite(n) ? n : Math.floor(Date.now() / 1000)
	}

	if (value && typeof value === 'object' && 'toNumber' in value && typeof value.toNumber === 'function') {
		return Number((value as { toNumber: () => number }).toNumber())
	}

	return Math.floor(Date.now() / 1000)
}

/**
 * WAL-mode SQLite persistent store with indexed full-text message search, chat history,
 * contact/group metadata cache, and `getMessage` retry decryption support.
 */
export class WiersectSqliteStore implements WiersectStoreContract {
	readonly maxMessagesPerChat: number
	private readonly db: Database
	private readonly ownsDb: boolean
	private closed = false

	private readonly stmts: {
		upsertChat: BetterSqlite3Module.Statement
		selectChat: BetterSqlite3Module.Statement
		deleteChat: BetterSqlite3Module.Statement
		upsertContact: BetterSqlite3Module.Statement
		selectContact: BetterSqlite3Module.Statement
		upsertMessage: BetterSqlite3Module.Statement
		selectMessage: BetterSqlite3Module.Statement
		deleteMessage: BetterSqlite3Module.Statement
		deleteChatMessages: BetterSqlite3Module.Statement
		pruneChatMessages: BetterSqlite3Module.Statement
		chatHistory: BetterSqlite3Module.Statement
		upsertGroup: BetterSqlite3Module.Statement
		selectGroup: BetterSqlite3Module.Statement
		countChats: BetterSqlite3Module.Statement
		countContacts: BetterSqlite3Module.Statement
		countMessages: BetterSqlite3Module.Statement
		countGroups: BetterSqlite3Module.Statement
	}

	constructor(db: Database, ownsDb: boolean, maxMessagesPerChat = 1000) {
		this.db = db
		this.ownsDb = ownsDb
		this.maxMessagesPerChat = Math.max(10, maxMessagesPerChat)

		this.db.pragma('journal_mode = WAL')
		this.db.pragma('synchronous = NORMAL')
		this.db.pragma('busy_timeout = 5000')
		this.db.exec(CREATE_STORE_SCHEMA)

		this.stmts = {
			upsertChat: this.db.prepare(
				'INSERT INTO chats (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at'
			),
			selectChat: this.db.prepare('SELECT data FROM chats WHERE id = ?'),
			deleteChat: this.db.prepare('DELETE FROM chats WHERE id = ?'),
			upsertContact: this.db.prepare(
				'INSERT INTO contacts (id, name, notify, data) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, notify = excluded.notify, data = excluded.data'
			),
			selectContact: this.db.prepare('SELECT data FROM contacts WHERE id = ?'),
			upsertMessage: this.db.prepare(
				'INSERT INTO messages (jid, id, sender, timestamp, text, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(jid, id) DO UPDATE SET sender = excluded.sender, timestamp = excluded.timestamp, text = excluded.text, data = excluded.data'
			),
			selectMessage: this.db.prepare('SELECT data FROM messages WHERE jid = ? AND id = ?'),
			deleteMessage: this.db.prepare('DELETE FROM messages WHERE jid = ? AND id = ?'),
			deleteChatMessages: this.db.prepare('DELETE FROM messages WHERE jid = ?'),
			pruneChatMessages: this.db.prepare(`
				DELETE FROM messages
				WHERE jid = ? AND id NOT IN (
					SELECT id FROM messages WHERE jid = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?
				)
			`),
			chatHistory: this.db.prepare(
				'SELECT data FROM messages WHERE jid = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?'
			),
			upsertGroup: this.db.prepare(
				'INSERT INTO group_metadata (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'
			),
			selectGroup: this.db.prepare('SELECT data FROM group_metadata WHERE id = ?'),
			countChats: this.db.prepare('SELECT COUNT(*) AS cnt FROM chats'),
			countContacts: this.db.prepare('SELECT COUNT(*) AS cnt FROM contacts'),
			countMessages: this.db.prepare('SELECT COUNT(*) AS cnt FROM messages'),
			countGroups: this.db.prepare('SELECT COUNT(*) AS cnt FROM group_metadata')
		}
	}

	upsertChat(chat: Partial<Chat> & { id?: string | null }): void {
		if (this.closed || !chat.id) {
			return
		}

		const id = jidNormalizedUser(chat.id) || chat.id
		const existingRow = this.stmts.selectChat.get(id) as { data: string } | undefined
		const existing = existingRow ? (JSON.parse(existingRow.data, BufferJSON.reviver) as Partial<Chat>) : {}
		const merged = { ...existing, ...chat, id }
		this.stmts.upsertChat.run(id, JSON.stringify(merged, BufferJSON.replacer), Date.now())
	}

	upsertContact(contact: Partial<Contact> & { id?: string | null }): void {
		if (this.closed || !contact.id) {
			return
		}

		const id = jidNormalizedUser(contact.id) || contact.id
		const existingRow = this.stmts.selectContact.get(id) as { data: string } | undefined
		const existing = existingRow ? (JSON.parse(existingRow.data, BufferJSON.reviver) as Partial<Contact>) : {}
		const merged = { ...existing, ...contact, id }
		this.stmts.upsertContact.run(
			id,
			merged.name ?? null,
			merged.notify ?? null,
			JSON.stringify(merged, BufferJSON.replacer)
		)
	}

	private upsertMessageInternal(msg: WAMessage, prune: boolean): string | undefined {
		if (this.closed) {
			return undefined
		}

		const rawJid = msg.key?.remoteJid
		const id = msg.key?.id
		if (!rawJid || !id) {
			return undefined
		}

		const jid = jidNormalizedUser(rawJid) || rawJid
		const rawSender = msg.key.participant || msg.participant || rawJid
		const sender = jidNormalizedUser(rawSender) || rawSender
		const timestamp = extractTimestamp(msg.messageTimestamp)
		const text = extractMessageText(msg.message).toLowerCase()

		this.stmts.upsertMessage.run(jid, id, sender, timestamp, text, JSON.stringify(msg, BufferJSON.replacer))
		if (prune) {
			this.stmts.pruneChatMessages.run(jid, jid, this.maxMessagesPerChat)
		}

		return jid
	}

	upsertMessage(msg: WAMessage): void {
		this.upsertMessageInternal(msg, true)
	}

	upsertGroupMetadata(meta: Partial<GroupMetadata> & { id?: string }): void {
		if (this.closed || !meta.id) {
			return
		}

		const id = jidNormalizedUser(meta.id) || meta.id
		const existingRow = this.stmts.selectGroup.get(id) as { data: string } | undefined
		const existing = existingRow ? (JSON.parse(existingRow.data, BufferJSON.reviver) as Partial<GroupMetadata>) : {}
		const merged = { ...existing, ...meta, id }
		this.stmts.upsertGroup.run(id, JSON.stringify(merged, BufferJSON.replacer))
	}

	loadMessage(jid: string, id: string): WAMessage | undefined {
		if (this.closed) {
			return undefined
		}

		const normalized = jidNormalizedUser(jid) || jid
		const row = this.stmts.selectMessage.get(normalized, id) as { data: string } | undefined
		return row ? (JSON.parse(row.data, BufferJSON.reviver) as WAMessage) : undefined
	}

	getMessage = async (key: WAMessageKey): Promise<proto.IMessage | undefined> => {
		if (!key.remoteJid || !key.id) {
			return undefined
		}

		const stored = this.loadMessage(key.remoteJid, key.id)
		return stored?.message ?? undefined
	}

	cachedGroupMetadata = async (jid: string): Promise<GroupMetadata | undefined> => {
		if (this.closed) {
			return undefined
		}

		const normalized = jidNormalizedUser(jid) || jid
		const row = this.stmts.selectGroup.get(normalized) as { data: string } | undefined
		return row ? (JSON.parse(row.data, BufferJSON.reviver) as GroupMetadata) : undefined
	}

	getChatHistory(jid: string, limit = 50): WAMessage[] {
		if (this.closed) {
			return []
		}

		const normalized = jidNormalizedUser(jid) || jid
		const rows = this.stmts.chatHistory.all(normalized, Math.max(1, limit)) as { data: string }[]
		return rows.map(row => JSON.parse(row.data, BufferJSON.reviver) as WAMessage)
	}

	/**
	 * Searches stored messages by case-insensitive text query with optional chat/sender filters.
	 */
	searchMessages(query: string, opts: SqliteMessageSearchOptions = {}): WAMessage[] {
		if (this.closed) {
			return []
		}

		const trimmed = query.trim().toLowerCase()
		if (!trimmed) {
			return []
		}

		const escaped = trimmed.replace(/[\\%_]/g, '\\$&')
		const clauses = ["text LIKE ? ESCAPE '\\'"]
		const params: unknown[] = [`%${escaped}%`]

		if (opts.jid) {
			clauses.push('jid = ?')
			params.push(jidNormalizedUser(opts.jid) || opts.jid)
		}

		if (opts.sender) {
			clauses.push('sender = ?')
			params.push(jidNormalizedUser(opts.sender) || opts.sender)
		}

		const limit = Math.max(1, Math.min(500, opts.limit ?? 50))
		params.push(limit)

		const stmt = this.db.prepare(
			`SELECT data FROM messages WHERE ${clauses.join(' AND ')} ORDER BY timestamp DESC, rowid DESC LIMIT ?`
		)
		const rows = stmt.all(...params) as { data: string }[]
		return rows.map(row => JSON.parse(row.data, BufferJSON.reviver) as WAMessage)
	}

	getStats(): SqliteStoreStats {
		if (this.closed) {
			return { chats: 0, contacts: 0, messages: 0, groups: 0 }
		}

		return {
			chats: (this.stmts.countChats.get() as { cnt: number }).cnt,
			contacts: (this.stmts.countContacts.get() as { cnt: number }).cnt,
			messages: (this.stmts.countMessages.get() as { cnt: number }).cnt,
			groups: (this.stmts.countGroups.get() as { cnt: number }).cnt
		}
	}

	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onHistory = ({ chats, contacts, messages }: BaileysEventMap['messaging-history.set']) => {
			if (this.closed) {
				return
			}

			const tx = this.db.transaction(() => {
				for (const chat of chats) this.upsertChat(chat)
				for (const contact of contacts) this.upsertContact(contact)
				const touchedJids = new Set<string>()
				for (let i = messages.length - 1; i >= 0; i--) {
					const msg = messages[i]
					if (!msg) continue
					const jid = this.upsertMessageInternal(msg, false)
					if (jid) touchedJids.add(jid)
				}

				for (const jid of touchedJids) {
					this.stmts.pruneChatMessages.run(jid, jid, this.maxMessagesPerChat)
				}
			})
			tx()
		}

		const onChatsUpsert = (chats: BaileysEventMap['chats.upsert']) => {
			for (const chat of chats) this.upsertChat(chat)
		}

		const onChatsUpdate = (updates: BaileysEventMap['chats.update']) => {
			for (const update of updates) this.upsertChat(update)
		}

		const onChatsDelete = (jids: BaileysEventMap['chats.delete']) => {
			if (this.closed) {
				return
			}

			for (const jid of jids) {
				const normalized = jidNormalizedUser(jid) || jid
				this.stmts.deleteChat.run(normalized)
				this.stmts.deleteChatMessages.run(normalized)
			}
		}

		const onContactsUpsert = (contacts: BaileysEventMap['contacts.upsert']) => {
			for (const contact of contacts) this.upsertContact(contact)
		}

		const onContactsUpdate = (updates: BaileysEventMap['contacts.update']) => {
			for (const update of updates) this.upsertContact(update)
		}

		const onMessagesUpsert = ({ messages }: BaileysEventMap['messages.upsert']) => {
			for (const msg of messages) this.upsertMessage(msg)
		}

		const onMessagesUpdate = (updates: BaileysEventMap['messages.update']) => {
			for (const { key, update } of updates) {
				if (!key.remoteJid || !key.id) {
					continue
				}

				const existing = this.loadMessage(key.remoteJid, key.id)
				if (existing) {
					this.upsertMessage({ ...existing, ...update, key: existing.key })
				}
			}
		}

		const onMessagesDelete = (item: BaileysEventMap['messages.delete']) => {
			if (this.closed) {
				return
			}

			if ('all' in item && item.all) {
				this.stmts.deleteChatMessages.run(jidNormalizedUser(item.jid) || item.jid)
				return
			}

			if ('keys' in item) {
				for (const key of item.keys) {
					if (key.remoteJid && key.id) {
						this.stmts.deleteMessage.run(jidNormalizedUser(key.remoteJid) || key.remoteJid, key.id)
					}
				}
			}
		}

		const onGroupsUpsert = (groups: BaileysEventMap['groups.upsert']) => {
			for (const group of groups) this.upsertGroupMetadata(group)
		}

		const onGroupsUpdate = (updates: BaileysEventMap['groups.update']) => {
			for (const update of updates) this.upsertGroupMetadata(update)
		}

		const onGroupParticipantsUpdate = ({ id, participants, action }: BaileysEventMap['group-participants.update']) => {
			if (this.closed) {
				return
			}

			const groupId = jidNormalizedUser(id) || id
			const row = this.stmts.selectGroup.get(groupId) as { data: string } | undefined
			if (!row) {
				return
			}

			const meta = JSON.parse(row.data, BufferJSON.reviver) as GroupMetadata
			const affectedIds = new Set(participants.map(p => jidNormalizedUser(p.id) || p.id))
			let nextParticipants = (meta.participants ?? []).slice()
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

			const updated: GroupMetadata = { ...meta, id: groupId, participants: nextParticipants }
			this.stmts.upsertGroup.run(groupId, JSON.stringify(updated, BufferJSON.replacer))
		}

		ev.on('messaging-history.set', onHistory)
		ev.on('chats.upsert', onChatsUpsert)
		ev.on('chats.update', onChatsUpdate)
		ev.on('chats.delete', onChatsDelete)
		ev.on('contacts.upsert', onContactsUpsert)
		ev.on('contacts.update', onContactsUpdate)
		ev.on('messages.upsert', onMessagesUpsert)
		ev.on('messages.update', onMessagesUpdate)
		ev.on('messages.delete', onMessagesDelete)
		ev.on('groups.upsert', onGroupsUpsert)
		ev.on('groups.update', onGroupsUpdate)
		ev.on('group-participants.update', onGroupParticipantsUpdate)

		return () => {
			ev.off('messaging-history.set', onHistory)
			ev.off('chats.upsert', onChatsUpsert)
			ev.off('chats.update', onChatsUpdate)
			ev.off('chats.delete', onChatsDelete)
			ev.off('contacts.upsert', onContactsUpsert)
			ev.off('contacts.update', onContactsUpdate)
			ev.off('messages.upsert', onMessagesUpsert)
			ev.off('messages.update', onMessagesUpdate)
			ev.off('messages.delete', onMessagesDelete)
			ev.off('groups.upsert', onGroupsUpsert)
			ev.off('groups.update', onGroupsUpdate)
			ev.off('group-participants.update', onGroupParticipantsUpdate)
		}
	}

	close(): void {
		if (this.closed) {
			return
		}

		this.closed = true
		if (this.ownsDb) {
			this.db.close()
		}
	}
}

export const createWiersectSqliteStore = async (options: WiersectSqliteStoreOptions): Promise<WiersectSqliteStore> => {
	if (options.database) {
		return new WiersectSqliteStore(options.database, false, options.maxMessagesPerChat)
	}

	if (options.dbPath !== ':memory:') {
		mkdirSync(dirname(options.dbPath), { recursive: true })
	}

	const Database = await loadBetterSqlite3()
	const db = new Database(options.dbPath)
	return new WiersectSqliteStore(db, true, options.maxMessagesPerChat)
}
