import type BetterSqlite3Module from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export type SqliteDatabase = BetterSqlite3Module.Database
export type SqliteDatabaseTarget = string | SqliteDatabase

type DatabaseConstructor = typeof BetterSqlite3Module

export type SqliteSnapshotHandle = {
	load: <T>() => T | undefined
	save: (data: unknown) => void
	close: () => void
}

const CREATE_SNAPSHOT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS wiersect_engine_snapshots (
	namespace TEXT PRIMARY KEY,
	payload TEXT NOT NULL,
	updated_at INTEGER NOT NULL
);
`

async function loadBetterSqlite3(): Promise<DatabaseConstructor> {
	try {
		const mod = (await import('better-sqlite3')) as unknown as { default?: DatabaseConstructor } & DatabaseConstructor
		return mod.default ?? mod
	} catch (error) {
		const err = new Error(
			'`better-sqlite3` is required for SQLite engine persistence. Install it with `npm install better-sqlite3`.'
		)
		;(err as { cause?: unknown }).cause = error
		throw err
	}
}

/**
 * Opens or attaches to a `better-sqlite3` database (WAL mode + busy_timeout) and returns
 * a namespaced snapshot persistence handle for stateful bot engines (`Rbac`, `Economy`, `Cart`).
 */
export const openSqliteSnapshotTable = async (
	dbPathOrHandle: SqliteDatabaseTarget,
	namespace: string
): Promise<SqliteSnapshotHandle> => {
	let db: SqliteDatabase
	let ownsDb = false

	if (typeof dbPathOrHandle === 'string') {
		const DatabaseCtor = await loadBetterSqlite3()
		if (dbPathOrHandle !== ':memory:') {
			mkdirSync(dirname(dbPathOrHandle), { recursive: true })
		}

		db = new DatabaseCtor(dbPathOrHandle)
		ownsDb = true
		if (dbPathOrHandle !== ':memory:') {
			db.pragma('journal_mode = WAL')
		}

		db.pragma('busy_timeout = 5000')
	} else {
		db = dbPathOrHandle
	}

	db.exec(CREATE_SNAPSHOT_TABLE_SQL)
	const selectStmt = db.prepare('SELECT payload FROM wiersect_engine_snapshots WHERE namespace = ?')
	const upsertStmt = db.prepare(
		'INSERT INTO wiersect_engine_snapshots (namespace, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(namespace) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at'
	)

	let closed = false

	return {
		load<T>(): T | undefined {
			if (closed) {
				return undefined
			}

			const row = selectStmt.get(namespace) as { payload?: string } | undefined
			if (!row?.payload) {
				return undefined
			}

			try {
				return JSON.parse(row.payload) as T
			} catch {
				return undefined
			}
		},
		save(data: unknown): void {
			if (closed) {
				return
			}

			upsertStmt.run(namespace, JSON.stringify(data), Date.now())
		},
		close(): void {
			if (closed) {
				return
			}

			closed = true
			if (ownsDb) {
				db.close()
			}
		}
	}
}
