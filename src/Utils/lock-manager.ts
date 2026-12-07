import { makeKeyedMutex } from './make-mutex'

/**
 * One unit of locking — a (namespace, id) pair. The `namespace` is usually a
 * {@link SignalDataType} when locking a real record, but the lock manager also
 * accepts internal-use namespaces (e.g. `'__type__'` for per-type batched
 * writes, `'__legacy__'` for backwards compatibility with the string-keyed
 * `transaction(work, key)` API). Internal namespaces are deliberately prefixed
 * to avoid collision with `SignalDataType` values.
 */
export type LockRef = {
	namespace: string
	id: string
}

const refKey = (r: LockRef): string => `${r.namespace}\0${r.id}`

export type LockManager = {
	/** Run `work` while holding the lock on a single ref. */
	withLock<T>(ref: LockRef, work: () => Promise<T> | T): Promise<T>
	/**
	 * Run `work` while holding locks on every ref in `refs`. Locks are acquired
	 * in a deterministic order (sorted by `namespace\0id`) so two callers asking
	 * for an overlapping set never deadlock against each other. Duplicate refs
	 * are coalesced — passing the same ref twice acquires the lock once.
	 */
	withLocks<T>(refs: readonly LockRef[], work: () => Promise<T> | T): Promise<T>
	/**
	 * For diagnostics / tests: true if any work is currently holding a lock on
	 * the given ref. Not for production decision-making — it races with the lock
	 * acquisition path itself.
	 */
	isLocked(ref: LockRef): boolean
}

/**
 * Build a {@link LockManager} on top of the existing {@link makeKeyedMutex}
 * primitive, which cleans up after the final waiter leaves. This module is the canonical
 * lock-acquisition surface for the auth/transaction layer — no other module
 * should instantiate per-key mutexes or `PQueue` maps directly.
 */
export const makeLockManager = (): LockManager => {
	const km = makeKeyedMutex()

	// Track in-flight keys for `isLocked` (a thin counter, not load-bearing).
	const heldCounts = new Map<string, number>()
	const noteHeld = (key: string) => heldCounts.set(key, (heldCounts.get(key) ?? 0) + 1)
	const noteReleased = (key: string) => {
		const next = (heldCounts.get(key) ?? 1) - 1
		if (next <= 0) heldCounts.delete(key)
		else heldCounts.set(key, next)
	}

	const withSingleLock = <T>(key: string, work: () => Promise<T> | T): Promise<T> => {
		return km.mutex(key, async () => {
			noteHeld(key)
			try {
				return await work()
			} finally {
				noteReleased(key)
			}
		})
	}

	const acquireSingleLock = (key: string): Promise<() => void> => {
		return new Promise<() => void>(resolveAcquired => {
			void km.mutex(key, () => {
				noteHeld(key)
				return new Promise<void>(resolveRelease => {
					let released = false
					resolveAcquired(() => {
						if (!released) {
							released = true
							noteReleased(key)
							resolveRelease()
						}
					})
				})
			})
		})
	}

	return {
		withLock: (ref, work) => withSingleLock(refKey(ref), work),
		async withLocks<T>(refs: readonly LockRef[], work: () => Promise<T> | T): Promise<T> {
			if (refs.length === 0) return work()

			// De-duplicate and sort to enforce a global acquisition order across
			// all callers — this is what prevents `withLocks([a, b])` from
			// deadlocking against `withLocks([b, a])`.
			const keys = [...new Set(refs.map(refKey))].sort()
			if (keys.length === 1) {
				return withSingleLock(keys[0]!, work)
			}

			// Iterative acquisition keeps call stack O(1) even for large batch sizes.
			const releases: Array<() => void> = []
			try {
				for (const key of keys) {
					releases.push(await acquireSingleLock(key))
				}

				return await work()
			} finally {
				for (let i = releases.length - 1; i >= 0; i--) {
					releases[i]!()
				}
			}
		},
		isLocked(ref: LockRef): boolean {
			return heldCounts.has(refKey(ref))
		}
	}
}
