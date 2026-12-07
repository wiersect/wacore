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

export type FleetBotSummary = {
	botId: string
	status: SocketStatus
	user: { id?: string; name?: string; lid?: string } | undefined
	queueSize: number
	sessionBackend: ConnectedWiersectClient['sessionBackend']
}

export type FleetDispatchStrategy = 'round-robin' | 'least-busy'

export type FleetDispatchOptions = {
	/** Routing strategy across active bots (default: `'round-robin'`) */
	strategy?: FleetDispatchStrategy
	/** Pin delivery to a specific botId first */
	preferredBotId?: string
	/** Automatically fail over to the next bot if delivery throws (default: true) */
	failover?: boolean
	/** Forwarded `sendMessage` options */
	options?: MiscMessageGenerationOptions
}

type ManagedBotEntry = {
	botId: string
	client: ConnectedWiersectClient
	unbind: () => void
}

/**
 * Multi-account WhatsApp fleet / cluster orchestrator for `@wiersect/wacore`.
 * Manages multiple named bot instances with an aggregated event bus, round-robin or least-busy
 * outbound load balancing, and automatic failover.
 */
export class WiersectFleet extends EventEmitter {
	private readonly bots = new Map<string, ManagedBotEntry>()
	private rrCursor = 0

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
		return Array.from(this.bots.values()).map(({ botId, client }) => ({
			botId,
			status: client.status,
			user: client.user,
			queueSize: client.sendQueue.size,
			sessionBackend: client.sessionBackend
		}))
	}

	/**
	 * Attaches an already created `ConnectedWiersectClient` under `botId` and forwards its events
	 * onto the unified fleet bus (`'message'`, `'connection.update'`, `'call'`).
	 */
	attach(botId: string, client: ConnectedWiersectClient): this {
		if (this.bots.has(botId)) {
			throw new Boom(`Fleet already contains a bot with id "${botId}"`, { statusCode: 409 })
		}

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

		this.bots.set(botId, { botId, client, unbind })
		this.emit('bot.added', { botId, client })
		return this
	}

	/**
	 * Spawns a new `ConnectedWiersectClient` using `connectWiersect` and registers it in the fleet.
	 */
	async spawn(botId: string, config: WiersectConnectConfig = {}): Promise<ConnectedWiersectClient> {
		if (this.bots.has(botId)) {
			throw new Boom(`Fleet already contains a bot with id "${botId}"`, { statusCode: 409 })
		}

		const client = await connectWiersect(config)
		this.attach(botId, client)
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

	private getOrderedCandidates(options: FleetDispatchOptions): ManagedBotEntry[] {
		const entries = Array.from(this.bots.values())
		if (entries.length === 0) {
			return []
		}

		if (options.preferredBotId) {
			const preferred = this.bots.get(options.preferredBotId)
			if (preferred) {
				const others = entries.filter(e => e.botId !== options.preferredBotId)
				return [preferred, ...others]
			}
		}

		const strategy = options.strategy ?? 'round-robin'
		if (strategy === 'least-busy') {
			return [...entries].sort((a, b) => a.client.sendQueue.size - b.client.sendQueue.size)
		}

		const start = this.rrCursor % entries.length
		this.rrCursor = (this.rrCursor + 1) % entries.length
		return [...entries.slice(start), ...entries.slice(0, start)]
	}

	/**
	 * Dispatches an outgoing message across the fleet using round-robin or least-busy routing,
	 * automatically failing over to the next worker bot on error when `failover !== false`.
	 */
	async dispatchSend(
		jid: string,
		content: AnyMessageContent,
		opts: FleetDispatchOptions = {}
	): Promise<{ botId: string; message: WAMessage | undefined }> {
		const candidates = this.getOrderedCandidates(opts)
		if (candidates.length === 0) {
			throw new Boom('No bots registered in WiersectFleet', { statusCode: 503 })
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
