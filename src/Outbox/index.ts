import { Boom } from '@hapi/boom'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AnyMessageContent, MiscMessageGenerationOptions, WAMessage } from '../Types'
import { BufferJSON } from '../Utils/generics'

export type CircuitBreakerState = 'closed' | 'open' | 'half-open'

export type CircuitBreakerOptions = {
	/** Consecutive failures before tripping open (default: `5`) */
	failureThreshold?: number
	/** Cool-down window in ms before probing half-open (default: `15_000`) */
	resetTimeoutMs?: number
	/** Consecutive successes required in half-open before closing (default: `2`) */
	halfOpenSuccessThreshold?: number
	/** Optional state transition callback */
	onStateChange?: (from: CircuitBreakerState, to: CircuitBreakerState) => void
}

export class CircuitBreakerOpenError extends Boom {
	readonly code = 'CIRCUIT_BREAKER_OPEN'
	constructor(message = 'Circuit breaker is OPEN') {
		super(message, { statusCode: 503 })
		Object.setPrototypeOf(this, new.target.prototype)
		this.name = 'CircuitBreakerOpenError'
	}
}

/**
 * 3-state sliding circuit breaker protecting outbound WhatsApp delivery from cascading failures.
 */
export class WiersectCircuitBreaker {
	private state: CircuitBreakerState = 'closed'
	private consecutiveFailures = 0
	private halfOpenSuccesses = 0
	private halfOpenInFlight = false
	private openedAt = 0
	private readonly failureThreshold: number
	private readonly resetTimeoutMs: number
	private readonly halfOpenSuccessThreshold: number
	private readonly onStateChange?: (from: CircuitBreakerState, to: CircuitBreakerState) => void

	constructor(options: CircuitBreakerOptions = {}) {
		this.failureThreshold = Math.max(1, options.failureThreshold ?? 5)
		this.resetTimeoutMs = Math.max(50, options.resetTimeoutMs ?? 15_000)
		this.halfOpenSuccessThreshold = Math.max(1, options.halfOpenSuccessThreshold ?? 2)
		this.onStateChange = options.onStateChange
	}

	private transition(next: CircuitBreakerState): void {
		if (this.state === next) {
			return
		}

		const prev = this.state
		this.state = next
		this.onStateChange?.(prev, next)
	}

	getState(now = Date.now()): CircuitBreakerState {
		if (this.state === 'open' && now - this.openedAt >= this.resetTimeoutMs) {
			this.halfOpenSuccesses = 0
			this.transition('half-open')
		}

		return this.state
	}

	recordSuccess(): void {
		const current = this.getState()
		this.consecutiveFailures = 0
		if (current === 'half-open') {
			this.halfOpenSuccesses++
			if (this.halfOpenSuccesses >= this.halfOpenSuccessThreshold) {
				this.halfOpenSuccesses = 0
				this.transition('closed')
			}
		}
	}

	recordFailure(now = Date.now()): void {
		const current = this.getState(now)
		this.consecutiveFailures++
		if (current === 'half-open' || this.consecutiveFailures >= this.failureThreshold) {
			this.openedAt = now
			this.halfOpenSuccesses = 0
			this.transition('open')
		}
	}

	async execute<T>(fn: () => Promise<T>): Promise<T> {
		const state = this.getState()
		if (state === 'open') {
			throw new CircuitBreakerOpenError('Circuit breaker is OPEN')
		}

		const isHalfOpenProbe = state === 'half-open'
		if (isHalfOpenProbe) {
			if (this.halfOpenInFlight) {
				throw new CircuitBreakerOpenError('Circuit breaker is OPEN (half-open probe in flight)')
			}

			this.halfOpenInFlight = true
		}

		try {
			const result = await fn()
			this.recordSuccess()
			return result
		} catch (error) {
			this.recordFailure()
			throw error
		} finally {
			if (isHalfOpenProbe) {
				this.halfOpenInFlight = false
			}
		}
	}

	getSnapshot() {
		return {
			state: this.getState(),
			consecutiveFailures: this.consecutiveFailures,
			failureThreshold: this.failureThreshold,
			resetTimeoutMs: this.resetTimeoutMs,
			openedAt: this.openedAt || null
		}
	}

	reset(): void {
		this.consecutiveFailures = 0
		this.halfOpenSuccesses = 0
		this.halfOpenInFlight = false
		this.openedAt = 0
		this.transition('closed')
	}
}

export const createCircuitBreaker = (options?: CircuitBreakerOptions): WiersectCircuitBreaker =>
	new WiersectCircuitBreaker(options)

