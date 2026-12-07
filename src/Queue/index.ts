import { Boom } from '@hapi/boom'
import { jidNormalizedUser } from '../WABinary'

export type QueuePriority = 'high' | 'normal' | 'low'

export type WiersectQueueOptions = {
	/** Enable or disable queuing/rate-limiting (default: true) */
	enabled?: boolean
	/** Minimum delay in milliseconds between consecutive outgoing sends (default: 350) */
	minDelayMs?: number
	/** Additional random jitter in milliseconds (0..jitterMs) for human-like pacing (default: 250) */
	jitterMs?: number
	/** Minimum cooldown in milliseconds between sends to the same chat JID (default: 0) */
	perChatMinDelayMs?: number
	/** Maximum concurrent outgoing tasks (default: 1) */
	maxConcurrent?: number
	/** Optional typing indicator duration in ms before sending messages (default: 0) */
	simulateTypingMs?: number
	/** Automatic retries for transient failures (default: 0) */
	maxRetries?: number
	/** Base exponential backoff delay in ms before retrying a failed send (default: 500) */
	retryDelayMs?: number
}

export type QueueEnqueueOptions = {
	onBeforeRun?: () => Promise<void>
	/** Priority lane: `'high'` overtakes `'normal'` and `'low'` queued items */
	priority?: QueuePriority
	/** Target chat JID for per-chat cooldown spacing (`perChatMinDelayMs`) */
	jid?: string
	/** Override default retry count for this item */
	retries?: number
}

export type WiersectQueueStats = {
	queued: number
	pending: number
	paused: boolean
	completedCount: number
	failedCount: number
	retriedCount: number
}

type QueueEntry<T> = {
	task: () => Promise<T>
	onBeforeRun?: () => Promise<void>
	priorityWeight: number
	seq: number
	normalizedJid?: string
	retries: number
	resolve: (value: T) => void
	reject: (reason?: unknown) => void
}

const PRIORITY_WEIGHT: Record<QueuePriority, number> = {
	high: 0,
	normal: 1,
	low: 2
}

const normalizeChatJid = (jid?: string): string | undefined => {
	if (!jid) {
		return undefined
	}

	return jidNormalizedUser(jid) || jid
}

/**
 * Anti-spam priority outgoing send queue with configurable minimum delay, random jitter,
 * per-chat cooldown spacing, concurrency cap, automatic transient retries, and pause/resume controls.
 */
export class WiersectSendQueue {
	readonly enabled: boolean
	readonly minDelayMs: number
	readonly jitterMs: number
	readonly perChatMinDelayMs: number
	readonly maxConcurrent: number
	readonly simulateTypingMs: number
	readonly maxRetries: number
	readonly retryDelayMs: number

	private queue: QueueEntry<unknown>[] = []
	private activeCount = 0
	private paused = false
	private nextGlobalSlotAt = 0
	private seqCounter = 0
	private completedCount = 0
	private failedCount = 0
	private retriedCount = 0
	private generation = 0
	private clearReason = 'Send queue cleared'
	private drainTimer?: ReturnType<typeof setTimeout>
	private readonly sleepAborters = new Set<() => void>()
	private readonly nextChatSlotAt = new Map<string, number>()

