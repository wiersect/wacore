import type { WiersectAuthHandle } from '../Session'
import type { AuthenticationState, SignalDataSet, SignalDataTypeMap } from '../Types'

export type WriteBehindAuthOptions = {
	/** Coalescing window in ms before flushing pending mutations to the backing store (default: 50) */
	flushIntervalMs?: number
	/** Trigger an immediate flush when total dirty keys reach this threshold (default: 200) */
	maxPendingWrites?: number
	/** Optional error callback when a background flush fails */
	onFlushError?: (error: unknown) => void
}

export type WriteBehindAuthHandle = WiersectAuthHandle & {
	/** Force-flushes all buffered Signal key mutations to the backing store immediately */
	flush: () => Promise<void>
	/** Current count of coalesced dirty keys awaiting flush */
	pendingCount: () => number
	/** Total number of batch flushes executed */
	flushCount: () => number
}

/**
 * Wraps any `WiersectAuthHandle` with a read-through hot cache and coalesced
 * asynchronous write-behind buffer so bursty Signal key writes never stall the hot path.
 */
export const createWriteBehindAuthState = (
	backing: WiersectAuthHandle,
	options: WriteBehindAuthOptions = {}
): WriteBehindAuthHandle => {
	const flushIntervalMs = Math.max(0, options.flushIntervalMs ?? 50)
	const maxPendingWrites = Math.max(1, options.maxPendingWrites ?? 200)

	const hotCache = new Map<string, Map<string, unknown>>()
	const dirtyBuffer = new Map<keyof SignalDataTypeMap, Map<string, unknown>>()

	let flushTimer: ReturnType<typeof setTimeout> | undefined
	let flushChain: Promise<void> = Promise.resolve()
	let totalFlushes = 0
	let dirtyKeyCount = 0
	let clearGeneration = 0
	let inFlightClears = 0
	let closed = false

	const getHotBucket = (type: string): Map<string, unknown> => {
		let bucket = hotCache.get(type)
		if (!bucket) {
			bucket = new Map()
			hotCache.set(type, bucket)
		}

		return bucket
	}

	const getDirtyBucket = (type: keyof SignalDataTypeMap): Map<string, unknown> => {
		let bucket = dirtyBuffer.get(type)
		if (!bucket) {
			bucket = new Map()
			dirtyBuffer.set(type, bucket)
		}

		return bucket
	}

	const drainDirtySnapshot = (): SignalDataSet | undefined => {
		if (dirtyBuffer.size === 0) {
			return undefined
		}

		const batch: SignalDataSet = {}
		for (const [category, entries] of dirtyBuffer.entries()) {
			if (entries.size > 0) {
				;(batch as Record<string, Record<string, unknown>>)[category] = Object.fromEntries(entries.entries())
			}
		}

		dirtyBuffer.clear()
		dirtyKeyCount = 0
		return Object.keys(batch).length > 0 ? batch : undefined
	}

	const recomputeDirtyCount = (): void => {
		let count = 0
		for (const entries of dirtyBuffer.values()) {
			count += entries.size
		}

		dirtyKeyCount = count
	}

	const restoreBatchToDirty = (batch: SignalDataSet): void => {
		for (const category of Object.keys(batch) as (keyof SignalDataTypeMap)[]) {
			const entries = batch[category]
			if (!entries) {
				continue
			}

			const dirty = getDirtyBucket(category)
			for (const [id, value] of Object.entries(entries)) {
				if (!dirty.has(id)) {
					dirty.set(id, value)
				}
			}
		}

		recomputeDirtyCount()
	}

	const pruneNullTombstones = (batch: SignalDataSet): void => {
		for (const category of Object.keys(batch) as (keyof SignalDataTypeMap)[]) {
			const entries = batch[category]
			if (!entries) {
				continue
			}

			const hot = hotCache.get(category)
			if (!hot) {
				continue
			}

			const dirty = dirtyBuffer.get(category)
			for (const [id, value] of Object.entries(entries)) {
				if ((value === null || value === undefined) && !dirty?.has(id) && hot.get(id) === null) {
					hot.delete(id)
				}
			}
		}
	}

	const flush = async (): Promise<void> => {
		if (flushTimer) {
			clearTimeout(flushTimer)
			flushTimer = undefined
		}

		const scheduledGen = clearGeneration
		const run = async () => {
			if (scheduledGen !== clearGeneration) {
				return
			}

			const batch = drainDirtySnapshot()
			if (!batch) {
				return
			}

			try {
				await backing.state.keys.set(batch)
			} catch (error) {
				if (scheduledGen === clearGeneration) {
					restoreBatchToDirty(batch)
				}

				throw error
			}

			pruneNullTombstones(batch)
			totalFlushes++
		}

		const next = flushChain.then(run, run)
		flushChain = next.catch(() => {})
		await next
	}

	const scheduleFlush = (): void => {
		if (closed) {
			return
		}

		if (flushIntervalMs === 0 || dirtyKeyCount >= maxPendingWrites) {
			void flush().catch(err => options.onFlushError?.(err))
			return
		}

		if (flushTimer) {
			return
		}

		flushTimer = setTimeout(() => {
			flushTimer = undefined
			void flush().catch(err => options.onFlushError?.(err))
		}, flushIntervalMs)
		flushTimer.unref?.()
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const result: { [id: string]: SignalDataTypeMap[T] } = {}
			const missing: string[] = []
			const hot = hotCache.get(type)
			const dirty = dirtyBuffer.get(type)

			for (const id of ids) {
				if (dirty?.has(id)) {
					const val = dirty.get(id)
					if (val !== null && val !== undefined) {
						result[id] = val as SignalDataTypeMap[T]
					}

					continue
				}

				if (hot?.has(id)) {
					const val = hot.get(id)
					if (val !== null && val !== undefined) {
						result[id] = val as SignalDataTypeMap[T]
					}

					continue
				}

				missing.push(id)
			}

			if (missing.length > 0) {
				if (inFlightClears > 0) {
					await flushChain
				}

				const genBeforeRead = clearGeneration
				const loaded = await backing.state.keys.get(type, missing)
				const cacheBucket = getHotBucket(type)
				const currentDirty = dirtyBuffer.get(type)
				for (const id of missing) {
					const value = loaded[id]
					if (value !== undefined) {
						if (genBeforeRead === clearGeneration && inFlightClears === 0 && !currentDirty?.has(id)) {
							cacheBucket.set(id, value)
						}

						result[id] = value
					}
				}
			}

			return result
		},
		set: async (data: SignalDataSet) => {
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				const hot = getHotBucket(category)
				const dirty = getDirtyBucket(category)
				for (const [id, value] of Object.entries(entries)) {
					if (!dirty.has(id)) {
						dirtyKeyCount++
					}

					if (value === null || value === undefined) {
						hot.set(id, null)
						dirty.set(id, null)
					} else {
						hot.set(id, value)
						dirty.set(id, value)
					}
				}
			}

			scheduleFlush()
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			await flushChain
			const initialDirty = new Map(dirtyBuffer.get(type) ?? [])
			const seen = new Set<string>()
			if (backing.state.keys.list) {
				for await (const [id, backingValue] of backing.state.keys.list(type)) {
					seen.add(id)
					const liveDirty = dirtyBuffer.get(type)
					if (liveDirty?.has(id)) {
						const val = liveDirty.get(id)
						if (val !== null && val !== undefined) {
							yield [id, val as SignalDataTypeMap[T]] as const
						}

						continue
					}

					if (initialDirty.has(id)) {
						const val = initialDirty.get(id)
						if (val !== null && val !== undefined) {
							yield [id, val as SignalDataTypeMap[T]] as const
						}

						continue
					}

					yield [id, backingValue] as const
				}
			}

			const mergedDirty = new Map(initialDirty)
			const liveDirty = dirtyBuffer.get(type)
			if (liveDirty) {
				for (const [id, val] of liveDirty.entries()) {
					mergedDirty.set(id, val)
				}
			}

			for (const [id, val] of mergedDirty.entries()) {
				if (!seen.has(id) && val !== null && val !== undefined) {
					yield [id, val as SignalDataTypeMap[T]] as const
				}
			}
		},
		async *listIds(type) {
			await flushChain
			const initialDirty = new Map(dirtyBuffer.get(type) ?? [])
			const seen = new Set<string>()
			if (backing.state.keys.listIds) {
				for await (const id of backing.state.keys.listIds(type)) {
					seen.add(id)
					const liveDirty = dirtyBuffer.get(type)
					if (liveDirty?.has(id)) {
						const val = liveDirty.get(id)
						if (val !== null && val !== undefined) {
							yield id
						}

						continue
					}

					if (initialDirty.has(id)) {
						const val = initialDirty.get(id)
						if (val !== null && val !== undefined) {
							yield id
						}

						continue
					}

					yield id
				}
			}

			const mergedDirty = new Map(initialDirty)
			const liveDirty = dirtyBuffer.get(type)
			if (liveDirty) {
				for (const [id, val] of liveDirty.entries()) {
					mergedDirty.set(id, val)
				}
			}

			for (const [id, val] of mergedDirty.entries()) {
				if (!seen.has(id) && val !== null && val !== undefined) {
					yield id
				}
			}
		},
		clear: async () => {
			if (flushTimer) {
				clearTimeout(flushTimer)
				flushTimer = undefined
			}

			clearGeneration++
			hotCache.clear()
			dirtyBuffer.clear()
			dirtyKeyCount = 0
			inFlightClears++

			const runClear = async () => {
				try {
					await backing.state.keys.clear?.()
				} finally {
					inFlightClears--
				}
			}

			const next = flushChain.then(runClear, runClear)
			flushChain = next.catch(() => {})
			await next
		}
	}

	return {
		state: {
			creds: backing.state.creds,
			keys
		},
		saveCreds: async () => {
			await flush()
			await backing.saveCreds()
		},
		flush,
		pendingCount: () => dirtyKeyCount,
		flushCount: () => totalFlushes,
		close: async () => {
			if (closed) {
				return
			}

			closed = true
			await flush()
			await backing.close()
		},
		backend: backing.backend
	}
}