export type InboundDedupOptions = {
	/** Maximum tracked message IDs before LRU eviction (default: `5_000`) */
	maxEntries?: number
	/** TTL window in ms to ignore duplicate deliveries (default: `300_000`) */
	ttlMs?: number
}

/**
 * Bounded LRU + TTL inbound message deduplicator preventing duplicate bot actions on redelivery.
 */
export class WiersectDedupGuard {
	private readonly seen = new Map<string, number>()
	private readonly maxEntries: number
	private readonly ttlMs: number

	constructor(options: InboundDedupOptions = {}) {
		this.maxEntries = Math.max(10, options.maxEntries ?? 5_000)
		this.ttlMs = Math.max(1_000, options.ttlMs ?? 300_000)
	}

	get size(): number {
		return this.seen.size
	}

	private prune(now: number): void {
		for (const [key, expiresAt] of this.seen.entries()) {
			if (expiresAt <= now) {
				this.seen.delete(key)
			}
		}

		while (this.seen.size > this.maxEntries) {
			const oldest = this.seen.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.seen.delete(oldest)
		}
	}

	has(key: string, now = Date.now()): boolean {
		const exp = this.seen.get(key)
		if (exp === undefined) {
			return false
		}

		if (exp <= now) {
			this.seen.delete(key)
			return false
		}

		return true
	}

	/**
	 * Returns `true` if `key` is new (and records it); returns `false` if already seen within TTL.
	 */
	checkAndMark(key: string, now = Date.now()): boolean {
		if (!key) {
			return true
		}

		const exp = this.seen.get(key)
		if (exp !== undefined) {
			if (exp > now) {
				this.seen.delete(key)
				this.seen.set(key, exp)
				return false
			}

			this.seen.delete(key)
		}

		this.seen.set(key, now + this.ttlMs)
		this.prune(now)
		return true
	}

	clear(): void {
		this.seen.clear()
	}
}

export const createInboundDedupGuard = (options?: InboundDedupOptions): WiersectDedupGuard =>
	new WiersectDedupGuard(options)

export type OutboxJobStatus = 'pending' | 'processing' | 'sent' | 'dead'

export type OutboxRecord = {
	id: string
	idempotencyKey?: string
	jid: string
	content: AnyMessageContent
	options?: MiscMessageGenerationOptions
	status: OutboxJobStatus
	attempts: number
	maxAttempts: number
	nextAttemptAt: number
	createdAt: number
	updatedAt: number
	sentMessageId?: string
	lastError?: string
}

export type OutboxStorage = {
	put: (record: OutboxRecord) => Promise<void> | void
	get: (id: string) => Promise<OutboxRecord | undefined> | OutboxRecord | undefined
	findByIdempotencyKey: (key: string) => Promise<OutboxRecord | undefined> | OutboxRecord | undefined
	listDue: (now: number, limit?: number) => Promise<OutboxRecord[]> | OutboxRecord[]
	listByStatus: (status: OutboxJobStatus) => Promise<OutboxRecord[]> | OutboxRecord[]
	purgeStatus: (status: OutboxJobStatus) => Promise<number> | number
	close?: () => Promise<void> | void
}

/**
 * In-memory outbox storage driver for fast ephemeral workloads and deterministic tests.
 */
export class MemoryOutboxStorage implements OutboxStorage {
	private readonly records = new Map<string, OutboxRecord>()
	private readonly byIdempotency = new Map<string, string>()

	put(record: OutboxRecord): void {
		const copy = { ...record }
		this.records.set(copy.id, copy)
		if (copy.idempotencyKey) {
			this.byIdempotency.set(copy.idempotencyKey, copy.id)
		}
	}

	get(id: string): OutboxRecord | undefined {
		const rec = this.records.get(id)
		return rec ? { ...rec } : undefined
	}

	findByIdempotencyKey(key: string): OutboxRecord | undefined {
		const id = this.byIdempotency.get(key)
		return id ? this.get(id) : undefined
	}

	listDue(now: number, limit = 50): OutboxRecord[] {
		const out: OutboxRecord[] = []
		for (const rec of this.records.values()) {
			if (rec.status === 'pending' && rec.nextAttemptAt <= now) {
				out.push({ ...rec })
			}
		}

		out.sort((a, b) => a.nextAttemptAt - b.nextAttemptAt || a.createdAt - b.createdAt)
		return out.slice(0, limit)
	}

	listByStatus(status: OutboxJobStatus): OutboxRecord[] {
		const out: OutboxRecord[] = []
		for (const rec of this.records.values()) {
			if (rec.status === status) {
				out.push({ ...rec })
			}
		}

		return out
	}