	constructor(options: WiersectQueueOptions = {}) {
		this.enabled = options.enabled !== false
		this.minDelayMs = Math.max(0, options.minDelayMs ?? 350)
		this.jitterMs = Math.max(0, options.jitterMs ?? 250)
		this.perChatMinDelayMs = Math.max(0, options.perChatMinDelayMs ?? 0)
		this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 1)
		this.simulateTypingMs = Math.max(0, options.simulateTypingMs ?? 0)
		this.maxRetries = Math.max(0, options.maxRetries ?? 0)
		this.retryDelayMs = Math.max(10, options.retryDelayMs ?? 500)
	}

	get size(): number {
		return this.queue.length
	}

	get pending(): number {
		return this.activeCount
	}

	get isPaused(): boolean {
		return this.paused
	}

	getStats(): WiersectQueueStats {
		return {
			queued: this.queue.length,
			pending: this.activeCount,
			paused: this.paused,
			completedCount: this.completedCount,
			failedCount: this.failedCount,
			retriedCount: this.retriedCount
		}
	}

	pause(): void {
		this.paused = true
		if (this.drainTimer) {
			clearTimeout(this.drainTimer)
			this.drainTimer = undefined
		}
	}

	resume(): void {
		if (!this.paused) {
			return
		}

		this.paused = false
		this.drain()
	}

	clear(reason = 'Send queue cleared'): void {
		this.generation++
		this.clearReason = reason
		this.nextGlobalSlotAt = 0
		this.nextChatSlotAt.clear()
		if (this.drainTimer) {
			clearTimeout(this.drainTimer)
			this.drainTimer = undefined
		}

		for (const abortSleep of [...this.sleepAborters]) {
			abortSleep()
		}

		this.sleepAborters.clear()

		const err = new Boom(reason, { statusCode: 499 })
		const pending = this.queue.splice(0, this.queue.length)
		for (const entry of pending) {
			entry.reject(err)
		}
	}

	enqueue<T>(task: () => Promise<T>, hooks?: QueueEnqueueOptions): Promise<T> {
		const retries = Math.max(0, hooks?.retries ?? this.maxRetries)

		if (!this.enabled) {
			return this.executeWithRetries(task, retries, hooks?.onBeforeRun, this.generation)
		}

		const priorityWeight = PRIORITY_WEIGHT[hooks?.priority ?? 'normal']
		return new Promise<T>((resolve, reject) => {
			const entry: QueueEntry<unknown> = {
				task,
				onBeforeRun: hooks?.onBeforeRun,
				priorityWeight,
				seq: ++this.seqCounter,
				normalizedJid: normalizeChatJid(hooks?.jid),
				retries,
				resolve: resolve as (value: unknown) => void,
				reject
			}

			// Insert respecting priority weight (lower number = higher priority), FIFO within same lane
			let insertIdx = this.queue.length
			for (let i = 0; i < this.queue.length; i++) {
				const existing = this.queue[i]!
				if (
					entry.priorityWeight < existing.priorityWeight ||
					(entry.priorityWeight === existing.priorityWeight && entry.seq < existing.seq)
				) {
					insertIdx = i
					break
				}
			}

			this.queue.splice(insertIdx, 0, entry)
			this.drain()
		})
	}

	private sleepInterruptible(ms: number, generation: number): Promise<boolean> {
		if (ms <= 0) {
			return Promise.resolve(this.generation === generation)
		}

		return new Promise<boolean>(resolve => {
			let settled = false
			const finish = (ok: boolean) => {
				if (settled) {
					return
				}

				settled = true
				clearTimeout(timer)
				this.sleepAborters.delete(onAbort)
				resolve(ok)
			}

			const onAbort = () => finish(false)
			const timer = setTimeout(() => finish(this.generation === generation), ms)
			timer.unref?.()
			this.sleepAborters.add(onAbort)
		})
	}

	private async executeWithRetries<T>(
		task: () => Promise<T>,
		maxRetries: number,
		onBeforeRun: (() => Promise<void>) | undefined,
		generation: number
	): Promise<T> {
		let attempt = 0
		while (true) {
			if (this.generation !== generation) {
				throw new Boom(this.clearReason, { statusCode: 499 })
			}

			try {
				if (attempt === 0 && onBeforeRun) {
					await onBeforeRun()
				}

				const result = await task()
				this.completedCount++
				return result
			} catch (error) {
				if (attempt >= maxRetries) {
					this.failedCount++
					throw error
				}

				this.retriedCount++
				const backoff = this.retryDelayMs * 2 ** attempt
				attempt++
				const stillValid = await this.sleepInterruptible(backoff, generation)
				if (!stillValid) {
					throw new Boom(this.clearReason, { statusCode: 499 })
				}
			}
		}
	}

	private findReadyEntryIndex(now: number): number {
		if (this.perChatMinDelayMs <= 0) {
			return 0
		}

		for (let i = 0; i < this.queue.length; i++) {
			const entry = this.queue[i]!
			if (!entry.normalizedJid) {
				return i
			}

			const readyAt = this.nextChatSlotAt.get(entry.normalizedJid) ?? 0
			if (readyAt <= now) {
				return i
			}
		}

		return -1
	}

	private findEarliestChatReadyAt(): number | undefined {
		let earliest: number | undefined
		for (const entry of this.queue) {
			const readyAt = entry.normalizedJid ? (this.nextChatSlotAt.get(entry.normalizedJid) ?? 0) : 0
			if (earliest === undefined || readyAt < earliest) {
				earliest = readyAt
			}
		}

		return earliest
	}

	private scheduleDrainAt(targetTimeMs: number): void {
		if (this.drainTimer) {
			clearTimeout(this.drainTimer)
			this.drainTimer = undefined
		}

		const delayMs = Math.max(1, targetTimeMs - Date.now())
		this.drainTimer = setTimeout(() => {
			this.drainTimer = undefined
			this.drain()
		}, delayMs)
		this.drainTimer.unref?.()
	}

	private reserveSlot(normalizedJid: string | undefined, now: number): number {
		const chatReadyAt = this.perChatMinDelayMs > 0 && normalizedJid ? (this.nextChatSlotAt.get(normalizedJid) ?? 0) : 0
		const scheduledAt = Math.max(now, this.nextGlobalSlotAt, chatReadyAt)
		const jitter = this.jitterMs > 0 ? Math.floor(Math.random() * (this.jitterMs + 1)) : 0
		const globalSpacing = this.minDelayMs + jitter
		if (globalSpacing > 0) {
			this.nextGlobalSlotAt = scheduledAt + globalSpacing
		}

		if (this.perChatMinDelayMs > 0 && normalizedJid) {
			this.nextChatSlotAt.delete(normalizedJid)
			this.nextChatSlotAt.set(normalizedJid, scheduledAt + this.perChatMinDelayMs)
			if (this.nextChatSlotAt.size > 2000) {
				const oldest = this.nextChatSlotAt.keys().next().value
				if (oldest !== undefined) {
					this.nextChatSlotAt.delete(oldest)
				}
			}
		}

		return scheduledAt
	}

	private drain(): void {
		if (this.paused) {
			return
		}

		if (this.drainTimer) {
			clearTimeout(this.drainTimer)
			this.drainTimer = undefined
		}

		while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
			const now = Date.now()
			const readyIdx = this.findReadyEntryIndex(now)
			if (readyIdx === -1) {
				const earliest = this.findEarliestChatReadyAt()
				if (earliest !== undefined) {
					this.scheduleDrainAt(earliest)
				}

				return
			}

			const [entry] = this.queue.splice(readyIdx, 1)
			if (!entry) {
				return
			}

			const scheduledAt = this.reserveSlot(entry.normalizedJid, now)
			const generation = this.generation
			this.activeCount++
			void this.runEntry(entry, scheduledAt, generation)
		}
	}

	private async runEntry(entry: QueueEntry<unknown>, scheduledAt: number, generation: number): Promise<void> {
		try {
			const waitMs = scheduledAt - Date.now()
			if (waitMs > 0) {
				const stillValid = await this.sleepInterruptible(waitMs, generation)
				if (!stillValid) {
					throw new Boom(this.clearReason, { statusCode: 499 })
				}
			} else if (this.generation !== generation) {
				throw new Boom(this.clearReason, { statusCode: 499 })
			}

			const result = await this.executeWithRetries(entry.task, entry.retries, entry.onBeforeRun, generation)
			entry.resolve(result)
		} catch (error) {
			entry.reject(error)
		} finally {
			this.activeCount--
			this.drain()
		}
	}
}
