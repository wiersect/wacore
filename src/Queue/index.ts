import { Boom } from '@hapi/boom'

export type WiersectQueueOptions = {
	/** Enable or disable queuing/rate-limiting (default: true) */
	enabled?: boolean
	/** Minimum delay in milliseconds between consecutive outgoing sends (default: 350) */
	minDelayMs?: number
	/** Additional random jitter in milliseconds (0..jitterMs) for human-like pacing (default: 250) */
	jitterMs?: number
	/** Maximum concurrent outgoing tasks (default: 1) */
	maxConcurrent?: number
	/** Optional typing indicator duration in ms before sending messages (default: 0) */
	simulateTypingMs?: number
}

type QueueEntry<T> = {
	task: () => Promise<T>
	onBeforeRun?: () => Promise<void>
	resolve: (value: T) => void
	reject: (reason?: unknown) => void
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
 * Anti-spam outgoing send queue with configurable minimum delay, random jitter,
 * concurrency cap, and pause/resume controls.
 */
export class WiersectSendQueue {
	readonly enabled: boolean
	readonly minDelayMs: number
	readonly jitterMs: number
	readonly maxConcurrent: number
	readonly simulateTypingMs: number

	private queue: QueueEntry<unknown>[] = []
	private activeCount = 0
	private paused = false
	private lastFinishedAt = 0

	constructor(options: WiersectQueueOptions = {}) {
		this.enabled = options.enabled !== false
		this.minDelayMs = Math.max(0, options.minDelayMs ?? 350)
		this.jitterMs = Math.max(0, options.jitterMs ?? 250)
		this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 1)
		this.simulateTypingMs = Math.max(0, options.simulateTypingMs ?? 0)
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

	enqueue<T>(task: () => Promise<T>, hooks?: { onBeforeRun?: () => Promise<void> }): Promise<T> {
		if (!this.enabled) {
			return (async () => {
				await hooks?.onBeforeRun?.()
				return task()
			})()
		}

		return new Promise<T>((resolve, reject) => {
			this.queue.push({
				task,
				onBeforeRun: hooks?.onBeforeRun,
				resolve: resolve as (value: unknown) => void,
				reject
			})
			this.drain()
		})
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
			if (this.lastFinishedAt > 0) {
				const jitter = this.jitterMs > 0 ? Math.floor(Math.random() * (this.jitterMs + 1)) : 0
				const targetDelay = this.minDelayMs + jitter
				const elapsed = Date.now() - this.lastFinishedAt
				if (elapsed < targetDelay) {
					await sleepUnref(targetDelay - elapsed)
				}
			}

			if (entry.onBeforeRun) {
				await entry.onBeforeRun()
			}

			const result = await entry.task()
			this.lastFinishedAt = Date.now()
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
