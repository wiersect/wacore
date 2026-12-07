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

const SENSITIVE_EXACT_WORDS = new Set([
	'passphrase',
	'password',
	'passwd',
	'pwd',
	'secret',
	'secrets',
	'apikey',
	'authorization',
	'auth',
	'enckey',
	'mackey',
	'privatekey',
	'private',
	'cookie',
	'cookies',
	'bearer',
	'credential',
	'credentials',
	'creds',
	'jwt'
])

const METRIC_SUFFIX_WORDS = new Set(['count', 'length', 'size', 'limit', 'max', 'min', 'total', 'used', 'remaining'])

const KEY_PREFIX_WORDS = new Set([
	'api',
	'enc',
	'mac',
	'noise',
	'identity',
	'pre',
	'ephemeral',
	'private',
	'secret',
	'signing',
	'session',
	'master',
	'encryption',
	'cipher',
	'media',
	'app'
])

const SENSITIVE_JOINED_KEYS = new Set([
	'apikey',
	'enckey',
	'mackey',
	'privatekey',
	'pairingcode',
	'noisekey',
	'signedidentitykey',
	'signedprekey',
	'pairingephemeralkeypair'
])

const splitKeyWords = (key: string): string[] =>
	key
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)

const isSensitiveKey = (key: string): boolean => {
	const words = splitKeyWords(key)
	if (words.length === 0) {
		return false
	}

	if (SENSITIVE_JOINED_KEYS.has(words.join(''))) {
		return true
	}

	const hasMetricWord = words.some(w => METRIC_SUFFIX_WORDS.has(w))
	for (let i = 0; i < words.length; i++) {
		const word = words[i]!
		if (SENSITIVE_EXACT_WORDS.has(word)) {
			return true
		}

		if (word === 'token' && !hasMetricWord) {
			return true
		}

		if (word === 'key' && i > 0 && KEY_PREFIX_WORDS.has(words[i - 1]!)) {
			return true
		}

		if (word === 'code' && i > 0 && words[i - 1] === 'pairing') {
			return true
		}
	}

	return false
}

const truncateString = (value: string): string => (value.length > 512 ? `${value.slice(0, 512)}...` : value)

const redactError = (value: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> => {
	const errObj: Record<string, unknown> = {
		name: value.name,
		message: truncateString(value.message)
	}
	if (value.stack) {
		errObj.stack = truncateString(value.stack)
	}

	if ('cause' in value && value.cause !== undefined) {
		errObj.cause = redactValue(value.cause, depth + 1, seen)
	}

	for (const [k, v] of Object.entries(value)) {
		errObj[k] = isSensitiveKey(k) ? '[REDACTED]' : redactValue(v, depth + 1, seen)
	}

	return errObj
}

const redactMap = (value: Map<unknown, unknown>, depth: number, seen: WeakSet<object>): Record<string, unknown> => {
	const entries: [unknown, unknown][] = []
	let count = 0
	for (const [k, v] of value.entries()) {
		if (count >= 32) {
			break
		}

		const redactedVal = typeof k === 'string' && isSensitiveKey(k) ? '[REDACTED]' : redactValue(v, depth + 1, seen)
		entries.push([redactValue(k, depth + 1, seen), redactedVal])
		count++
	}

	return { type: 'Map', size: value.size, entries }
}

const redactSet = (value: Set<unknown>, depth: number, seen: WeakSet<object>): Record<string, unknown> => {
	const values: unknown[] = []
	let count = 0
	for (const item of value.values()) {
		if (count >= 32) {
			break
		}

		values.push(redactValue(item, depth + 1, seen))
		count++
	}

	return { type: 'Set', size: value.size, values }
}

const redactValue = (value: unknown, depth: number, seen: WeakSet<object>): unknown => {
	if (depth > 5) {
		return '[TRUNCATED]'
	}

	if (value === null || value === undefined) {
		return value
	}

	if (typeof value === 'bigint') {
		return value.toString()
	}

	if (typeof value === 'string') {
		return truncateString(value)
	}

	if (typeof value !== 'object') {
		return value
	}

	if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
		return `[Binary ${value.byteLength}B]`
	}

	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
	}

	if (value instanceof RegExp) {
		return value.toString()
	}

	if (seen.has(value)) {
		return '[Circular]'
	}

	seen.add(value)
	try {
		if (value instanceof Error) {
			return redactError(value, depth, seen)
		}

		if (value instanceof Map) {
			return redactMap(value, depth, seen)
		}

		if (value instanceof Set) {
			return redactSet(value, depth, seen)
		}

		if (Array.isArray(value)) {
			return value.slice(0, 32).map(item => redactValue(item, depth + 1, seen))
		}

		const out: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			out[k] = isSensitiveKey(k) ? '[REDACTED]' : redactValue(v, depth + 1, seen)
		}

		return out
	} finally {
		seen.delete(value)
	}
}

/**
 * Recursively clones an object while redacting secret/token/passphrase properties
 * and truncating oversized strings or binary payloads.
 */
export const redactSensitiveData = <T extends Record<string, unknown>>(input: T): Record<string, unknown> => {
	return redactValue(input, 0, new WeakSet<object>()) as Record<string, unknown>
}

const normalizeGuardDecision = (decision: unknown): { allowed: boolean; reason?: string } => {
	if (typeof decision === 'boolean') {
		return { allowed: decision }
	}

	if (decision && typeof decision === 'object' && typeof (decision as { allowed?: unknown }).allowed === 'boolean') {
		const rec = decision as { allowed: boolean; reason?: unknown }
		return {
			allowed: rec.allowed,
			...(typeof rec.reason === 'string' ? { reason: rec.reason } : {})
		}
	}

	return { allowed: false, reason: 'Invalid firewall guard decision' }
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
			let decision: { allowed: boolean; reason?: string }
			try {
				decision = normalizeGuardDecision(await guard(ctx))
			} catch (err) {
				decision = {
					allowed: false,
					reason: err instanceof Error ? err.message : 'Guard threw an error'
				}
			}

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
			let decision: { allowed: boolean; reason?: string }
			try {
				decision = normalizeGuardDecision(await guard(msg))
			} catch (err) {
				decision = {
					allowed: false,
					reason: err instanceof Error ? err.message : 'Guard threw an error'
				}
			}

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