export type CompositeAuthStateConfig = {
	/** Primary backend storing `creds` (and used as default for unrouted key categories) */
	credsBackend: WiersectAuthHandle
	/** Optional separate default backend for Signal key categories not listed in `routes` */
	defaultKeysBackend?: WiersectAuthHandle
	/** Per-category Signal key routing map (e.g. `session`/`identity-key` -> Vault, `pre-key`/`lid-mapping` -> Redis) */
	routes?: Partial<Record<keyof SignalDataTypeMap, WiersectAuthHandle>>
}

/**
 * Multi-backend composite persistence router (`createCompositeAuthState`).
 * Routes `creds` and each `SignalDataTypeMap` category to specialized storage backends
 * (e.g. AES-256-GCM Vault for sensitive keys + Redis/SQLite for high-churn keys).
 */
export const createCompositeAuthState = (config: CompositeAuthStateConfig): WiersectAuthHandle => {
	const fallback = config.defaultKeysBackend ?? config.credsBackend
	const routes = config.routes ?? {}

	const resolveBackend = (type: keyof SignalDataTypeMap): WiersectAuthHandle => routes[type] ?? fallback

	const uniqueBackends = (): WiersectAuthHandle[] => {
		const set = new Set<WiersectAuthHandle>([config.credsBackend, fallback])
		for (const target of Object.values(routes)) {
			if (target) {
				set.add(target)
			}
		}

		return Array.from(set)
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			return resolveBackend(type).state.keys.get(type, ids)
		},
		set: async (data: SignalDataSet) => {
			const grouped = new Map<WiersectAuthHandle, SignalDataSet>()
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				const backend = resolveBackend(category)
				let bucket = grouped.get(backend)
				if (!bucket) {
					bucket = {}
					grouped.set(backend, bucket)
				}

				;(bucket as Record<string, unknown>)[category] = entries
			}

			await Promise.all(Array.from(grouped.entries()).map(([backend, batch]) => backend.state.keys.set(batch)))
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const target = resolveBackend(type).state.keys
			if (target.list) {
				yield* target.list(type)
			}
		},
		async *listIds(type) {
			const target = resolveBackend(type).state.keys
			if (target.listIds) {
				yield* target.listIds(type)
			}
		},
		clear: async () => {
			await Promise.all(uniqueBackends().map(b => b.state.keys.clear?.()))
		}
	}

	return {
		state: {
			creds: config.credsBackend.state.creds,
			keys
		},
		saveCreds: async () => {
			await config.credsBackend.saveCreds()
		},
		close: async () => {
			await Promise.all(uniqueBackends().map(b => b.close()))
		},
		backend: config.credsBackend.backend
	}
}
