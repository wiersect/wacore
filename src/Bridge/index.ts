import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type AddressInfo, isIP } from 'node:net'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../Branding'
import { createSseHub, renderWiersectDashboardHtml, type WiersectSseHub } from '../Dashboard'
import type { WiersectInspector } from '../Inspector'
import type { WiersectMcpServer } from '../Mcp'
import { sendStickerMessage, type StickerConversionOptions } from '../Media/sticker'
import type { WiersectDurableOutbox } from '../Outbox'
import { renderQrPng, renderQrSvg } from '../Qr'
import { serializeMessage, type SerializerSocketContext } from '../Serializer'
import type { WiersectTelemetry } from '../Telemetry'
import type { AnyMessageContent, BaileysEventEmitter, BaileysEventMap, SocketStatus } from '../Types'
import { delay } from '../Utils/generics'

export type WebhookEventName = 'message.received' | 'button.clicked' | 'connection.update' | 'call.received'

export type WiersectWebhookOptions = {
	/** Target HTTP(S) webhook URL */
	url: string
	/** Optional shared HMAC-SHA256 signing secret */
	secret?: string
	/** Subscribe to specific event names (default: all) */
	events?: WebhookEventName[]
	/** Maximum retry attempts on non-2xx or network errors (default: 2) */
	maxRetries?: number
	/** Base retry delay in ms (default: 300) */
	retryDelayMs?: number
	/** Per-request timeout in ms (default: 10_000) */
	timeoutMs?: number
	/** Extra custom HTTP headers */
	headers?: Record<string, string>
	/** Dead-letter callback invoked when all delivery attempts fail */
	onDeadLetter?: (info: { event: WebhookEventName; payload: unknown; error: unknown; attempts: number }) => void
}

const constantTimeEqualStrings = (a: string, b: string): boolean => {
	const hashA = createHash('sha256').update(a, 'utf8').digest()
	const hashB = createHash('sha256').update(b, 'utf8').digest()
	return timingSafeEqual(hashA, hashB)
}

/**
 * Computes the `X-Wiersect-Signature` header (`sha256=<hex>`) over `${timestampSec}.${rawBody}`.
 */
export const signWebhookPayload = (rawBody: string, secret: string, timestampSec: number): string => {
	const digest = createHmac('sha256', secret).update(`${timestampSec}.${rawBody}`).digest('hex')
	return `sha256=${digest}`
}

/**
 * Verifies an incoming `X-Wiersect-Signature` header using `crypto.timingSafeEqual`
 * and optional replay window tolerance (`toleranceSec`, default 300s).
 */
export const verifyWebhookSignature = (
	rawBody: string,
	signatureHeader: string,
	secret: string,
	timestampHeader: string | number,
	toleranceSec = 300
): boolean => {
	const ts = typeof timestampHeader === 'number' ? timestampHeader : Number(timestampHeader)
	if (!Number.isFinite(ts) || ts <= 0) {
		return false
	}

	if (toleranceSec > 0) {
		const nowSec = Math.floor(Date.now() / 1000)
		if (Math.abs(nowSec - ts) > toleranceSec) {
			return false
		}
	}

	const expected = signWebhookPayload(rawBody, secret, ts)
	return constantTimeEqualStrings(expected, signatureHeader)
}

/**
 * Signed outbound webhook dispatcher with HMAC-SHA256 headers, exponential backoff retries,
 * and dead-letter callbacks.
 */
export class WiersectWebhookDispatcher {
	private readonly url: string
	private readonly secret?: string
	private readonly allowedEvents?: Set<WebhookEventName>
	private readonly maxRetries: number
	private readonly retryDelayMs: number
	private readonly timeoutMs: number
	private readonly extraHeaders: Record<string, string>
	private readonly onDeadLetter?: WiersectWebhookOptions['onDeadLetter']

	constructor(options: WiersectWebhookOptions) {
		this.url = options.url
		this.secret = options.secret
		this.allowedEvents = options.events ? new Set(options.events) : undefined
		this.maxRetries = Math.max(0, options.maxRetries ?? 2)
		this.retryDelayMs = Math.max(10, options.retryDelayMs ?? 300)
		this.timeoutMs = Math.max(500, options.timeoutMs ?? 10_000)
		this.extraHeaders = options.headers ?? {}
		this.onDeadLetter = options.onDeadLetter
	}