	purgeStatus(status: OutboxJobStatus): number {
		let count = 0
		for (const [id, rec] of this.records.entries()) {
			if (rec.status === status) {
				this.records.delete(id)
				if (rec.idempotencyKey) {
					this.byIdempotency.delete(rec.idempotencyKey)
				}

				count++
			}
		}

		return count
	}
}

type SqliteStmt = {
	run: (...params: unknown[]) => { changes: number }
	get: (...params: unknown[]) => Record<string, unknown> | undefined
	all: (...params: unknown[]) => Record<string, unknown>[]
}

type SqliteDbLike = {
	pragma: (pragma: string) => unknown
	exec: (sql: string) => void
	prepare: (sql: string) => SqliteStmt
	close: () => void
}

const rowToOutboxRecord = (row: Record<string, unknown>): OutboxRecord => ({
	id: String(row.id),
	idempotencyKey: typeof row.idempotency_key === 'string' ? row.idempotency_key : undefined,
	jid: String(row.jid),
	content: JSON.parse(String(row.content_json), BufferJSON.reviver) as AnyMessageContent,
	options:
		typeof row.options_json === 'string' && row.options_json.length > 0
			? (JSON.parse(row.options_json, BufferJSON.reviver) as MiscMessageGenerationOptions)
			: undefined,
	status: String(row.status) as OutboxJobStatus,
	attempts: Number(row.attempts),
	maxAttempts: Number(row.max_attempts),
	nextAttemptAt: Number(row.next_attempt_at),
	createdAt: Number(row.created_at),
	updatedAt: Number(row.updated_at),
	sentMessageId: typeof row.sent_message_id === 'string' ? row.sent_message_id : undefined,
	lastError: typeof row.last_error === 'string' ? row.last_error : undefined
})

/**
 * Crash-safe WAL-mode SQLite storage driver for `WiersectDurableOutbox`.
 * Pending & dead-letter messages survive process restarts and SIGKILL crashes.
 */
export const createSqliteOutboxStorage = async (dbPath: string): Promise<OutboxStorage> => {
	const mod = (await import('better-sqlite3')) as unknown as {
		default: new (path: string) => SqliteDbLike
	}
	const Database = mod.default
	if (dbPath && dbPath !== ':memory:' && !dbPath.startsWith('file:')) {
		mkdirSync(dirname(dbPath), { recursive: true })
	}

	const db = new Database(dbPath)
	db.pragma('journal_mode = WAL')
	db.pragma('synchronous = NORMAL')
	db.pragma('busy_timeout = 5000')
	db.exec(`
		CREATE TABLE IF NOT EXISTS wacore_outbox (
			id TEXT PRIMARY KEY,
			idempotency_key TEXT UNIQUE,
			jid TEXT NOT NULL,
			content_json TEXT NOT NULL,
			options_json TEXT,
			status TEXT NOT NULL,
			attempts INTEGER NOT NULL,
			max_attempts INTEGER NOT NULL,
			next_attempt_at INTEGER NOT NULL,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			sent_message_id TEXT,
			last_error TEXT
		);
		CREATE INDEX IF NOT EXISTS idx_wacore_outbox_due ON wacore_outbox (status, next_attempt_at);
	`)

	// Recover any jobs left in-flight by a prior process crash
	db.prepare("UPDATE wacore_outbox SET status = 'pending', updated_at = ? WHERE status = 'processing'").run(Date.now())

	const upsertStmt = db.prepare(`
		INSERT INTO wacore_outbox (
			id, idempotency_key, jid, content_json, options_json,
			status, attempts, max_attempts, next_attempt_at,
			created_at, updated_at, sent_message_id, last_error
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			jid = excluded.jid,
			content_json = excluded.content_json,
			options_json = excluded.options_json,
			status = excluded.status,
			attempts = excluded.attempts,
			max_attempts = excluded.max_attempts,
			next_attempt_at = excluded.next_attempt_at,
			updated_at = excluded.updated_at,
			sent_message_id = excluded.sent_message_id,
			last_error = excluded.last_error
	`)
	const getStmt = db.prepare('SELECT * FROM wacore_outbox WHERE id = ?')
	const byIdemStmt = db.prepare('SELECT * FROM wacore_outbox WHERE idempotency_key = ?')
	const dueStmt = db.prepare(
		"SELECT * FROM wacore_outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY next_attempt_at ASC, created_at ASC LIMIT ?"
	)
	const byStatusStmt = db.prepare('SELECT * FROM wacore_outbox WHERE status = ? ORDER BY created_at ASC')
	const purgeStmt = db.prepare('DELETE FROM wacore_outbox WHERE status = ?')

	return {
		put: record => {
			upsertStmt.run(
				record.id,
				record.idempotencyKey ?? null,
				record.jid,
				JSON.stringify(record.content, BufferJSON.replacer),
				record.options ? JSON.stringify(record.options, BufferJSON.replacer) : null,
				record.status,
				record.attempts,
				record.maxAttempts,
				record.nextAttemptAt,
				record.createdAt,
				record.updatedAt,
				record.sentMessageId ?? null,
				record.lastError ?? null
			)
		},
		get: id => {
			const row = getStmt.get(id)
			return row ? rowToOutboxRecord(row) : undefined
		},
		findByIdempotencyKey: key => {
			const row = byIdemStmt.get(key)
			return row ? rowToOutboxRecord(row) : undefined
		},
		listDue: (now, limit = 50) => dueStmt.all(now, limit).map(rowToOutboxRecord),
		listByStatus: status => byStatusStmt.all(status).map(rowToOutboxRecord),
		purgeStatus: status => purgeStmt.run(status).changes,
		close: () => {
			db.close()
		}
	}
}

