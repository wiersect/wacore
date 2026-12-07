/**
 * Stage 5 — `useSqliteAuthState` smoke test.
 *
 * Covers:
 *   - in-memory open, schema creation;
 *   - creds round-trip;
 *   - multi-type set lands as ONE atomic transaction;
 *   - get/set/delete on signal records;
 *   - list/listIds enumeration;
 *   - close+reopen preserves state.
 *
 * Uses `':memory:'` databases (better-sqlite3 supports them) so tests run
 * without touching the filesystem and don't need cleanup.
 */
import type { SignalDataTypeMap } from '../../Types'
import { useSqliteAuthState } from '../../Utils/use-sqlite-auth-state'

// Return the precise `session` value type so call sites don't need an
// `as any` to satisfy `state.keys.set({ session: { ... } })`. Buffer is a
// Uint8Array at runtime; the cast is purely to widen one to the other for
// TypeScript's mapped-type machinery.
const sampleSession = (b: number): SignalDataTypeMap['session'] => Buffer.from([b])

describe('useSqliteAuthState', () => {
	const closers: Array<() => void> = []
	const openSqlite = async (dbPath: string) => {
		const res = await useSqliteAuthState({ dbPath })
		closers.push(() => {
			try {
				res.close()
			} catch {}
		})
		return res
	}

	afterEach(() => {
		for (const fn of closers.splice(0, closers.length).reverse()) {
			fn()
		}
	})

	it('opens an in-memory database and accepts an in-process creds mutation', async () => {
		const { state, saveCreds } = await openSqlite(':memory:')
		state.creds.advSecretKey = 'sentinel'
		await saveCreds()

		expect(state.creds.advSecretKey).toBe('sentinel')
	})

	it('persists creds across open/close on a file-backed db', async () => {
		const { tmpdir } = await import('os')
		const { join } = await import('path')
		const { promises: fs } = await import('fs')
		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-sqlite-test-'))
		const path = join(dir, 'auth.db')

		try {
			const a = await openSqlite(path)
			a.state.creds.advSecretKey = 'persistent-sentinel'
			await a.saveCreds()
			a.close()

			const b = await openSqlite(path)
			expect(b.state.creds.advSecretKey).toBe('persistent-sentinel')
			b.close()
		} finally {
			await fs.rm(dir, { recursive: true, force: true })
		}
	})

	it('set/get/delete on signal records', async () => {
		const { state } = await openSqlite(':memory:')
		const jid = 'peer@s.whatsapp.net'

		await state.keys.set({ session: { [jid]: sampleSession(0x11) } })
		let got = await state.keys.get('session', [jid])
		expect(Buffer.from(got[jid] as Uint8Array)).toEqual(Buffer.from([0x11]))

		await state.keys.set({ session: { [jid]: null } })
		got = await state.keys.get('session', [jid])
		expect(got[jid]).toBeUndefined()
	})

	it('multi-type set commits atomically (BEGIN IMMEDIATE)', async () => {
		const { state } = await openSqlite(':memory:')
		const jid = 'peer@s.whatsapp.net'

		await state.keys.set({
			session: { [jid]: sampleSession(0x01) },
			'identity-key': { [jid]: sampleSession(0x02) }
		})

		const [{ [jid]: s }, { [jid]: i }] = await Promise.all([
			state.keys.get('session', [jid]),
			state.keys.get('identity-key', [jid])
		])

		expect(Buffer.from(s as Uint8Array)).toEqual(Buffer.from([0x01]))
		expect(Buffer.from(i as Uint8Array)).toEqual(Buffer.from([0x02]))
	})

	it('rolls back a partial set when one of the inner writes throws', async () => {
		const { state } = await openSqlite(':memory:')
		const jid = 'peer@s.whatsapp.net'

		await state.keys.set({ 'identity-key': { [jid]: sampleSession(0xa0) } })

		const circular: any = {}
		circular.self = circular

		await expect(
			state.keys.set({
				session: { [jid]: sampleSession(0xff) },
				'identity-key': { [jid]: circular }
			})
		).rejects.toThrow()

		const got = await state.keys.get('session', [jid])
		expect(got[jid]).toBeUndefined()

		const idKey = await state.keys.get('identity-key', [jid])
		expect(Buffer.from(idKey[jid] as Uint8Array)).toEqual(Buffer.from([0xa0]))
	})

	it('list and listIds enumerate the stored records and support concurrent iteration', async () => {
		const { state } = await openSqlite(':memory:')

		await state.keys.set({
			session: {
				'a@s.whatsapp.net': sampleSession(0x01),
				'b@s.whatsapp.net': sampleSession(0x02),
				'c@s.whatsapp.net': sampleSession(0x03)
			},
			'identity-key': {
				'x@s.whatsapp.net': sampleSession(0x04)
			}
		})

		const collectIds = async (type: 'session' | 'identity-key') => {
			const out: string[] = []
			for await (const id of state.keys.listIds!(type)) out.push(id)
			return out.sort()
		}

		const [sessionIds, identityIds] = await Promise.all([collectIds('session'), collectIds('identity-key')])
		expect(sessionIds).toEqual(['a@s.whatsapp.net', 'b@s.whatsapp.net', 'c@s.whatsapp.net'])
		expect(identityIds).toEqual(['x@s.whatsapp.net'])

		const seen = new Map<string, number>()
		for await (const [id, value] of state.keys.list!('session')) {
			seen.set(id, Buffer.from(value)[0]!)
		}

		expect(seen.get('a@s.whatsapp.net')).toBe(0x01)
		expect(seen.get('b@s.whatsapp.net')).toBe(0x02)
		expect(seen.get('c@s.whatsapp.net')).toBe(0x03)
	})

	it('clear() empties signal_keys but keeps creds', async () => {
		const { state, saveCreds } = await openSqlite(':memory:')
		state.creds.advSecretKey = 'still-here'
		await saveCreds()

		await state.keys.set({ session: { 'peer@s.whatsapp.net': sampleSession(0x99) } })

		await state.keys.clear!()

		const got = await state.keys.get('session', ['peer@s.whatsapp.net'])
		expect(got).toEqual({})
		expect(state.creds.advSecretKey).toBe('still-here')
	})
})