	async emitEvent(event: WebhookEventName, data: unknown): Promise<boolean> {
		if (this.allowedEvents && !this.allowedEvents.has(event)) {
			return false
		}

		const timestampSec = Math.floor(Date.now() / 1000)
		let rawBody: string
		try {
			rawBody = JSON.stringify(
				{
					engine: WIERSECT_NAME,
					version: WIERSECT_VERSION,
					event,
					timestamp: timestampSec,
					data
				},
				(_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)
			)
		} catch (error) {
			try {
				await Promise.resolve(
					this.onDeadLetter?.({
						event,
						payload: data,
						error,
						attempts: 0
					})
				)
			} catch {
				// isolate dead-letter callback errors
			}

			return false
		}

		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			'User-Agent': `${WIERSECT_NAME}-webhook/${WIERSECT_VERSION}`,
			'X-Wiersect-Event': event,
			'X-Wiersect-Timestamp': String(timestampSec),
			...this.extraHeaders
		}

		if (this.secret) {
			headers['X-Wiersect-Signature'] = signWebhookPayload(rawBody, this.secret, timestampSec)
		}

		let lastError: unknown
		for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
			try {
				const controller = new AbortController()
				const timer = setTimeout(() => controller.abort(), this.timeoutMs)
				timer.unref?.()
				try {
					const response = await fetch(this.url, {
						method: 'POST',
						headers,
						body: rawBody,
						signal: controller.signal
					})
					const ok = response.ok
					const status = response.status
					await response.body?.cancel().catch(() => {})
					if (ok) {
						return true
					}

					lastError = new Error(`Webhook target responded with HTTP ${status}`)
				} finally {
					clearTimeout(timer)
				}
			} catch (error) {
				lastError = error
			}

			if (attempt < this.maxRetries) {
				await delay(this.retryDelayMs * 2 ** attempt)
			}
		}

		try {
			await Promise.resolve(
				this.onDeadLetter?.({
					event,
					payload: data,
					error: lastError,
					attempts: this.maxRetries + 1
				})
			)
		} catch {
			// isolate dead-letter callback errors
		}

		return false
	}

	bind(sock: SerializerSocketContext & { ev: Pick<BaileysEventEmitter, 'on' | 'off'> }): () => void {
		const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
			if (type !== 'notify') {
				return
			}

			for (const raw of messages) {
				if (!raw.message || raw.key.fromMe) {
					continue
				}

				const m = serializeMessage(sock, raw)
				const summary = {
					id: m.id,
					chat: m.chat,
					sender: m.sender,
					pushName: m.pushName,
					isGroup: m.isGroup,
					type: m.type,
					text: m.text,
					button: m.button,
					timestamp: m.timestamp
				}
				void this.emitEvent(m.button ? 'button.clicked' : 'message.received', summary).catch(() => {})
			}
		}

		const onConnection = (update: BaileysEventMap['connection.update']) => {
			void this.emitEvent('connection.update', {
				connection: update.connection,
				isNewLogin: update.isNewLogin,
				hasQr: Boolean(update.qr)
			}).catch(() => {})
		}

		const onCall = (calls: BaileysEventMap['call']) => {
			void this.emitEvent('call.received', calls).catch(() => {})
		}

		sock.ev.on('messages.upsert', onUpsert)
		sock.ev.on('connection.update', onConnection)
		sock.ev.on('call', onCall)

		return () => {
			sock.ev.off('messages.upsert', onUpsert)
			sock.ev.off('connection.update', onConnection)
			sock.ev.off('call', onCall)
		}
	}
}

export const createWebhookDispatcher = (options: WiersectWebhookOptions): WiersectWebhookDispatcher =>
	new WiersectWebhookDispatcher(options)

export type BridgeClientHost = SerializerSocketContext & {
	readonly ev?: Pick<BaileysEventEmitter, 'on' | 'off'>
	readonly status?: SocketStatus
	readonly user?: { id?: string; name?: string; lid?: string }
	readonly telemetry?: WiersectTelemetry
	readonly inspector?: WiersectInspector
	readonly mcp?: WiersectMcpServer
	readonly outbox?: WiersectDurableOutbox
	readonly sendQueue?: { size: number; pending: number }
}

