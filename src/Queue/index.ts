import { Boom } from '@hapi/boom'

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
	jid?: string
	retries: number
	resolve: (value: T) => void
	reject: (reason?: unknown) => void
}

const PRIORITY_WEIGHT: Record<QueuePriority, number> = {
	high: 0,
	normal: 1,
	low: 2
}

const sleepUnref = (ms: number) =>
	new Promise<void>(resolve => {
		if (ms <= 0) {
			resolve()
			return
		}

		const timer = setTimeout(resolve, ms)
		timer.unref?.()
	})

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
	private lastFinishedAt = 0
	private seqCounter = 0
	private completedCount = 0
	private failedCount = 0
	private retriedCount = 0
	private readonly lastChatSendAt = new Map<string, number>()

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
	}

	resume(): void {
		if (!this.paused) {
			return
		}

		this.paused = false
		this.drain()
	}

	clear(reason = 'Send queue cleared'): void {
		const err = new Boom(reason, { statusCode: 499 })
		const pending = this.queue.splice(0, this.queue.length)
		for (const entry of pending) {
			entry.reject(err)
		}
	}

	enqueue<T>(task: () => Promise<T>, hooks?: QueueEnqueueOptions): Promise<T> {
		const retries = Math.max(0, hooks?.retries ?? this.maxRetries)

		if (!this.enabled) {
			return this.executeWithRetries(task, retries, hooks?.onBeforeRun)
		}

		const priorityWeight = PRIORITY_WEIGHT[hooks?.priority ?? 'normal']
		return new Promise<T>((resolve, reject) => {
			const entry: QueueEntry<unknown> = {
				task,
				onBeforeRun: hooks?.onBeforeRun,
				priorityWeight,
				seq: ++this.seqCounter,
				jid: hooks?.jid,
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

	private async executeWithRetries<T>(
		task: () => Promise<T>,
		maxRetries: number,
		onBeforeRun?: () => Promise<void>
	): Promise<T> {
		let attempt = 0
		while (true) {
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
				await sleepUnref(backoff)
			}
		}
	}

	private drain(): void {
		if (this.paused) {
			return
		}

		while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
			const entry = this.queue.shift()!
			this.activeCount++
			void this.runEntry(entry)
		}
	}

	private async runEntry(entry: QueueEntry<unknown>): Promise<void> {
		try {
			const now = Date.now()
			let waitMs = 0

			if (this.lastFinishedAt > 0) {
				const jitter = this.jitterMs > 0 ? Math.floor(Math.random() * (this.jitterMs + 1)) : 0
				const globalTarget = this.minDelayMs + jitter
				const elapsedGlobal = now - this.lastFinishedAt
				if (elapsedGlobal < globalTarget) {
					waitMs = Math.max(waitMs, globalTarget - elapsedGlobal)
				}
			}

			if (this.perChatMinDelayMs > 0 && entry.jid) {
				const lastForChat = this.lastChatSendAt.get(entry.jid)
				if (lastForChat !== undefined) {
					const elapsedChat = now - lastForChat
					if (elapsedChat < this.perChatMinDelayMs) {
						waitMs = Math.max(waitMs, this.perChatMinDelayMs - elapsedChat)
					}
				}
			}

			if (waitMs > 0) {
				await sleepUnref(waitMs)
			}

			const result = await this.executeWithRetries(entry.task, entry.retries, entry.onBeforeRun)
			const finishedAt = Date.now()
			this.lastFinishedAt = finishedAt
			if (entry.jid) {
				this.lastChatSendAt.set(entry.jid, finishedAt)
				if (this.lastChatSendAt.size > 2000) {
					const oldest = this.lastChatSendAt.keys().next().value
					if (oldest !== undefined) {
						this.lastChatSendAt.delete(oldest)
					}
				}
			}

			entry.resolve(result)
		} catch (error) {
			this.lastFinishedAt = Date.now()
			entry.reject(error)
		} finally {
			this.activeCount--
			this.drain()
		}
	}
}
