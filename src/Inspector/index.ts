import { Boom } from '@hapi/boom'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../Branding'
import { extractMessageText } from '../Serializer'
import type { AnyMessageContent, BaileysEventEmitter, BaileysEventMap, WAMessage } from '../Types'

export type InspectorEventKind =
	'connection' | 'message.in' | 'message.out' | 'message.blocked' | 'call' | 'outbox' | 'circuit' | 'error' | 'custom'

export type InspectorEntry = {
	seq: number
	timestamp: number
	kind: InspectorEventKind
	summary: string
	jid?: string
	metadata?: Record<string, unknown>
}

export type FirewallGuardDecision = boolean | { allowed: boolean; reason?: string }

export type OutboundFirewallGuard = (ctx: {
	jid: string
	content: AnyMessageContent
}) => FirewallGuardDecision | Promise<FirewallGuardDecision>

export type InboundFirewallGuard = (msg: WAMessage) => FirewallGuardDecision | Promise<FirewallGuardDecision>

export type WiersectInspectorOptions = {
	/** Maximum entries retained in the circular ring buffer (default: `500`) */
	maxEntries?: number
	/** Automatically redact secret/token/password fields in recorded metadata (default: `true`) */
	redactSecrets?: boolean
}

const SENSITIVE_KEY_REGEX =
	/passphrase|password|secret|token|apikey|api_key|authorization|auth|enckey|mackey|privatekey/i

const redactValue = (value: unknown, depth: number): unknown => {
	if (depth > 5) {
		return '[TRUNCATED]'
	}

	if (value === null || value === undefined) {
		return value
	}

	if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
		return `[Binary ${value.byteLength}B]`
	}

	if (typeof value === 'string') {
		return value.length > 512 ? `${value.slice(0, 512)}...` : value
	}

	if (typeof value !== 'object') {
		return value
	}

	if (Array.isArray(value)) {
		return value.slice(0, 32).map(item => redactValue(item, depth + 1))
	}

	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
		out[k] = SENSITIVE_KEY_REGEX.test(k) ? '[REDACTED]' : redactValue(v, depth + 1)
	}

	return out
}

/**
 * Recursively clones an object while redacting secret/token/passphrase properties
 * and truncating oversized strings or binary payloads.
 */
export const redactSensitiveData = <T extends Record<string, unknown>>(input: T): Record<string, unknown> => {
	return redactValue(input, 0) as Record<string, unknown>
}

const normalizeGuardDecision = (decision: FirewallGuardDecision): { allowed: boolean; reason?: string } => {
	return typeof decision === 'boolean' ? { allowed: decision } : decision
}

/**
 * Blackbox flight recorder, outbound/inbound policy firewall, and diagnostic bundle exporter
 * for `@wiersect/wacore`.
 */
export class WiersectInspector {
	private readonly maxEntries: number
	private readonly redactSecrets: boolean
	private readonly startedAt = Date.now()
	private readonly buffer: InspectorEntry[] = []
	private readonly outboundGuards = new Map<string, OutboundFirewallGuard>()
	private readonly inboundGuards = new Map<string, InboundFirewallGuard>()
	private seq = 0

	constructor(options: WiersectInspectorOptions = {}) {
		this.maxEntries = Math.max(10, options.maxEntries ?? 500)
		this.redactSecrets = options.redactSecrets !== false
	}

	record(
		kind: InspectorEventKind,
		summary: string,
		opts: { jid?: string; metadata?: Record<string, unknown> } = {}
	): InspectorEntry {
		const entry: InspectorEntry = {
			seq: ++this.seq,
			timestamp: Date.now(),
			kind,
			summary,
			...(opts.jid ? { jid: opts.jid } : {}),
			...(opts.metadata
				? { metadata: this.redactSecrets ? redactSensitiveData(opts.metadata) : { ...opts.metadata } }
				: {})
		}

		this.buffer.push(entry)
		while (this.buffer.length > this.maxEntries) {
			this.buffer.shift()
		}

		return entry
	}

	addOutboundGuard(name: string, guard: OutboundFirewallGuard): () => void {
		this.outboundGuards.set(name, guard)
		return () => {
			this.outboundGuards.delete(name)
		}
	}

	addInboundGuard(name: string, guard: InboundFirewallGuard): () => void {
		this.inboundGuards.set(name, guard)
		return () => {
			this.inboundGuards.delete(name)
		}
	}