export type WiersectBridgeOptions = {
	/** Optional API key enforced via `Authorization: Bearer <key>` or `X-API-Key: <key>` */
	apiKey?: string
	/** Allow unauthenticated access to `GET /health` (default: true) */
	publicHealth?: boolean
	/** Maximum JSON request body size in bytes (default: 5 MiB) */
	maxBodyBytes?: number
	/** Default listen port when `start()` is called without args (default: 3000) */
	port?: number
	/** Default bind host (default: `'127.0.0.1'`) */
	host?: string
}

class BridgeHttpError extends Error {
	constructor(
		readonly statusCode: number,
		message: string
	) {
		super(message)
		this.name = 'BridgeHttpError'
	}
}

const sendJson = (
	res: ServerResponse,
	statusCode: number,
	body: unknown,
	extraHeaders?: Record<string, string>
): void => {
	if (res.headersSent || res.writableEnded) {
		return
	}

	const json = JSON.stringify(body)
	res.writeHead(statusCode, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(json),
		...extraHeaders
	})
	res.end(json)
}

const hasJsonContentType = (req: IncomingMessage): boolean => {
	const contentType = req.headers['content-type']
	return typeof contentType === 'string' && contentType.toLowerCase().includes('application/json')
}

const getCookieValue = (req: IncomingMessage, name: string): string => {
	const header = req.headers.cookie
	if (typeof header !== 'string' || !header) {
		return ''
	}

	for (const part of header.split(';')) {
		const eqIdx = part.indexOf('=')
		if (eqIdx === -1) {
			continue
		}

		if (part.slice(0, eqIdx).trim() === name) {
			const rawVal = part.slice(eqIdx + 1).trim()
			try {
				return decodeURIComponent(rawVal)
			} catch {
				return rawVal
			}
		}
	}

	return ''
}

const isPrivateIpv4 = (ip: string): boolean => {
	const parts = ip.split('.').map(Number)
	if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
		return true
	}

	const a = parts[0]!
	const b = parts[1]!
	const c = parts[2]!
	if (a === 0 || a === 10 || a === 127 || a >= 224) {
		return true
	}

	if (a === 100 && b >= 64 && b <= 127) {
		return true
	}

	if (a === 169 && b === 254) {
		return true
	}

	if (a === 172 && b >= 16 && b <= 31) {
		return true
	}

	if (a === 192 && (b === 168 || (b === 0 && c === 0))) {
		return true
	}

	return a === 198 && (b === 18 || b === 19)
}

const isPrivateIpv6 = (ip: string): boolean => {
	const lower = ip.toLowerCase()
	if (lower === '::' || lower === '::1') {
		return true
	}

	if (lower.startsWith('::ffff:')) {
		const mapped = lower.slice(7)
		if (isIP(mapped) === 4) {
			return isPrivateIpv4(mapped)
		}

		const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped)
		if (hexMatch) {
			const hi = Number.parseInt(hexMatch[1]!, 16)
			const lo = Number.parseInt(hexMatch[2]!, 16)
			return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
		}

		return true
	}

	if (/^(?:0+:){6,7}0*[01]$/.test(lower)) {
		return true
	}

	if (lower.startsWith('fc') || lower.startsWith('fd') || /^fe[89ab]/.test(lower) || lower.startsWith('ff')) {
		return true
	}

	return lower.startsWith('64:ff9b:')
}

const isPublicHttpsUrl = (value: unknown): boolean => {
	if (typeof value !== 'string' && !(value instanceof URL)) {
		return false
	}

	let parsed: URL
	try {
		parsed = value instanceof URL ? value : new URL(value)
	} catch {
		return false
	}

	if (parsed.protocol !== 'https:') {
		return false
	}

	const host = parsed.hostname
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '')
		.toLowerCase()
	if (
		!host ||
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal')
	) {
		return false
	}

	const ipVersion = isIP(host)
	if (ipVersion === 4) {
		return !isPrivateIpv4(host)
	}

	if (ipVersion === 6) {
		return !isPrivateIpv6(host)
	}

	return host.includes('.')
}

