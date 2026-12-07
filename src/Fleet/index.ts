import { Boom } from '@hapi/boom'
import { EventEmitter } from 'node:events'
import { type ConnectedWiersectClient, connectWiersect, type WiersectConnectConfig } from '../Client'
import type { SerializedMessage } from '../Serializer'
import type {
	AnyMessageContent,
	BaileysEventMap,
	MiscMessageGenerationOptions,
	SocketStatus,
	WAMessage
} from '../Types'
import { jidNormalizedUser } from '../WABinary'

export type FleetBotSummary = {
	botId: string
	status: SocketStatus
	user: { id?: string; name?: string; lid?: string } | undefined
	queueSize: number
	weight: number
	tags: string[]
	sessionBackend: ConnectedWiersectClient['sessionBackend']
}

export type FleetBotAttachOptions = {
	/** Relative traffic weight for `'weighted'` routing (default: `1`) */
	weight?: number
	/** Optional routing tags for multi-tenant grouping */
	tags?: string[]
}

export type FleetDispatchStrategy = 'round-robin' | 'least-busy' | 'sticky-jid' | 'weighted'

export type FleetDispatchOptions = {
	/** Routing strategy across active bots (default: `'round-robin'`) */
	strategy?: FleetDispatchStrategy
	/** Pin delivery to a specific botId first */
	preferredBotId?: string
	/** Restrict candidate bots to those carrying this tag */
	tag?: string
	/** Automatically fail over to the next bot if delivery throws (default: true) */
	failover?: boolean
	/** Forwarded `sendMessage` options */
	options?: MiscMessageGenerationOptions
}

type ManagedBotEntry = {
	botId: string
	client: ConnectedWiersectClient
	weight: number
	tags: string[]
	unbind: () => void
}

const fnv1aHash = (input: string): number => {
	let hash = 0x811c9dc5
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i)
		hash = Math.imul(hash, 0x01000193)
	}

	return hash >>> 0
}

/**
 * Multi-account WhatsApp fleet / cluster orchestrator for `@wiersect/wacore`.
 * Manages multiple named bot instances with an aggregated event bus, `'round-robin'`,
 * `'least-busy'`, `'sticky-jid'` consistent-hash affinity, `'weighted'` warm-up routing,
 * tag filtering, and automatic failover.
 */
export class WiersectFleet extends EventEmitter {
	private readonly bots = new Map<string, ManagedBotEntry>()
	private rrCursor = 0
	private weightedCursor = 0

	get size(): number {
		return this.bots.size
	}

	has(botId: string): boolean {
		return this.bots.has(botId)
	}

	get(botId: string): ConnectedWiersectClient | undefined {
		return this.bots.get(botId)?.client
	}

	list(): FleetBotSummary[] {
		return Array.from(this.bots.values()).map(({ botId, client, weight, tags }) => ({
			botId,
			status: client.status,
			user: client.user,
			queueSize: client.sendQueue.size,
			weight,
			tags: [...tags],
			sessionBackend: client.sessionBackend
		}))
	}

	getFleetHealth() {
		const bots = this.list()
		const totalQueued = bots.reduce((acc, b) => acc + b.queueSize, 0)
		return {
			totalBots: bots.length,
			totalQueued,
			bots
		}
	}

	/**
	 * Attaches an already created `ConnectedWiersectClient` under `botId` and forwards its events
	 * onto the unified fleet bus (`'message'`, `'connection.update'`, `'call'`).
	 */
	attach(botId: string, client: ConnectedWiersectClient, opts: FleetBotAttachOptions = {}): this {
		if (this.bots.has(botId)) {
			throw new Boom(`Fleet already contains a bot with id "${botId}"`, { statusCode: 409 })
		}

		const weight = Math.max(1, Math.floor(opts.weight ?? 1))
		const tags = opts.tags ? [...opts.tags] : []

		const offMessage = client.onMessage((message: SerializedMessage) => {
			this.emit('message', { botId, client, message })
		})

		const onConnection = (update: BaileysEventMap['connection.update']) => {
			this.emit('connection.update', { botId, client, update })
		}

		const onCall = (calls: BaileysEventMap['call']) => {
			this.emit('call', { botId, client, calls })
		}

		client.ev.on('connection.update', onConnection)
		client.ev.on('call', onCall)

		const unbind = () => {
			offMessage()
			client.ev.off('connection.update', onConnection)
			client.ev.off('call', onCall)
		}

		this.bots.set(botId, { botId, client, weight, tags, unbind })
		this.emit('bot.added', { botId, client })
		return this
	}

