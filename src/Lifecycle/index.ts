import type { ReconnectContext, ReconnectPolicy } from '../Types'
import { DisconnectReason } from '../Types'

const FATAL_CODES = new Set<number>([
	DisconnectReason.loggedOut,
	DisconnectReason.forbidden,
	DisconnectReason.connectionReplaced,
	DisconnectReason.multideviceMismatch
])

export type SmartReconnectOptions = {
	/** Maximum consecutive reconnect attempts before stopping (default: 15) */
	maxAttempts?: number
	/** Base exponential backoff delay in ms (default: 1000) */
	baseDelayMs?: number
	/** Maximum backoff delay cap in ms (default: 30_000) */
	maxDelayMs?: number
	/** Random jitter added to backoff in ms (default: 300) */
	jitterMs?: number
	/** Optional callback invoked before each scheduled reconnect attempt */
	onReconnectAttempt?: (context: ReconnectContext & { delayMs: number }) => void
	/** Optional callback invoked when reconnecting stops permanently */
	onFatalDisconnect?: (context: ReconnectContext) => void
}

/**
 * Smart reconnect policy for `@wiersect/wacore`:
 * - Reconnects immediately (`0ms`) on `515` (`restartRequired`, e.g. right after pairing).
 * - Stops permanently on local disconnect (`disconnect()`/`logout()`), fatal codes (`401`, `403`, `440`, `411`),
 *   unpaired sessions, or after exceeding `maxAttempts`.
 * - Uses capped exponential backoff + random jitter for transient drops.
 */
export const createSmartReconnectPolicy = (options: SmartReconnectOptions = {}): ReconnectPolicy => {
	const maxAttempts = Math.max(1, options.maxAttempts ?? 15)
	const baseDelayMs = Math.max(50, options.baseDelayMs ?? 1000)
	const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 30_000)
	const jitterMs = Math.max(0, options.jitterMs ?? 300)

	return (context: ReconnectContext): number | false => {
		if (context.statusCode === DisconnectReason.restartRequired) {
			options.onReconnectAttempt?.({ ...context, delayMs: 0 })
			return 0
		}

		if (
			context.initiatedBy === 'local' ||
			!context.isLoggedIn ||
			(context.statusCode !== undefined && FATAL_CODES.has(context.statusCode)) ||
			context.attempt > maxAttempts
		) {
			options.onFatalDisconnect?.(context)
			return false
		}

		const exponent = Math.min(Math.max(context.attempt - 1, 0), 8)
		const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** exponent)
		const jitter = jitterMs > 0 ? Math.floor(Math.random() * (jitterMs + 1)) : 0
		const delayMs = backoff + jitter

		options.onReconnectAttempt?.({ ...context, delayMs })
		return delayMs
	}
}