const findDisallowedPayloadUrl = (value: unknown, seen = new WeakSet<object>(), depth = 0): string | undefined => {
	if (depth > 20) {
		return 'Payload nesting depth exceeded'
	}

	if (!value || typeof value !== 'object') {
		return undefined
	}

	if (value instanceof URL) {
		return isPublicHttpsUrl(value) ? undefined : 'Payload URL must be a public https:// URL'
	}

	if (seen.has(value)) {
		return undefined
	}

	seen.add(value)
	if (Array.isArray(value)) {
		for (const item of value) {
			const err = findDisallowedPayloadUrl(item, seen, depth + 1)
			if (err) {
				return err
			}
		}

		return undefined
	}

	const record = value as Record<string, unknown>
	for (const [key, val] of Object.entries(record)) {
		if (key === 'url' && val !== undefined) {
			if (!isPublicHttpsUrl(val)) {
				return 'Payload contains disallowed or non-public HTTPS url'
			}

			continue
		}

		const err = findDisallowedPayloadUrl(val, seen, depth + 1)
		if (err) {
			return err
		}
	}

	return undefined
}

const readJsonBody = (req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> => {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = []
		let total = 0
		let settled = false

		const fail = (err: Error) => {
			if (settled) {
				return
			}

			settled = true
			chunks.length = 0
			reject(err)
		}

		req.on('data', (chunk: Buffer) => {
			if (settled) {
				return
			}

			total += chunk.length
			if (total > maxBytes) {
				req.pause()
				fail(new BridgeHttpError(413, 'Request payload too large'))
				return
			}

			chunks.push(chunk)
		})
		req.on('end', () => {
			if (settled) {
				return
			}

			try {
				const raw = Buffer.concat(chunks).toString('utf8').trim()
				if (!raw) {
					settled = true
					resolve({})
					return
				}

				const parsed: unknown = JSON.parse(raw)
				if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
					fail(new BridgeHttpError(400, 'Invalid JSON request body: expected a JSON object'))
					return
				}

				settled = true
				resolve(parsed as Record<string, unknown>)
			} catch {
				fail(new BridgeHttpError(400, 'Invalid JSON request body'))
			}
		})
		req.on('error', err => fail(err instanceof Error ? err : new Error(String(err))))
	})
}

/**
 * Zero-dependency embedded `node:http` REST & observability bridge for `@wiersect/wacore`.
 * Exposes `/health`, `/metrics` (JSON & Prometheus), `/send/text`, `/send/interactive`, and `/send/sticker`.
 */
export class WiersectHttpBridge {
	private server?: Server
	private readonly startedAt = Date.now()
	private readonly apiKey?: string
	private readonly publicHealth: boolean
	private readonly maxBodyBytes: number
	private readonly defaultPort: number
	private readonly defaultHost: string
	public readonly sse: WiersectSseHub
	private unbindSse?: () => void
	private unbindQr?: () => void
	private latestQr?: string

