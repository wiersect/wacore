import { Boom } from '@hapi/boom'
import type { AnyMessageContent, MiscMessageGenerationOptions, WAMessage } from '../Types'
import { delay } from '../Utils/generics'

export type SchedulerCapableSocket = {
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
}

export type ScheduledJobInfo = {
	id: string
	kind: 'cron' | 'once'
	schedule: string
	active: boolean
}

export type BroadcastOptions = {
	/** Base delay in ms between recipients (default: 1200) */
	delayMs?: number
	/** Random additional jitter in ms (0..jitterMs, default: 500) */
	jitterMs?: number
	/** Optional AbortSignal to stop the broadcast mid-way */
	signal?: AbortSignal
	/** Message options forwarded to `sendMessage` */
	messageOptions?: MiscMessageGenerationOptions
	/** Progress callback invoked after each recipient attempt */
	onProgress?: (completed: number, total: number, jid: string, ok: boolean) => void
}

export type BroadcastResult = {
	sent: string[]
	failed: { jid: string; error: unknown }[]
	aborted: boolean
}

type CronFieldMatcher = (value: number) => boolean

const CRON_UINT_RE = /^\d+$/
const MAX_TIMEOUT_MS = 2_147_483_647

const parseCronField = (field: string, min: number, max: number, fieldName: string): CronFieldMatcher => {
	const parts = field.split(',').map(p => p.trim())
	const allowed = new Set<number>()

	for (const part of parts) {
		if (!part) {
			throw new Boom(`Invalid empty segment in cron ${fieldName} field: "${field}"`, { statusCode: 400 })
		}

		const slashParts = part.split('/')
		if (slashParts.length > 2) {
			throw new Boom(`Invalid step in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
		}

		const rangePart = slashParts[0]!
		const stepPart = slashParts[1]
		if (!rangePart) {
			throw new Boom(`Invalid range in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
		}

		let step = 1
		if (stepPart !== undefined) {
			if (!CRON_UINT_RE.test(stepPart)) {
				throw new Boom(`Invalid step in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
			}

			step = Number(stepPart)
			if (!Number.isInteger(step) || step <= 0) {
				throw new Boom(`Invalid step in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
			}
		}

		let start = min
		let end = max

		if (rangePart === '*') {
			start = min
			end = max
		} else if (rangePart.includes('-')) {
			const dashParts = rangePart.split('-')
			if (dashParts.length !== 2 || !CRON_UINT_RE.test(dashParts[0]!) || !CRON_UINT_RE.test(dashParts[1]!)) {
				throw new Boom(`Invalid range in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
			}

			start = Number(dashParts[0])
			end = Number(dashParts[1])
			if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
				throw new Boom(`Invalid range in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
			}
		} else {
			if (!CRON_UINT_RE.test(rangePart)) {
				throw new Boom(`Invalid value in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
			}

			const exact = Number(rangePart)
			if (!Number.isInteger(exact) || exact < min || exact > max) {
				throw new Boom(`Invalid value in cron ${fieldName} field: "${part}"`, { statusCode: 400 })
			}

			start = exact
			end = stepPart !== undefined ? max : exact
		}

		for (let v = start; v <= end; v += step) {
			allowed.add(v)
		}
	}

	return value => allowed.has(value)
}

const compileCron = (expr: string) => {
	const fields = expr.trim().split(/\s+/)
	if (fields.length !== 5) {
		throw new Boom(`Cron expression must have exactly 5 fields (min hour dom month dow): "${expr}"`, {
			statusCode: 400
		})
	}

	const domField = fields[2]!
	const dowField = fields[4]!
	const matchMinute = parseCronField(fields[0]!, 0, 59, 'minute')
	const matchHour = parseCronField(fields[1]!, 0, 23, 'hour')
	const matchDom = parseCronField(domField, 1, 31, 'dayOfMonth')
	const matchMonth = parseCronField(fields[3]!, 1, 12, 'month')
	const matchDow = parseCronField(dowField, 0, 7, 'dayOfWeek')
	const domIsWildcard = domField === '*'
	const dowIsWildcard = dowField === '*'

	return (date: Date): boolean => {
		const domMatches = matchDom(date.getDate())
		const dow = date.getDay() // 0 = Sunday
		const dowMatches = matchDow(dow) || (dow === 0 && matchDow(7))
		const dayMatches = !domIsWildcard && !dowIsWildcard ? domMatches || dowMatches : domMatches && dowMatches
		return matchMinute(date.getMinutes()) && matchHour(date.getHours()) && matchMonth(date.getMonth() + 1) && dayMatches
	}
}

/**
 * Evaluates a standard 5-field cron expression (`minute hour dayOfMonth month dayOfWeek`)
 * against a `Date` using zero external dependencies.
 */
export const matchesCron = (expr: string, date: Date): boolean => {
	return compileCron(expr)(date)
}

type CronJobEntry = {
	id: string
	expr: string
	matcher: (date: Date) => boolean
	handler: (now: Date) => void | Promise<void>
	lastMinuteKey?: string
}

type OnceJobEntry = {
	id: string
	runAtIso: string
	timer?: ReturnType<typeof setTimeout>
}

/**
 * Zero-dependency 5-field cron job runner, one-shot message scheduler, and safe paced broadcaster.
 */
export class WiersectScheduler {
	private readonly cronJobs = new Map<string, CronJobEntry>()
	private readonly onceJobs = new Map<string, OnceJobEntry>()
	private cronTicker?: ReturnType<typeof setInterval>
	private readonly onError?: (jobId: string, error: unknown) => void

	constructor(
		private readonly sock?: SchedulerCapableSocket,
		options?: { onError?: (jobId: string, error: unknown) => void }
	) {
		this.onError = options?.onError
	}

	private ensureTicker(): void {
		if (this.cronTicker || this.cronJobs.size === 0) {
			return
		}

		this.cronTicker = setInterval(() => {
			this.tickCron(new Date())
		}, 15_000)
		this.cronTicker.unref?.()
	}

	private stopTickerIfIdle(): void {
		if (this.cronJobs.size === 0 && this.cronTicker) {
			clearInterval(this.cronTicker)
			this.cronTicker = undefined
		}
	}

	/**
	 * Evaluates all registered cron jobs against `now` (at most once per calendar minute per job).
	 */
	tickCron(now = new Date()): void {
		const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`
		for (const job of this.cronJobs.values()) {
			if (job.lastMinuteKey === minuteKey) {
				continue
			}

			if (job.matcher(now)) {
				job.lastMinuteKey = minuteKey
				void Promise.resolve(job.handler(now)).catch(error => {
					this.onError?.(job.id, error)
				})
			}
		}
	}

	scheduleCron(id: string, cronExpr: string, handler: (now: Date) => void | Promise<void>): this {
		const matcher = compileCron(cronExpr)
		this.cancel(id)
		this.cronJobs.set(id, {
			id,
			expr: cronExpr,
			matcher,
			handler
		})
		this.ensureTicker()
		return this
	}

	scheduleOnce(id: string, runAt: Date | number, handler: () => void | Promise<void>): this {
		const targetMs = typeof runAt === 'number' ? runAt : runAt.getTime()
		if (!Number.isFinite(targetMs) || Number.isNaN(new Date(targetMs).getTime())) {
			throw new Boom(`Invalid schedule timestamp for job "${id}"`, { statusCode: 400 })
		}

		this.cancel(id)
		const entry: OnceJobEntry = {
			id,
			runAtIso: new Date(targetMs).toISOString()
		}

		const arm = () => {
			const remaining = targetMs - Date.now()
			if (remaining > MAX_TIMEOUT_MS) {
				const hopTimer = setTimeout(() => {
					if (this.onceJobs.get(id) !== entry) {
						return
					}

					arm()
				}, MAX_TIMEOUT_MS)
				hopTimer.unref?.()
				entry.timer = hopTimer
				return
			}

			const timer = setTimeout(
				() => {
					if (this.onceJobs.get(id) !== entry) {
						return
					}

					this.onceJobs.delete(id)
					void Promise.resolve(handler()).catch(error => {
						this.onError?.(id, error)
					})
				},
				Math.max(0, remaining)
			)
			timer.unref?.()
			entry.timer = timer
		}

		this.onceJobs.set(id, entry)
		arm()
		return this
	}

	scheduleMessage(
		id: string,
		runAt: Date | number,
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	): this {
		if (!this.sock) {
			throw new Boom('Scheduler is not bound to a client socket', { statusCode: 400 })
		}

		const sock = this.sock
		return this.scheduleOnce(id, runAt, async () => {
			await sock.sendMessage(jid, content, options)
		})
	}

	/**
	 * Sends a message to multiple JIDs with anti-spam pacing, jitter, progress callbacks,
	 * and graceful `AbortSignal` cancellation.
	 */
	async broadcast(
		jids: string[],
		content: AnyMessageContent,
		options: BroadcastOptions = {}
	): Promise<BroadcastResult> {
		if (!this.sock) {
			throw new Boom('Scheduler is not bound to a client socket', { statusCode: 400 })
		}

		const uniqueJids = Array.from(new Set(jids.filter(Boolean)))
		const delayMs = Math.max(0, options.delayMs ?? 1_200)
		const jitterMs = Math.max(0, options.jitterMs ?? 500)
		const sent: string[] = []
		const failed: { jid: string; error: unknown }[] = []
		let aborted = false

		for (let i = 0; i < uniqueJids.length; i++) {
			if (options.signal?.aborted) {
				aborted = true
				break
			}

			if (i > 0) {
				const jitter = jitterMs > 0 ? Math.floor(Math.random() * (jitterMs + 1)) : 0
				const wait = delayMs + jitter
				if (wait > 0) {
					await delay(wait)
				}

				if (options.signal?.aborted) {
					aborted = true
					break
				}
			}

			const jid = uniqueJids[i]!
			try {
				await this.sock.sendMessage(jid, content, options.messageOptions)
				sent.push(jid)
				options.onProgress?.(i + 1, uniqueJids.length, jid, true)
			} catch (error) {
				failed.push({ jid, error })
				options.onProgress?.(i + 1, uniqueJids.length, jid, false)
			}
		}

		return { sent, failed, aborted }
	}

	cancel(id: string): boolean {
		let removed = false
		if (this.cronJobs.delete(id)) {
			removed = true
			this.stopTickerIfIdle()
		}

		const once = this.onceJobs.get(id)
		if (once) {
			if (once.timer) {
				clearTimeout(once.timer)
			}

			this.onceJobs.delete(id)
			removed = true
		}

		return removed
	}

	listJobs(): ScheduledJobInfo[] {
		const jobs: ScheduledJobInfo[] = []
		for (const job of this.cronJobs.values()) {
			jobs.push({ id: job.id, kind: 'cron', schedule: job.expr, active: true })
		}

		for (const job of this.onceJobs.values()) {
			jobs.push({ id: job.id, kind: 'once', schedule: job.runAtIso, active: true })
		}

		return jobs
	}

	stopAll(): void {
		for (const once of this.onceJobs.values()) {
			if (once.timer) {
				clearTimeout(once.timer)
			}
		}

		this.onceJobs.clear()
		this.cronJobs.clear()
		this.stopTickerIfIdle()
	}
}

export const createWiersectScheduler = (
	sock?: SchedulerCapableSocket,
	options?: { onError?: (jobId: string, error: unknown) => void }
): WiersectScheduler => new WiersectScheduler(sock, options)