export type OutboxSenderFn = (
	jid: string,
	content: AnyMessageContent,
	options?: MiscMessageGenerationOptions
) => Promise<WAMessage | undefined>

export type DurableOutboxOptions = {
	/** Storage driver (default: `new MemoryOutboxStorage()`) */
	storage?: OutboxStorage
	/** Default retry attempts before moving to Dead-Letter Queue (default: `4`) */
	defaultMaxAttempts?: number
	/** Base exponential retry backoff in ms (default: `500`) */
	baseRetryMs?: number
	/** Background drain poll interval in ms (default: `1_000`; `0` disables auto timer) */
	pollIntervalMs?: number
	/** Optional circuit breaker protecting transport dispatch */
	circuitBreaker?: WiersectCircuitBreaker | CircuitBreakerOptions
	/** Automatically begin processing immediately on enqueue (default: `true`) */
	autoDrain?: boolean
}

export type EnqueueDurableOptions = {
	idempotencyKey?: string
	maxAttempts?: number
	sendOptions?: MiscMessageGenerationOptions
}

/**
 * Crash-safe transactional outbox with idempotency keys, exponential retry backoff,
 * circuit-breaker integration, and Dead-Letter Queue (DLQ) replay.
 */
export class WiersectDurableOutbox extends EventEmitter {
	private readonly storage: OutboxStorage
	private readonly sender: OutboxSenderFn
	private readonly defaultMaxAttempts: number
	private readonly baseRetryMs: number
	private readonly autoDrain: boolean
	public readonly circuitBreaker: WiersectCircuitBreaker
	private pollTimer?: ReturnType<typeof setInterval>
	private draining?: Promise<void>
	private paused = false
	private closed = false

	constructor(sender: OutboxSenderFn, options: DurableOutboxOptions = {}) {
		super()
		this.sender = sender
		this.storage = options.storage ?? new MemoryOutboxStorage()
		this.defaultMaxAttempts = Math.max(1, options.defaultMaxAttempts ?? 4)
		this.baseRetryMs = Math.max(10, options.baseRetryMs ?? 500)
		this.autoDrain = options.autoDrain !== false
		this.circuitBreaker =
			options.circuitBreaker instanceof WiersectCircuitBreaker
				? options.circuitBreaker
				: createCircuitBreaker(options.circuitBreaker)

		const pollMs = options.pollIntervalMs ?? 1_000
		if (pollMs > 0) {
			this.pollTimer = setInterval(() => {
				if (!this.paused && !this.closed) {
					void this.processDue().catch(() => {})
				}
			}, pollMs)
			this.pollTimer.unref?.()
		}
	}

	async enqueue(jid: string, content: AnyMessageContent, opts: EnqueueDurableOptions = {}): Promise<OutboxRecord> {
		let reusedId: string | undefined
		let createdAt: number | undefined
		if (opts.idempotencyKey) {
			const existing = await this.storage.findByIdempotencyKey(opts.idempotencyKey)
			if (existing && existing.status !== 'dead') {
				return existing
			}

			if (existing?.status === 'dead') {
				reusedId = existing.id
				createdAt = existing.createdAt
			}
		}

		const now = Date.now()
		const record: OutboxRecord = {
			id: reusedId ?? `outbox_${randomUUID()}`,
			idempotencyKey: opts.idempotencyKey,
			jid,
			content,
			options: opts.sendOptions,
			status: 'pending',
			attempts: 0,
			maxAttempts: Math.max(1, opts.maxAttempts ?? this.defaultMaxAttempts),
			nextAttemptAt: now,
			createdAt: createdAt ?? now,
			updatedAt: now,
			sentMessageId: undefined,
			lastError: undefined
		}

		await this.storage.put(record)
		this.emit('enqueued', record)

		if (this.autoDrain && !this.paused && !this.closed) {
			await this.processDue()
			return (await this.storage.get(record.id)) ?? record
		}

		return record
	}

