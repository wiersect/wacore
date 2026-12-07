import { promises as fs } from 'node:fs'
import { dirname, extname } from 'node:path'
import {
	type DocumentCollection,
	type SqlExecutor,
	useDocumentAuthState,
	useHttpKvAuthState,
	useSqlAuthState
} from '../Adapters'
import { type RedisCommandExecutor, useRedisAuthState } from '../Redis'
import type { AuthenticationState, SignalDataSet, SignalDataTypeMap } from '../Types'
import { initAuthCreds } from '../Utils/auth-utils'
import type { ILogger } from '../Utils/logger'
import { migrateAuthState } from '../Utils/migrate-auth-state'
import { useMultiFileAuthState } from '../Utils/use-multi-file-auth-state'
import { useSqliteAuthState } from '../Utils/use-sqlite-auth-state'
import { useEncryptedVaultAuthState, type VaultKdfOptions } from '../Vault'

export type WiersectSessionBackend =
	'memory' | 'sqlite' | 'folder' | 'vault' | 'redis' | 'postgres' | 'mysql' | 'mongo' | 'http-kv'

export type WiersectSessionTarget =
	| string
	| { type: 'memory' }
	| {
			type: 'redis'
			url?: string
			client?: RedisCommandExecutor
			prefix?: string
			ttlSec?: number
			/** Optional existing multi-file auth folder to migrate into Redis on first boot */
			migrateFromFolder?: string
			logger?: ILogger
	  }
	| {
			type: 'postgres' | 'mysql'
			executor: SqlExecutor
			sessionId?: string
			tablePrefix?: string
			autoCreateTables?: boolean
			ownsExecutor?: boolean
			migrateFromFolder?: string
			logger?: ILogger
	  }
	| {
			type: 'mongo'
			collection: DocumentCollection
			sessionId?: string
			close?: () => Promise<void> | void
			migrateFromFolder?: string
			logger?: ILogger
	  }
	| {
			type: 'http-kv'
			baseUrl: string
			apiKey?: string
			namespace?: string
			headers?: Record<string, string>
			fetchImpl?: typeof fetch
			migrateFromFolder?: string
			logger?: ILogger
	  }
	| {
			type: 'sqlite'
			dbPath: string
			/** Optional existing multi-file auth folder to migrate automatically on first boot */
			migrateFromFolder?: string
			logger?: ILogger
	  }
	| {
			type: 'vault'
			filePath: string
			passphrase: string | Buffer
			flushDebounceMs?: number
			kdf?: VaultKdfOptions
			/** Optional existing multi-file auth folder to migrate into the encrypted vault on first boot */
			migrateFromFolder?: string
			logger?: ILogger
	  }
	| { type: 'folder'; folder: string }

export type WiersectAuthHandle = {
	state: AuthenticationState
	saveCreds: () => Promise<void>
	close: () => void | Promise<void>
	backend: WiersectSessionBackend
}

const SQLITE_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3'])

const pathExists = async (targetPath: string): Promise<boolean> => {
	try {
		await fs.access(targetPath)
		return true
	} catch {
		return false
	}
}

const maybeMigrateFolder = async (
	folder: string | undefined,
	targetState: AuthenticationState,
	saveCreds: () => Promise<void>,
	logger?: ILogger
): Promise<void> => {
	if (!folder || targetState.creds.registered || Boolean(targetState.creds.me?.id) || !(await pathExists(folder))) {
		return
	}

	const legacy = await useMultiFileAuthState(folder)
	if (legacy.state.creds.registered || legacy.state.creds.me?.id) {
		await migrateAuthState({
			from: legacy.state,
			to: targetState,
			logger
		})
		await saveCreds()
	}
}

const migrateOrClose = async (
	handle: { state: AuthenticationState; saveCreds: () => Promise<void>; close: () => void | Promise<void> },
	folder: string | undefined,
	logger?: ILogger
): Promise<void> => {
	try {
		await maybeMigrateFolder(folder, handle.state, handle.saveCreds, logger)
	} catch (error) {
		try {
			await handle.close()
		} catch {
			// Best-effort cleanup so original migration error propagates
		}

		throw error
	}
}

/**
 * Creates a pure in-memory `AuthenticationState` with zero disk I/O.
 * Ideal for ephemeral bots, automated tests, and serverless sandboxes.
 */
export const useMemoryAuthState = (): WiersectAuthHandle => {
	const creds = initAuthCreds()
	const buckets = new Map<string, Map<string, unknown>>()

	const getBucket = (type: string): Map<string, unknown> => {
		let bucket = buckets.get(type)
		if (!bucket) {
			bucket = new Map()
			buckets.set(type, bucket)
		}

		return bucket
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const bucket = buckets.get(type)
			const data: { [id: string]: SignalDataTypeMap[T] } = {}
			if (!bucket) {
				return data
			}

			for (const id of ids) {
				if (bucket.has(id)) {
					data[id] = bucket.get(id) as SignalDataTypeMap[T]
				}
			}

			return data
		},
		set: async (data: SignalDataSet) => {
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				const bucket = getBucket(category)
				for (const [id, value] of Object.entries(entries)) {
					if (value === null || value === undefined) {
						bucket.delete(id)
					} else {
						bucket.set(id, value)
					}
				}
			}
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const bucket = buckets.get(type)
			if (!bucket) {
				return
			}

			for (const [id, value] of bucket.entries()) {
				yield [id, value as SignalDataTypeMap[T]] as const
			}
		},
		async *listIds(type) {
			const bucket = buckets.get(type)
			if (!bucket) {
				return
			}

			for (const id of bucket.keys()) {
				yield id
			}
		},
		clear: async () => {
			buckets.clear()
		}
	}

	return {
		state: { creds, keys },
		saveCreds: async () => {},
		close: () => {
			buckets.clear()
		},
		backend: 'memory'
	}
}