	async evaluateOutbound(ctx: { jid: string; content: AnyMessageContent }): Promise<void> {
		for (const [name, guard] of this.outboundGuards.entries()) {
			const decision = normalizeGuardDecision(await guard(ctx))
			if (!decision.allowed) {
				const reason = decision.reason ?? 'Policy rejected outbound message'
				this.record('message.blocked', `Outbound blocked by "${name}": ${reason}`, {
					jid: ctx.jid,
					metadata: { guard: name, reason }
				})
				throw new Boom(`Blocked by inspector guard "${name}": ${reason}`, { statusCode: 403 })
			}
		}

		this.record('message.out', 'Outbound message dispatched', {
			jid: ctx.jid,
			metadata: { keys: Object.keys(ctx.content) }
		})
	}

	async evaluateInbound(msg: WAMessage): Promise<boolean> {
		for (const [name, guard] of this.inboundGuards.entries()) {
			const decision = normalizeGuardDecision(await guard(msg))
			if (!decision.allowed) {
				this.record('message.blocked', `Inbound blocked by "${name}"`, {
					jid: msg.key?.remoteJid ?? undefined,
					metadata: { guard: name, reason: decision.reason ?? 'Policy rejected inbound message', id: msg.key?.id }
				})
				return false
			}
		}

		return true
	}

	getEntries(filter: { kind?: InspectorEventKind; limit?: number; sinceSeq?: number } = {}): InspectorEntry[] {
		let items = this.buffer
		if (filter.kind) {
			items = items.filter(e => e.kind === filter.kind)
		}

		if (filter.sinceSeq !== undefined) {
			items = items.filter(e => e.seq > filter.sinceSeq!)
		}

		if (filter.limit !== undefined && filter.limit > 0) {
			return items.slice(-filter.limit)
		}

		return [...items]
	}

	clear(): void {
		this.buffer.splice(0, this.buffer.length)
	}

	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onConnection = (update: BaileysEventMap['connection.update']) => {
			this.record('connection', `Connection update: ${update.connection ?? 'state'}`, {
				metadata: {
					connection: update.connection,
					hasQr: Boolean(update.qr),
					isNewLogin: update.isNewLogin,
					receivedPendingNotifications: update.receivedPendingNotifications
				}
			})
		}

		const onUpsert = ({ type, messages }: BaileysEventMap['messages.upsert']) => {
			for (const msg of messages) {
				const text = extractMessageText(msg.message)
				this.record('message.in', `Incoming (${type}) message`, {
					jid: msg.key?.remoteJid ?? undefined,
					metadata: {
						id: msg.key?.id,
						fromMe: Boolean(msg.key?.fromMe),
						textLength: text.length
					}
				})
			}
		}

		const onCall = (calls: BaileysEventMap['call']) => {
			for (const call of calls) {
				this.record('call', `Call event (${call.status})`, {
					jid: call.from,
					metadata: { callId: call.id, status: call.status, isVideo: Boolean(call.isVideo) }
				})
			}
		}

		ev.on('connection.update', onConnection)
		ev.on('messages.upsert', onUpsert)
		ev.on('call', onCall)

		return () => {
			ev.off('connection.update', onConnection)
			ev.off('messages.upsert', onUpsert)
			ev.off('call', onCall)
		}
	}

	exportDiagnosticBundle(extra: Record<string, unknown> = {}) {
		const countsByKind: Record<string, number> = {}
		for (const entry of this.buffer) {
			countsByKind[entry.kind] = (countsByKind[entry.kind] ?? 0) + 1
		}

		const mem = process.memoryUsage()
		return {
			engine: WIERSECT_NAME,
			version: WIERSECT_VERSION,
			generatedAt: new Date().toISOString(),
			uptimeSec: Number(((Date.now() - this.startedAt) / 1000).toFixed(2)),
			memory: {
				rss: mem.rss,
				heapTotal: mem.heapTotal,
				heapUsed: mem.heapUsed,
				external: mem.external
			},
			countsByKind,
			outboundGuards: Array.from(this.outboundGuards.keys()),
			inboundGuards: Array.from(this.inboundGuards.keys()),
			extra: this.redactSecrets ? redactSensitiveData(extra) : extra,
			recentEntries: [...this.buffer]
		}
	}
}

export const createWiersectInspector = (options?: WiersectInspectorOptions): WiersectInspector =>
	new WiersectInspector(options)