	constructor(
		private readonly client: BridgeClientHost,
		options: WiersectBridgeOptions = {}
	) {
		this.apiKey = options.apiKey
		this.publicHealth = options.publicHealth !== false
		this.maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? 5 * 1024 * 1024)
		this.defaultPort = options.port ?? 3000
		this.defaultHost = options.host ?? '127.0.0.1'
		this.sse = createSseHub()
		this.bindClientEvents()
	}

	private bindClientEvents(): void {
		if (!this.client.ev) {
			return
		}

		if (!this.unbindSse) {
			this.unbindSse = this.sse.bind(this.client.ev)
		}

		if (!this.unbindQr) {
			const onConn = (update: BaileysEventMap['connection.update']) => {
				if (update.qr) {
					this.latestQr = update.qr
				} else if (update.connection === 'open') {
					this.latestQr = undefined
				}
			}

			this.client.ev.on('connection.update', onConn)
			this.unbindQr = () => this.client.ev?.off('connection.update', onConn)
		}
	}

	setQr(qr?: string): void {
		this.latestQr = qr
	}

	private isAuthorized(req: IncomingMessage, url: URL): boolean {
		if (!this.apiKey) {
			return true
		}

		if (this.publicHealth && req.method === 'GET' && url.pathname === '/health') {
			return true
		}

		const authHeader = req.headers.authorization
		const apiKeyHeader = req.headers['x-api-key']
		const queryToken = url.searchParams.get('token')
		const cookieToken = getCookieValue(req, 'wacore_session')
		const provided =
			typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
				? authHeader.slice(7).trim()
				: typeof apiKeyHeader === 'string'
					? apiKeyHeader.trim()
					: typeof queryToken === 'string'
						? queryToken.trim()
						: cookieToken.trim()

		return Boolean(provided && constantTimeEqualStrings(provided, this.apiKey))
	}

	async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		try {
			const url = new URL(req.url || '/', 'http://localhost')
			const pathname = url.pathname
			const method = req.method || 'GET'

			if (!this.isAuthorized(req, url)) {
				sendJson(res, 401, { ok: false, error: 'Unauthorized' })
				return
			}

			if (method === 'GET' && pathname === '/health') {
				sendJson(res, 200, {
					ok: true,
					engine: WIERSECT_NAME,
					version: WIERSECT_VERSION,
					status: this.client.status ?? 'unknown',
					user: this.client.user ?? null,
					uptimeSec: Number(((Date.now() - this.startedAt) / 1000).toFixed(2))
				})
				return
			}

			if (method === 'GET' && pathname === '/metrics') {
				const extra = {
					queueSize: this.client.sendQueue?.size ?? 0,
					queuePending: this.client.sendQueue?.pending ?? 0,
					connectionStatus: String(this.client.status ?? 'unknown')
				}
				const wantPrometheus =
					url.searchParams.get('format') === 'prometheus' || (req.headers.accept ?? '').includes('text/plain')

				if (wantPrometheus && this.client.telemetry) {
					const text = this.client.telemetry.toPrometheusText('wiersect_wacore', extra)
					res.writeHead(200, {
						'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
						'Content-Length': Buffer.byteLength(text)
					})
					res.end(text)
					return
				}

				sendJson(res, 200, {
					ok: true,
					metrics: this.client.telemetry ? this.client.telemetry.getSnapshot(extra) : extra
				})
				return
			}

			if (method === 'GET' && pathname === '/dashboard') {
				const snap = this.client.telemetry?.getSnapshot({
					queueSize: this.client.sendQueue?.size ?? 0,
					queuePending: this.client.sendQueue?.pending ?? 0
				})
				const outboxStats = this.client.outbox ? await this.client.outbox.getStats() : undefined
				const deadLetters = this.client.outbox ? await this.client.outbox.listDeadLetters() : undefined
				const html = renderWiersectDashboardHtml({
					status: this.client.status ?? 'unknown',
					user: this.client.user ?? null,
					uptimeSec: Number(((Date.now() - this.startedAt) / 1000).toFixed(2)),
					queueSize: this.client.sendQueue?.size ?? 0,
					queuePending: this.client.sendQueue?.pending ?? 0,
					metrics: snap
						? {
								messagesIn: snap.messagesReceived,
								messagesOut: snap.messagesSent,
								errors: snap.commandErrors,
								latencyP50Ms: snap.commandLatency.p50Ms,
								latencyP95Ms: snap.commandLatency.p95Ms
							}
						: undefined,
					outboxStats,
					deadLetters,
					recentEntries: this.client.inspector?.getEntries({ limit: 20 }),
					apiTokenQuery: url.searchParams.get('token') ?? undefined,
					qrSvg: this.latestQr ? renderQrSvg(this.latestQr, { scale: 4, margin: 2 }) : undefined
				})
				const hasHeaderAuth =
					(typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')) ||
					typeof req.headers['x-api-key'] === 'string'
				const headers: Record<string, string | number> = {
					'Content-Type': 'text/html; charset=utf-8',
					'Content-Length': Buffer.byteLength(html),
					'Cache-Control': 'no-store',
					'Referrer-Policy': 'no-referrer'
				}
				if (this.apiKey && hasHeaderAuth && !url.searchParams.has('token')) {
					headers['Set-Cookie'] = `wacore_session=${encodeURIComponent(this.apiKey)}; HttpOnly; SameSite=Strict; Path=/`
				}

				res.writeHead(200, headers)
				res.end(html)
				return
			}

			if (method === 'GET' && pathname === '/qr.svg') {
				if (!this.latestQr) {
					sendJson(res, 404, { ok: false, error: 'No active pairing QR code' })
					return
				}

				const svg = renderQrSvg(this.latestQr, { scale: 6, margin: 4 })
				res.writeHead(200, {
					'Content-Type': 'image/svg+xml; charset=utf-8',
					'Content-Length': Buffer.byteLength(svg)
				})
				res.end(svg)
				return
			}

			if (method === 'GET' && pathname === '/qr.png') {
				if (!this.latestQr) {
					sendJson(res, 404, { ok: false, error: 'No active pairing QR code' })
					return
				}

				const png = renderQrPng(this.latestQr, { scale: 6, margin: 4 })
				res.writeHead(200, {
					'Content-Type': 'image/png',
					'Content-Length': png.length
				})
				res.end(png)
				return
			}

			if (method === 'GET' && pathname === '/events') {
				this.sse.subscribe(req, res)
				return
			}

			if (method === 'GET' && pathname === '/outbox') {
				if (!this.client.outbox) {
					sendJson(res, 200, { ok: true, enabled: false, stats: null, deadLetters: [] })
					return
				}

				const [stats, deadLetters] = await Promise.all([
					this.client.outbox.getStats(),
					this.client.outbox.listDeadLetters()
				])
				sendJson(res, 200, { ok: true, enabled: true, stats, deadLetters })
				return
			}

			if (method === 'POST' && pathname === '/outbox/retry') {
				if (!hasJsonContentType(req)) {
					sendJson(res, 415, { ok: false, error: 'Unsupported Media Type: Content-Type must be application/json' })
					return
				}

				if (!this.client.outbox) {
					sendJson(res, 400, { ok: false, error: 'Durable outbox is not enabled' })
					return
				}

				const body = await readJsonBody(req, this.maxBodyBytes)
				const id = typeof body.id === 'string' ? body.id : ''
				if (!id) {
					sendJson(res, 400, { ok: false, error: 'Field "id" is required' })
					return
				}

				const job = await this.client.outbox.retryDeadLetter(id)
				if (!job) {
					sendJson(res, 404, { ok: false, error: 'Dead-letter job not found' })
					return
				}

				sendJson(res, 200, { ok: true, job })
				return
			}

			if (method === 'GET' && pathname === '/diagnostics') {
				const bundle = this.client.inspector
					? this.client.inspector.exportDiagnosticBundle({
							status: this.client.status ?? 'unknown',
							queueSize: this.client.sendQueue?.size ?? 0
						})
					: {
							engine: WIERSECT_NAME,
							version: WIERSECT_VERSION,
							status: this.client.status ?? 'unknown',
							inspector: 'disabled'
						}
				sendJson(res, 200, { ok: true, diagnostics: bundle })
				return
			}

			if ((pathname === '/mcp' || pathname === '/mcp/sse') && this.client.mcp) {
				await this.client.mcp.handleHttpRequest(req, res, {
					basePath: '/mcp',
					...(this.apiKey ? { skipAuth: true } : {})
				})
				return
			}

			if (method === 'POST' && pathname === '/send/text') {
				if (!hasJsonContentType(req)) {
					sendJson(res, 415, { ok: false, error: 'Unsupported Media Type: Content-Type must be application/json' })
					return
				}

				const body = await readJsonBody(req, this.maxBodyBytes)
				const jid = typeof body.jid === 'string' ? body.jid : ''
				const text = typeof body.text === 'string' ? body.text : ''
				if (!jid || !text) {
					sendJson(res, 400, { ok: false, error: 'Fields "jid" and "text" are required' })
					return
				}

				const idemKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : ''
				if (idemKey && this.client.outbox) {
					const job = await this.client.outbox.enqueue(jid, { text }, { idempotencyKey: idemKey })
					sendJson(res, 200, { ok: true, id: job.sentMessageId ?? null, outboxId: job.id, status: job.status })
					return
				}

				const sent = await this.client.sendMessage(jid, { text })
				sendJson(res, 200, { ok: true, id: sent?.key?.id ?? null })
				return
			}

			if (method === 'POST' && pathname === '/send/interactive') {
				if (!hasJsonContentType(req)) {
					sendJson(res, 415, { ok: false, error: 'Unsupported Media Type: Content-Type must be application/json' })
					return
				}

				const body = await readJsonBody(req, this.maxBodyBytes)
				const jid = typeof body.jid === 'string' ? body.jid : ''
				const payload = body.payload as AnyMessageContent | undefined
				if (!jid || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
					sendJson(res, 400, { ok: false, error: 'Fields "jid" and "payload" are required' })
					return
				}

				const urlErr = findDisallowedPayloadUrl(payload)
				if (urlErr) {
					sendJson(res, 400, { ok: false, error: urlErr })
					return
				}

				const idemKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : ''
				if (idemKey && this.client.outbox) {
					const job = await this.client.outbox.enqueue(jid, payload, { idempotencyKey: idemKey })
					sendJson(res, 200, { ok: true, id: job.sentMessageId ?? null, outboxId: job.id, status: job.status })
					return
				}

				const sent = await this.client.sendMessage(jid, payload)
				sendJson(res, 200, { ok: true, id: sent?.key?.id ?? null })
				return
			}

			if (method === 'POST' && pathname === '/send/sticker') {
				if (!hasJsonContentType(req)) {
					sendJson(res, 415, { ok: false, error: 'Unsupported Media Type: Content-Type must be application/json' })
					return
				}

				const body = await readJsonBody(req, this.maxBodyBytes)
				const jid = typeof body.jid === 'string' ? body.jid : ''
				const base64 = typeof body.base64 === 'string' ? body.base64 : ''
				if (!jid || !base64) {
					sendJson(res, 400, { ok: false, error: 'Fields "jid" and "base64" are required' })
					return
				}

				const meta: StickerConversionOptions = {
					packName: typeof body.packName === 'string' ? body.packName : undefined,
					packPublisher: typeof body.packPublisher === 'string' ? body.packPublisher : undefined
				}
				const sent = await sendStickerMessage(this.client, jid, Buffer.from(base64, 'base64'), meta)
				sendJson(res, 200, { ok: true, id: sent?.key?.id ?? null })
				return
			}

			sendJson(res, 404, { ok: false, error: 'Not Found' })
		} catch (error) {
			if (!res.headersSent && !res.writableEnded) {
				if (error instanceof BridgeHttpError) {
					if (error.statusCode === 413) {
						res.once('finish', () => req.destroy())
						sendJson(res, 413, { ok: false, error: error.message }, { Connection: 'close' })
					} else {
						sendJson(res, error.statusCode, { ok: false, error: error.message })
					}
				} else if ((error as { code?: string } | null)?.code === 'ERR_INVALID_URL') {
					sendJson(res, 400, { ok: false, error: 'Bad Request: Invalid URL' })
				} else {
					sendJson(res, 500, {
						ok: false,
						error: error instanceof Error ? error.message : 'Internal Server Error'
					})
				}
			}
		}
	}

	start(port = this.defaultPort, host = this.defaultHost): Promise<{ port: number; host: string; url: string }> {
		if (this.server) {
			const addr = this.server.address() as AddressInfo
			return Promise.resolve({
				port: addr.port,
				host,
				url: `http://${host}:${addr.port}`
			})
		}

		this.bindClientEvents()
		return new Promise((resolve, reject) => {
			const server = createServer((req, res) => {
				void this.handleRequest(req, res).catch(() => {})
			})

			server.once('error', reject)
			server.listen(port, host, () => {
				server.off('error', reject)
				this.server = server
				const addr = server.address() as AddressInfo
				resolve({
					port: addr.port,
					host,
					url: `http://${host}:${addr.port}`
				})
			})
		})
	}

	stop(): Promise<void> {
		this.unbindSse?.()
		this.unbindSse = undefined
		this.unbindQr?.()
		this.unbindQr = undefined
		this.sse.closeAll()
		const server = this.server
		this.server = undefined
		if (!server) {
			return Promise.resolve()
		}

		return new Promise((resolve, reject) => {
			server.close(err => {
				if (err) {
					reject(err)
				} else {
					resolve()
				}
			})
			server.closeAllConnections?.()
		})
	}
}

export const createWiersectBridge = (client: BridgeClientHost, options?: WiersectBridgeOptions): WiersectHttpBridge =>
	new WiersectHttpBridge(client, options)