	/**
	 * Spawns a new `ConnectedWiersectClient` using `connectWiersect` and registers it in the fleet.
	 */
	async spawn(
		botId: string,
		config: WiersectConnectConfig = {},
		opts?: FleetBotAttachOptions
	): Promise<ConnectedWiersectClient> {
		if (this.bots.has(botId)) {
			throw new Boom(`Fleet already contains a bot with id "${botId}"`, { statusCode: 409 })
		}

		const client = await connectWiersect(config)
		this.attach(botId, client, opts)
		return client
	}

	async stop(botId: string): Promise<boolean> {
		const entry = this.bots.get(botId)
		if (!entry) {
			return false
		}

		this.bots.delete(botId)
		entry.unbind()
		await entry.client.end(undefined)
		await entry.client.closeSession()
		this.emit('bot.removed', { botId })
		return true
	}

	async stopAll(): Promise<void> {
		const ids = Array.from(this.bots.keys())
		await Promise.all(ids.map(id => this.stop(id)))
	}

	private getOrderedCandidates(jid: string, options: FleetDispatchOptions): ManagedBotEntry[] {
		const all = Array.from(this.bots.values())
		const entries = options.tag ? all.filter(e => e.tags.includes(options.tag!)) : all
		if (entries.length === 0) {
			return []
		}

		if (options.preferredBotId) {
			const preferred = entries.find(e => e.botId === options.preferredBotId)
			if (preferred) {
				const others = entries.filter(e => e.botId !== options.preferredBotId)
				return [preferred, ...others]
			}
		}

		const strategy = options.strategy ?? 'round-robin'
		if (strategy === 'least-busy') {
			return [...entries].sort((a, b) => a.client.sendQueue.size - b.client.sendQueue.size)
		}

		if (strategy === 'sticky-jid') {
			const normalized = jidNormalizedUser(jid) || jid
			const start = fnv1aHash(normalized) % entries.length
			return [...entries.slice(start), ...entries.slice(0, start)]
		}

		if (strategy === 'weighted') {
			const weightedRing: ManagedBotEntry[] = []
			for (const entry of entries) {
				for (let w = 0; w < entry.weight; w++) {
					weightedRing.push(entry)
				}
			}

			const pick = weightedRing[this.weightedCursor % weightedRing.length]!
			this.weightedCursor = (this.weightedCursor + 1) % weightedRing.length
			return [pick, ...entries.filter(e => e.botId !== pick.botId)]
		}

		const start = this.rrCursor % entries.length
		this.rrCursor = (this.rrCursor + 1) % entries.length
		return [...entries.slice(start), ...entries.slice(0, start)]
	}

	/**
	 * Dispatches an outgoing message across the fleet using the selected routing strategy,
	 * automatically failing over to the next worker bot on error when `failover !== false`.
	 */
	async dispatchSend(
		jid: string,
		content: AnyMessageContent,
		opts: FleetDispatchOptions = {}
	): Promise<{ botId: string; message: WAMessage | undefined }> {
		const candidates = this.getOrderedCandidates(jid, opts)
		if (candidates.length === 0) {
			throw new Boom('No matching bots registered in WiersectFleet', { statusCode: 503 })
		}

		const failover = opts.failover !== false
		let lastError: unknown

		for (let i = 0; i < candidates.length; i++) {
			const candidate = candidates[i]!
			try {
				const message = await candidate.client.sendMessage(jid, content, opts.options)
				return {
					botId: candidate.botId,
					message
				}
			} catch (error) {
				lastError = error
				if (!failover) {
					throw error
				}
			}
		}

		throw lastError instanceof Error
			? lastError
			: new Boom('All bots in WiersectFleet failed to send message', { statusCode: 502, data: lastError })
	}
}

export const createWiersectFleet = (): WiersectFleet => new WiersectFleet()
