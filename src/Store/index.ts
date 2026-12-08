import { randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import { dirname } from 'path'
import type { proto } from 'protococktail'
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

export type WiersectStoreOptions = {
	/** Maximum number of messages retained per chat before oldest entries are evicted (default: 250) */
	maxMessagesPerChat?: number
	/** Optional JSON file path used by `writeToFile` / `readFromFile` / `startAutoSave` */
	filePath?: string
	/** Optional auto-save interval in milliseconds (only active if `filePath` is set and interval > 0) */
	autoSaveIntervalMs?: number
}

export type SerializedWiersectStore = {
	chats: Record<string, Partial<Chat>>
	contacts: Record<string, Contact>
	messages: Record<string, WAMessage[]>
	groupMetadata: Record<string, GroupMetadata>
}

/**
 * Lightweight, bounded in-memory store with atomic JSON persistence for `@wiersect/wacore`.
 * Plugs directly into `getMessage` and `cachedGroupMetadata` to eliminate retry decryption failures
 * and redundant group metadata queries.
 */
export class WiersectMemoryStore {
	readonly chats = new Map<string, Partial<Chat>>()
	readonly contacts = new Map<string, Contact>()
	readonly messages = new Map<string, Map<string, WAMessage>>()
	readonly groupMetadata = new Map<string, GroupMetadata>()

	readonly maxMessagesPerChat: number
	private filePath?: string
	private autoSaveTimer?: ReturnType<typeof setInterval>
	private writeChain: Promise<void> = Promise.resolve()

	constructor(options: WiersectStoreOptions = {}) {
		this.maxMessagesPerChat = Math.max(10, options.maxMessagesPerChat ?? 250)
		this.filePath = options.filePath
		if (options.filePath && options.autoSaveIntervalMs && options.autoSaveIntervalMs > 0) {
			this.startAutoSave(options.filePath, options.autoSaveIntervalMs)
		}
	}

	private upsertChat(chat: Partial<Chat> & { id?: string | null }): void {
		if (!chat.id) {
			return
		}

		const id = jidNormalizedUser(chat.id)
		const existing = this.chats.get(id)
		this.chats.set(id, { ...existing, ...chat, id })
	}

	private upsertContact(contact: Partial<Contact> & { id?: string | null }): void {
		if (!contact.id) {
			return
		}

		const id = jidNormalizedUser(contact.id)
		const existing = this.contacts.get(id)
		this.contacts.set(id, { ...existing, ...contact, id })
	}

	upsertMessage(msg: WAMessage): void {
		const rawJid = msg.key?.remoteJid
		const id = msg.key?.id
		if (!rawJid || !id) {
			return
		}

		const jid = jidNormalizedUser(rawJid)
		let chatMessages = this.messages.get(jid)
		if (!chatMessages) {
			chatMessages = new Map<string, WAMessage>()
			this.messages.set(jid, chatMessages)
		}

		// Delete before set so updated messages refresh insertion order
		if (chatMessages.has(id)) {
			chatMessages.delete(id)
		}

		chatMessages.set(id, msg)

		while (chatMessages.size > this.maxMessagesPerChat) {
			const oldestKey = chatMessages.keys().next().value
			if (oldestKey === undefined) {
				break
			}

			chatMessages.delete(oldestKey)
		}
	}

	loadMessage(jid: string, id: string): WAMessage | undefined {
		const normalized = jidNormalizedUser(jid)
		return this.messages.get(normalized)?.get(id)
	}

	/**
	 * Compatible with `SocketConfig.getMessage` for Signal retry decryption.
	 */
	getMessage = async (key: WAMessageKey): Promise<proto.IMessage | undefined> => {
		if (!key.remoteJid || !key.id) {
			return undefined
		}

		const stored = this.loadMessage(key.remoteJid, key.id)
		return stored?.message ?? undefined
	}

	/**
	 * Compatible with `SocketConfig.cachedGroupMetadata`.
	 */
	cachedGroupMetadata = async (jid: string): Promise<GroupMetadata | undefined> => {
		return this.groupMetadata.get(jidNormalizedUser(jid))
	}

	/**
	 * Binds the store to a socket's event emitter and returns an `unbind()` cleanup callback.
	 */
	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onHistory = ({ chats, contacts, messages }: BaileysEventMap['messaging-history.set']) => {
			for (const chat of chats) this.upsertChat(chat)
			for (const contact of contacts) this.upsertContact(contact)
			for (let i = messages.length - 1; i >= 0; i--) {
				const msg = messages[i]
				if (msg) this.upsertMessage(msg)
			}
		}

		const onChatsUpsert = (chats: BaileysEventMap['chats.upsert']) => {
			for (const chat of chats) this.upsertChat(chat)
		}

		const onChatsUpdate = (updates: BaileysEventMap['chats.update']) => {
			for (const update of updates) this.upsertChat(update)
		}

		const onChatsDelete = (deletions: BaileysEventMap['chats.delete']) => {
			for (const id of deletions) {
				const normalized = jidNormalizedUser(id)
				this.chats.delete(normalized)
				this.messages.delete(normalized)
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
				if (!key.remoteJid || !key.id) continue
				const existing = this.loadMessage(key.remoteJid, key.id)
				if (existing) {
					this.upsertMessage({ ...existing, ...update, key: { ...existing.key, ...key } })
				}
			}
		}

		const onMessagesDelete = (item: BaileysEventMap['messages.delete']) => {
			if ('all' in item) {
				this.messages.delete(jidNormalizedUser(item.jid))
			} else {
				for (const key of item.keys) {
					if (!key.remoteJid || !key.id) continue
					this.messages.get(jidNormalizedUser(key.remoteJid))?.delete(key.id)
				}
			}
		}

		const onGroupsUpsert = (groups: BaileysEventMap['groups.upsert']) => {
			for (const group of groups) {
				this.groupMetadata.set(jidNormalizedUser(group.id), group)
			}
		}

		const onGroupsUpdate = (updates: BaileysEventMap['groups.update']) => {
			for (const update of updates) {
				if (!update.id) continue
				const id = jidNormalizedUser(update.id)
				const existing = this.groupMetadata.get(id)
				if (existing) {
					this.groupMetadata.set(id, { ...existing, ...update, id })
				}
			}
		}

		const onGroupParticipantsUpdate = ({ id, participants, action }: BaileysEventMap['group-participants.update']) => {
			const groupId = jidNormalizedUser(id)
			const meta = this.groupMetadata.get(groupId)
			if (!meta) return

			const affectedIds = new Set(participants.map(p => jidNormalizedUser(p.id)))
			let nextParticipants = meta.participants.slice()
			if (action === 'add') {
				const existingIds = new Set(nextParticipants.map(p => jidNormalizedUser(p.id)))
				for (const participant of participants) {
					const normalizedId = jidNormalizedUser(participant.id)
					if (!existingIds.has(normalizedId)) {
						existingIds.add(normalizedId)
						nextParticipants.push({ ...participant })
					}
				}
			} else if (action === 'remove') {
				nextParticipants = nextParticipants.filter(p => !affectedIds.has(jidNormalizedUser(p.id)))
			} else if (action === 'promote' || action === 'demote') {
				const adminRole = action === 'promote' ? 'admin' : null
				nextParticipants = nextParticipants.map(participant =>
					affectedIds.has(jidNormalizedUser(participant.id)) ? { ...participant, admin: adminRole } : participant
				)
			}

			this.groupMetadata.set(groupId, { ...meta, participants: nextParticipants })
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

	toJSON(): SerializedWiersectStore {
		const messagesObj: Record<string, WAMessage[]> = {}
		for (const [jid, map] of this.messages.entries()) {
			messagesObj[jid] = [...map.values()]
		}

		return {
			chats: Object.fromEntries(this.chats.entries()),
			contacts: Object.fromEntries(this.contacts.entries()),
			messages: messagesObj,
			groupMetadata: Object.fromEntries(this.groupMetadata.entries())
		}
	}

	fromJSON(data: Partial<SerializedWiersectStore>): void {
		if (data.chats) {
			for (const chat of Object.values(data.chats)) {
				this.upsertChat(chat)
			}
		}

		if (data.contacts) {
			for (const contact of Object.values(data.contacts)) {
				this.upsertContact(contact)
			}
		}

		if (data.messages) {
			for (const list of Object.values(data.messages)) {
				for (const msg of list) {
					this.upsertMessage(msg)
				}
			}
		}

		if (data.groupMetadata) {
			for (const [jid, meta] of Object.entries(data.groupMetadata)) {
				this.groupMetadata.set(jidNormalizedUser(jid), meta)
			}
		}
	}

	/**
	 * Atomically persists the store to a JSON file using a temporary file + rename.
	 */
	async writeToFile(targetPath = this.filePath): Promise<void> {
		if (!targetPath) {
			throw new Error('No filePath provided for WiersectMemoryStore.writeToFile')
		}

		const runWrite = async () => {
			await fs.mkdir(dirname(targetPath), { recursive: true })
			const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${randomBytes(6).toString('hex')}`
			const serialized = JSON.stringify(this.toJSON(), BufferJSON.replacer)
			try {
				await fs.writeFile(tmpPath, serialized, 'utf-8')
				await fs.rename(tmpPath, targetPath)
			} catch (error) {
				await fs.unlink(tmpPath).catch(() => {})
				throw error
			}
		}

		this.writeChain = this.writeChain.then(runWrite, runWrite)
		await this.writeChain
	}

	/**
	 * Loads persisted store state from disk. Returns `false` if the file does not exist yet.
	 */
	async readFromFile(targetPath = this.filePath): Promise<boolean> {
		if (!targetPath) {
			throw new Error('No filePath provided for WiersectMemoryStore.readFromFile')
		}

		try {
			const raw = await fs.readFile(targetPath, 'utf-8')
			const parsed = JSON.parse(raw, BufferJSON.reviver) as Partial<SerializedWiersectStore>
			this.fromJSON(parsed)
			return true
		} catch (error: any) {
			if (error?.code === 'ENOENT') {
				return false
			}

			throw error
		}
	}

	startAutoSave(targetPath = this.filePath, intervalMs = 10_000): void {
		if (!targetPath || intervalMs <= 0) {
			return
		}

		this.filePath = targetPath
		this.stopAutoSave()
		this.autoSaveTimer = setInterval(() => {
			void this.writeToFile(targetPath).catch(() => {})
		}, intervalMs)
		this.autoSaveTimer.unref?.()
	}

	stopAutoSave(): void {
		if (this.autoSaveTimer) {
			clearInterval(this.autoSaveTimer)
			this.autoSaveTimer = undefined
		}
	}

	close(): void {
		this.stopAutoSave()
	}

	clear(): void {
		this.chats.clear()
		this.contacts.clear()
		this.messages.clear()
		this.groupMetadata.clear()
	}
}

export const createWiersectStore = (options?: WiersectStoreOptions): WiersectMemoryStore =>
	new WiersectMemoryStore(options)

export * from './sqlite-kv'
export * from './sqlite-store'