	private async deliverOne(job: OutboxRecord): Promise<boolean> {
		if (this.circuitBreaker.getState() === 'open') {
			return false
		}

		const now = Date.now()
		job.status = 'processing'
		job.updatedAt = now
		await this.storage.put(job)

		try {
			const sent = await this.circuitBreaker.execute(() => this.sender(job.jid, job.content, job.options))
			job.status = 'sent'
			job.sentMessageId = sent?.key?.id ?? undefined
			job.lastError = undefined
			job.updatedAt = Date.now()
			await this.storage.put(job)
			this.emit('sent', job)
			return true
		} catch (error) {
			const errMsg = error instanceof Error ? error.message : String(error)
			const isBreakerOpen =
				error instanceof CircuitBreakerOpenError ||
				(typeof error === 'object' &&
					error !== null &&
					'code' in error &&
					(error as { code?: unknown }).code === 'CIRCUIT_BREAKER_OPEN')
			if (isBreakerOpen) {
				job.status = 'pending'
				job.updatedAt = Date.now()
				await this.storage.put(job)
				return false
			}

			job.attempts++
			job.lastError = errMsg
			job.updatedAt = Date.now()
			if (job.attempts >= job.maxAttempts) {
				job.status = 'dead'
				await this.storage.put(job)
				this.emit('deadLetter', job)
			} else {
				const backoff = this.baseRetryMs * Math.pow(2, job.attempts - 1)
				job.status = 'pending'
				job.nextAttemptAt = Date.now() + backoff
				await this.storage.put(job)
				this.emit('retryScheduled', job)
			}

			return true
		}
	}

	async processDue(now?: number): Promise<number> {
		if (this.paused || this.closed) {
			return 0
		}

		while (this.draining) {
			await this.draining
			if (this.paused || this.closed) {
				return 0
			}
		}

		let processed = 0
		const run = async () => {
			const effectiveNow = now ?? Date.now()
			const due = await this.storage.listDue(effectiveNow)
			for (const job of due) {
				if (this.paused || this.closed) {
					break
				}

				const latest = await this.storage.get(job.id)
				if (latest?.status !== 'pending') {
					continue
				}

				const cont = await this.deliverOne(latest)
				if (!cont) {
					break
				}

				processed++
			}
		}

		this.draining = run().finally(() => {
			this.draining = undefined
		})
		await this.draining
		return processed
	}

	async flush(): Promise<void> {
		await this.processDue(Date.now())
	}

	pause(): void {
		this.paused = true
	}

	resume(): void {
		this.paused = false
		if (!this.closed) {
			void this.processDue().catch(() => {})
		}
	}

	async getJob(id: string): Promise<OutboxRecord | undefined> {
		return this.storage.get(id)
	}

	async listDeadLetters(): Promise<OutboxRecord[]> {
		return this.storage.listByStatus('dead')
	}

	async retryDeadLetter(id: string): Promise<OutboxRecord | undefined> {
		const job = await this.storage.get(id)
		if (job?.status !== 'dead') {
			return undefined
		}

		job.status = 'pending'
		job.attempts = 0
		job.nextAttemptAt = Date.now()
		job.updatedAt = Date.now()
		await this.storage.put(job)
		if (this.autoDrain && !this.paused && !this.closed) {
			await this.processDue()
			return this.storage.get(id)
		}

		return job
	}

	async getStats(): Promise<{ pending: number; sent: number; dead: number }> {
		const [pending, sent, dead] = await Promise.all([
			this.storage.listByStatus('pending'),
			this.storage.listByStatus('sent'),
			this.storage.listByStatus('dead')
		])
		return {
			pending: pending.length,
			sent: sent.length,
			dead: dead.length
		}
	}

	async purgeSent(): Promise<number> {
		return this.storage.purgeStatus('sent')
	}

	async close(): Promise<void> {
		this.closed = true
		if (this.pollTimer) {
			clearInterval(this.pollTimer)
			this.pollTimer = undefined
		}

		if (this.draining) {
			await this.draining
		}

		await this.storage.close?.()
	}
}

export const createDurableOutbox = (sender: OutboxSenderFn, options?: DurableOutboxOptions): WiersectDurableOutbox =>
	new WiersectDurableOutbox(sender, options)