/**
 * Unified `@wiersect/wacore` auth state loader supporting 9 backends:
 * - `':memory:'` or `{ type: 'memory' }` -> ephemeral in-memory store
 * - `'redis://...'` / `'rediss://...'` or `{ type: 'redis', ... }` -> zero-dep RESP2 TCP/TLS Redis
 * - `{ type: 'postgres' | 'mysql', executor, ... }` -> multi-tenant SQL adapter
 * - `{ type: 'mongo', collection, ... }` -> multi-tenant Document / MongoDB adapter
 * - `{ type: 'http-kv', baseUrl, ... }` -> Edge / Serverless REST KV adapter
 * - `{ type: 'vault', filePath, passphrase, migrateFromFolder? }` -> AES-256-GCM + scrypt encrypted vault
 * - `'./session.db'` (`*.db`, `*.sqlite`, `*.sqlite3`) or `{ type: 'sqlite', dbPath, migrateFromFolder? }` -> WAL SQLite
 * - `'./session'` or `{ type: 'folder', folder }` -> atomic multi-file directory store
 */
export const useWiersectAuthState = async (target: WiersectSessionTarget): Promise<WiersectAuthHandle> => {
	if (target === ':memory:' || (typeof target === 'object' && target.type === 'memory')) {
		return useMemoryAuthState()
	}

	const isRedisString = typeof target === 'string' && /^rediss?:\/\//i.test(target)
	if (isRedisString || (typeof target === 'object' && target.type === 'redis')) {
		const opts = typeof target === 'string' ? { url: target } : target
		const redisAuth = await useRedisAuthState({
			url: opts.url,
			client: 'client' in opts ? opts.client : undefined,
			prefix: 'prefix' in opts ? opts.prefix : undefined,
			ttlSec: 'ttlSec' in opts ? opts.ttlSec : undefined
		})
		await migrateOrClose(
			redisAuth,
			'migrateFromFolder' in opts ? opts.migrateFromFolder : undefined,
			'logger' in opts ? opts.logger : undefined
		)
		return {
			state: redisAuth.state,
			saveCreds: redisAuth.saveCreds,
			close: redisAuth.close,
			backend: 'redis'
		}
	}

	if (typeof target === 'object' && (target.type === 'postgres' || target.type === 'mysql')) {
		const sqlAuth = await useSqlAuthState({
			dialect: target.type,
			executor: target.executor,
			sessionId: target.sessionId,
			tablePrefix: target.tablePrefix,
			autoCreateTables: target.autoCreateTables,
			ownsExecutor: target.ownsExecutor
		})
		await migrateOrClose(sqlAuth, target.migrateFromFolder, target.logger)
		return {
			state: sqlAuth.state,
			saveCreds: sqlAuth.saveCreds,
			close: sqlAuth.close,
			backend: target.type
		}
	}

	if (typeof target === 'object' && target.type === 'mongo') {
		const docAuth = await useDocumentAuthState({
			collection: target.collection,
			sessionId: target.sessionId,
			close: target.close
		})
		await migrateOrClose(docAuth, target.migrateFromFolder, target.logger)
		return {
			state: docAuth.state,
			saveCreds: docAuth.saveCreds,
			close: docAuth.close,
			backend: 'mongo'
		}
	}

	if (typeof target === 'object' && target.type === 'http-kv') {
		const kvAuth = await useHttpKvAuthState({
			baseUrl: target.baseUrl,
			apiKey: target.apiKey,
			namespace: target.namespace,
			headers: target.headers,
			fetchImpl: target.fetchImpl
		})
		await migrateOrClose(kvAuth, target.migrateFromFolder, target.logger)
		return {
			state: kvAuth.state,
			saveCreds: kvAuth.saveCreds,
			close: kvAuth.close,
			backend: 'http-kv'
		}
	}

	if (typeof target === 'object' && target.type === 'vault') {
		const vault = await useEncryptedVaultAuthState({
			filePath: target.filePath,
			passphrase: target.passphrase,
			flushDebounceMs: target.flushDebounceMs,
			kdf: target.kdf
		})
		await migrateOrClose(vault, target.migrateFromFolder, target.logger)
		return {
			state: vault.state,
			saveCreds: vault.saveCreds,
			close: vault.close,
			backend: 'vault'
		}
	}

	const isSqliteString = typeof target === 'string' && SQLITE_EXTENSIONS.has(extname(target).toLowerCase())
	if (isSqliteString || (typeof target === 'object' && target.type === 'sqlite')) {
		const dbPath = typeof target === 'string' ? target : target.dbPath
		const migrateFromFolder = typeof target === 'object' ? target.migrateFromFolder : undefined
		const logger = typeof target === 'object' ? target.logger : undefined

		if (dbPath !== ':memory:') {
			await fs.mkdir(dirname(dbPath), { recursive: true })
		}

		const sqlite = await useSqliteAuthState({ dbPath })
		await migrateOrClose(sqlite, migrateFromFolder, logger)
		return {
			state: sqlite.state,
			saveCreds: sqlite.saveCreds,
			close: sqlite.close,
			backend: 'sqlite'
		}
	}

	const folder = typeof target === 'string' ? target : target.type === 'folder' ? target.folder : './wiersect-session'
	await fs.mkdir(folder, { recursive: true })
	const multiFile = await useMultiFileAuthState(folder)
	return {
		state: multiFile.state,
		saveCreds: multiFile.saveCreds,
		close: () => {},
		backend: 'folder'
	}
}
