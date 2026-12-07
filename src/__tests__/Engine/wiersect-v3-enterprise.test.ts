import { afterEach, describe, expect, it } from '@jest/globals'
import { promises as fs } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import WebSocket from 'ws'
import {
	createWiersectDocumentStore,
	createWiersectSqlStore,
	type DocumentCollection,
	type SqlDialect,
	type SqlExecutor,
	type SqlRow
} from '../../Adapters'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../../Branding'
import { createVCard, parseVCard } from '../../Contacts'
import { createWiersectFleet } from '../../Fleet'
import { createWiersectInspector, redactSensitiveData } from '../../Inspector'
import { Buttons, createInteractive } from '../../Interactive'
import { createWiersectMcpServer, MCP_PROTOCOL_VERSION } from '../../Mcp'
import { computePureAudioWaveform, generateSineWavBuffer } from '../../Media'
import {
	createCircuitBreaker,
	createDurableOutbox,
	createInboundDedupGuard,
	createSqliteOutboxStorage
} from '../../Outbox'
import { useWiersectAuthState } from '../../Session'
import { createWiersectMockWsServer, createWiersectTestHarness } from '../../Testing'
import type { GroupMetadata, WAMessage } from '../../Types'
import { getAudioWaveform } from '../../Utils/messages-media'

/**
 * In-memory SQL executor mocking both PostgreSQL (`$n`, `{ rows }`) and MySQL (`?`, `[rows, fields]`).
 */
class MockSqlExecutor implements SqlExecutor {
	public readonly queries: { sql: string; params: unknown[] }[] = []
	private readonly authKv = new Map<
		string,
		{ session_id: string; category: string; item_id: string; payload: string; updated_at: number }
	>()
	private readonly messages = new Map<
		string,
		{
			session_id: string
			chat_jid: string
			msg_id: string
			sender_jid: string
			timestamp_sec: number
			text_body: string
			raw_json: string
		}
	>()
	private readonly groups = new Map<
		string,
		{ session_id: string; group_jid: string; subject: string; raw_json: string }
	>()

	constructor(private readonly dialect: SqlDialect) {}

	private wrap(rows: SqlRow[]) {
		return this.dialect === 'mysql' ? ([rows, []] as [SqlRow[], unknown]) : { rows }
	}

	async query(sql: string, params: unknown[] = []) {
		this.queries.push({ sql, params })
		const normalized = sql.trim().replace(/\s+/g, ' ')

		if (normalized.startsWith('CREATE TABLE')) {
			return this.wrap([])
		}

		if (normalized.includes('auth_kv')) {
			return this.handleAuthKv(normalized, params)
		}

		if (normalized.includes('messages')) {
			return this.handleMessages(normalized, params)
		}

		if (normalized.includes('groups')) {
			return this.handleGroups(normalized, params)
		}

		return this.wrap([])
	}

	private handleAuthKv(sql: string, params: unknown[]) {
		if (sql.startsWith('INSERT INTO')) {
			for (let i = 0; i + 4 < params.length; i += 5) {
				const session_id = String(params[i])
				const category = String(params[i + 1])
				const item_id = String(params[i + 2])
				const payload = String(params[i + 3])
				const updated_at = Number(params[i + 4])
				this.authKv.set(`${session_id}::${category}::${item_id}`, {
					session_id,
					category,
					item_id,
					payload,
					updated_at
				})
			}

			return this.wrap([])
		}

		if (sql.startsWith('DELETE FROM')) {
			const sid = String(params[0])
			if (sql.includes('category <>')) {
				for (const [k, row] of this.authKv.entries()) {
					if (row.session_id === sid && row.category !== String(params[1])) {
						this.authKv.delete(k)
					}
				}
			} else {
				const cat = String(params[1])
				for (const id of params.slice(2)) {
					this.authKv.delete(`${sid}::${cat}::${String(id)}`)
				}
			}

			return this.wrap([])
		}

		const sid = String(params[0])
		const cat = String(params[1])
		if (sql.includes('item_id =')) {
			const row = this.authKv.get(`${sid}::${cat}::${String(params[2])}`)
			return this.wrap(row ? [row] : [])
		}

		if (sql.includes('item_id IN')) {
			const ids = new Set(params.slice(2).map(String))
			const rows = Array.from(this.authKv.values()).filter(
				r => r.session_id === sid && r.category === cat && ids.has(r.item_id)
			)
			return this.wrap(rows)
		}

		const rows = Array.from(this.authKv.values()).filter(r => r.session_id === sid && r.category === cat)
		return this.wrap(rows)
	}

	private handleMessages(sql: string, params: unknown[]) {
		if (sql.startsWith('INSERT INTO')) {
			const [session_id, chat_jid, msg_id, sender_jid, timestamp_sec, text_body, raw_json] = params
			this.messages.set(`${String(session_id)}::${String(chat_jid)}::${String(msg_id)}`, {
				session_id: String(session_id),
				chat_jid: String(chat_jid),
				msg_id: String(msg_id),
				sender_jid: String(sender_jid),
				timestamp_sec: Number(timestamp_sec),
				text_body: String(text_body),
				raw_json: String(raw_json)
			})
			return this.wrap([])
		}

		const sid = String(params[0])
		if (sql.includes('LIKE')) {
			const needle = String(params[1]).replace(/%/g, '').toLowerCase()
			const hasChat = sql.includes('AND chat_jid =')
			const chatFilter = hasChat ? String(params[2]) : undefined
			const limit = Number(params[params.length - 1] ?? 25)
			const rows = Array.from(this.messages.values())
				.filter(
					r =>
						r.session_id === sid &&
						r.text_body.toLowerCase().includes(needle) &&
						(!chatFilter || r.chat_jid === chatFilter)
				)
				.sort((a, b) => b.timestamp_sec - a.timestamp_sec)
				.slice(0, limit)
			return this.wrap(rows)
		}

		if (sql.includes('AND msg_id =')) {
			const row = this.messages.get(`${sid}::${String(params[1])}::${String(params[2])}`)
			return this.wrap(row ? [row] : [])
		}

		const chatJid = String(params[1])
		const limit = Number(params[2] ?? 50)
		const rows = Array.from(this.messages.values())
			.filter(r => r.session_id === sid && r.chat_jid === chatJid)
			.sort((a, b) => b.timestamp_sec - a.timestamp_sec)
			.slice(0, limit)
		return this.wrap(rows)
	}

	private handleGroups(sql: string, params: unknown[]) {
		if (sql.startsWith('INSERT INTO')) {
			const [session_id, group_jid, subject, raw_json] = params
			this.groups.set(`${String(session_id)}::${String(group_jid)}`, {
				session_id: String(session_id),
				group_jid: String(group_jid),
				subject: String(subject),
				raw_json: String(raw_json)
			})
			return this.wrap([])
		}

		const row = this.groups.get(`${String(params[0])}::${String(params[1])}`)
		return this.wrap(row ? [row] : [])
	}
}

/**
 * In-memory MongoDB-compatible collection mock supporting `$in`, `$ne`, `$set`, `upsert`, and `.toArray()`.
 */
class MockMongoCollection implements DocumentCollection {
	private readonly docs: Record<string, unknown>[] = []

	private matches(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
		for (const [k, cond] of Object.entries(filter)) {
			const val = doc[k]
			if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
				const op = cond as { $in?: unknown[]; $ne?: unknown }
				if (op.$in && !op.$in.includes(val)) {
					return false
				}

				if ('$ne' in op && val === op.$ne) {
					return false
				}
			} else if (val !== cond) {
				return false
			}
		}

		return true
	}

	async findOne(filter: Record<string, unknown>) {
		return this.docs.find(d => this.matches(d, filter)) ?? null
	}

	async updateOne(
		filter: Record<string, unknown>,
		update: { $set: Record<string, unknown> },
		opts?: { upsert?: boolean }
	) {
		const existing = this.docs.find(d => this.matches(d, filter))
		if (existing) {
			Object.assign(existing, update.$set)
		} else if (opts?.upsert) {
			this.docs.push({ ...filter, ...update.$set })
		}
	}

	async deleteMany(filter: Record<string, unknown>) {
		for (let i = this.docs.length - 1; i >= 0; i--) {
			if (this.matches(this.docs[i]!, filter)) {
				this.docs.splice(i, 1)
			}
		}
	}

	find(filter: Record<string, unknown>) {
		return {
			toArray: async () => this.docs.filter(d => this.matches(d, filter)).map(d => ({ ...d }))
		}
	}
}

describe('@wiersect/wacore v3.0.0 enterprise platform', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	describe('Multi-Database Enterprise Persistence (@wiersect/wacore/adapters & 9-backend session)', () => {
		it.each(['postgres', 'mysql'] as const)(
			'persists multi-tenant auth & store cleanly on %s dialect',
			async dialect => {
				const executor = new MockSqlExecutor(dialect)
				const authA = await useWiersectAuthState({ type: dialect, executor, sessionId: 'tenant-a' })
				const authB = await useWiersectAuthState({ type: dialect, executor, sessionId: 'tenant-b' })
				cleanups.push(
					() => authA.close(),
					() => authB.close()
				)

				expect(authA.backend).toBe(dialect)
				authA.state.creds.registered = true
				authA.state.creds.me = { id: '628111@s.whatsapp.net', name: 'Tenant A' }
				await authA.saveCreds()

				const keyBytes = Buffer.from([11, 22, 33, 44])
				await authA.state.keys.set({ 'identity-key': { p1: keyBytes, p2: Buffer.from([55]) } })
				await authB.state.keys.set({ 'identity-key': { p1: Buffer.from([99]) } })

				// Strict multi-tenant isolation
				const loadedA = await authA.state.keys.get('identity-key', ['p1', 'p2'])
				const loadedB = await authB.state.keys.get('identity-key', ['p1'])
				expect(Buffer.from(loadedA.p1!)).toEqual(keyBytes)
				expect(Buffer.from(loadedB.p1!)).toEqual(Buffer.from([99]))

				// Verify dialect-specific syntax
				const upsertQuery = executor.queries.find(q => q.sql.includes('INSERT INTO wacore_auth_kv'))
				expect(upsertQuery?.sql).toContain(dialect === 'postgres' ? 'ON CONFLICT' : 'ON DUPLICATE KEY UPDATE')

				// SQL Store round-trip + cold read + text search
				const store1 = await createWiersectSqlStore({ dialect, executor, sessionId: 'tenant-a' })
				const store2 = await createWiersectSqlStore({ dialect, executor, sessionId: 'tenant-a' })
				cleanups.push(
					() => store1.close(),
					() => store2.close()
				)

				const msg: WAMessage = {
					key: { remoteJid: '628555@s.whatsapp.net', id: 'SQL-M1', fromMe: false },
					messageTimestamp: 1700000100,
					message: { conversation: 'Invoice #8821 paid via Wiersect' }
				}
				await store1.upsertMessage(msg)
				expect((await store2.getMessage(msg.key))?.conversation).toBe('Invoice #8821 paid via Wiersect')
				expect(await store2.searchMessages('8821')).toHaveLength(1)
				expect(await store2.getChatHistory('628555@s.whatsapp.net', 10)).toHaveLength(1)

				const meta: GroupMetadata = {
					id: '120363001@g.us',
					owner: undefined,
					subject: 'SQL Ops',
					participants: []
				}
				await store1.upsertGroupMetadata(meta)
				expect((await store2.cachedGroupMetadata(meta.id))?.subject).toBe('SQL Ops')
			}
		)

		it('supports Document / MongoDB and Edge HTTP KV auth & store backends', async () => {
			const authCol = new MockMongoCollection()
			const msgCol = new MockMongoCollection()
			const grpCol = new MockMongoCollection()

			const mongoAuth = await useWiersectAuthState({ type: 'mongo', collection: authCol, sessionId: 'doc-1' })
			cleanups.push(() => mongoAuth.close())
			expect(mongoAuth.backend).toBe('mongo')
			await mongoAuth.state.keys.set({ 'lid-mapping': { u1: '628999@s.whatsapp.net' } })
			expect((await mongoAuth.state.keys.get('lid-mapping', ['u1'])).u1).toBe('628999@s.whatsapp.net')

			const docStore = createWiersectDocumentStore({
				messagesCollection: msgCol,
				groupsCollection: grpCol,
				sessionId: 'doc-1'
			})
			await docStore.upsertMessage({
				key: { remoteJid: '628999@s.whatsapp.net', id: 'DOC-1', fromMe: false },
				messageTimestamp: 1700000200,
				message: { conversation: 'Mongo search hit' }
			})
			expect(await docStore.searchMessages('search hit')).toHaveLength(1)

			// Real local HTTP KV server with Bearer token auth
			const kvMap = new Map<string, string>()
			const kvServer: Server = createServer((req, res) => {
				if (req.headers.authorization !== 'Bearer kv-secret') {
					res.writeHead(401)
					res.end()
					return
				}

				const url = new URL(req.url || '/', 'http://localhost')
				if (req.method === 'GET' && url.searchParams.has('prefix')) {
					const prefix = url.searchParams.get('prefix')!
					const keys = Array.from(kvMap.keys()).filter(k => k.startsWith(prefix))
					res.writeHead(200, { 'Content-Type': 'application/json' })
					res.end(JSON.stringify({ keys }))
					return
				}

				const key = decodeURIComponent(url.pathname.replace(/^\/kv\//, ''))
				if (req.method === 'GET') {
					const val = kvMap.get(key)
					if (val === undefined) {
						res.writeHead(404)
						res.end()
						return
					}

					res.writeHead(200, { 'Content-Type': 'application/json' })
					res.end(JSON.stringify({ value: val }))
					return
				}

				if (req.method === 'PUT') {
					const chunks: Buffer[] = []
					req.on('data', c => chunks.push(c as Buffer))
					req.on('end', () => {
						const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { value: string }
						kvMap.set(key, parsed.value)
						res.writeHead(200)
						res.end()
					})
					return
				}

				if (req.method === 'DELETE') {
					kvMap.delete(key)
					res.writeHead(204)
					res.end()
				}
			})

			await new Promise<void>(resolve => kvServer.listen(0, '127.0.0.1', () => resolve()))
			cleanups.push(() => {
				kvServer.closeAllConnections?.()
				return new Promise<void>(resolve => kvServer.close(() => resolve()))
			})
			const kvPort = (kvServer.address() as AddressInfo).port

			const kvAuth = await useWiersectAuthState({
				type: 'http-kv',
				baseUrl: `http://127.0.0.1:${kvPort}/kv`,
				apiKey: 'kv-secret',
				namespace: 'edge:bot1'
			})
			expect(kvAuth.backend).toBe('http-kv')
			kvAuth.state.creds.me = { id: '628777@s.whatsapp.net', name: 'Edge Bot' }
			await kvAuth.saveCreds()
			await kvAuth.state.keys.set({ 'identity-key': { k1: Buffer.from([7, 8, 9]) } })

			const kvAuthReloaded = await useWiersectAuthState({
				type: 'http-kv',
				baseUrl: `http://127.0.0.1:${kvPort}/kv`,
				apiKey: 'kv-secret',
				namespace: 'edge:bot1'
			})
			expect(kvAuthReloaded.state.creds.me?.name).toBe('Edge Bot')
			expect(Buffer.from((await kvAuthReloaded.state.keys.get('identity-key', ['k1'])).k1!)).toEqual(
				Buffer.from([7, 8, 9])
			)
		})
	})

	describe('Durable Outbox, Circuit Breaker & Dedup Guard (@wiersect/wacore/outbox)', () => {
		it('trips CircuitBreaker open -> half-open -> closed and deduplicates inbound messages', async () => {
			const transitions: string[] = []
			const cb = createCircuitBreaker({
				failureThreshold: 2,
				resetTimeoutMs: 60,
				halfOpenSuccessThreshold: 1,
				onStateChange: (from, to) => transitions.push(`${from}->${to}`)
			})

			await expect(
				cb.execute(async () => {
					throw new Error('boom-1')
				})
			).rejects.toThrow('boom-1')
			await expect(
				cb.execute(async () => {
					throw new Error('boom-2')
				})
			).rejects.toThrow('boom-2')
			expect(cb.getState()).toBe('open')
			await expect(cb.execute(async () => 'blocked')).rejects.toThrow(/Circuit breaker is OPEN/)

			await new Promise(resolve => setTimeout(resolve, 75))
			expect(cb.getState()).toBe('half-open')
			expect(await cb.execute(async () => 'recovered')).toBe('recovered')
			expect(cb.getState()).toBe('closed')
			expect(transitions).toEqual(['closed->open', 'open->half-open', 'half-open->closed'])

			// Inbound dedup guard blocks duplicate redeliveries on client.onMessage
			const harness = createWiersectTestHarness({
				dedup: createInboundDedupGuard({ ttlMs: 60_000 }),
				chaos: { duplicateIncoming: 2 }
			})
			cleanups.push(() => harness.close())

			let receivedCount = 0
			harness.client.onMessage(() => {
				receivedCount++
			})
			await harness.injectText('628111@s.whatsapp.net', 'Hello once', { id: 'DUP-ID-1' })
			expect(receivedCount).toBe(1)
		})

		it('persists durable outbox across SQLite restart, enforces Idempotency-Key, recovers chaos faults, and replays DLQ', async () => {
			const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-outbox-'))
			cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
			const dbPath = join(dir, 'outbox.db')

			const harness = createWiersectTestHarness({ chaos: { failNextCount: 2 } })
			cleanups.push(() => harness.close())

			const storage1 = await createSqliteOutboxStorage(dbPath)
			const outbox1 = createDurableOutbox((j, c, o) => harness.client.sendMessage(j, c, o), {
				storage: storage1,
				defaultMaxAttempts: 2,
				baseRetryMs: 15,
				pollIntervalMs: 0,
				autoDrain: false,
				circuitBreaker: { failureThreshold: 10 }
			})

			// Enqueue with idempotency key — duplicate enqueue returns exact same record without duplicating
			const j1 = await outbox1.enqueue('628222@s.whatsapp.net', { text: 'Order #1' }, { idempotencyKey: 'idem-1' })
			const j1Dup = await outbox1.enqueue('628222@s.whatsapp.net', { text: 'Order #1' }, { idempotencyKey: 'idem-1' })
			expect(j1Dup.id).toBe(j1.id)
			await outbox1.close()

			// Simulate crash & reopen from SQLite WAL disk file
			const storage2 = await createSqliteOutboxStorage(dbPath)
			const outbox2 = createDurableOutbox((j, c, o) => harness.client.sendMessage(j, c, o), {
				storage: storage2,
				defaultMaxAttempts: 2,
				baseRetryMs: 15,
				pollIntervalMs: 0,
				autoDrain: false,
				circuitBreaker: { failureThreshold: 10 }
			})
			cleanups.push(() => outbox2.close())

			// 2 chaos failures exhaust maxAttempts=2 -> moved to Dead-Letter Queue
			await outbox2.processDue(Date.now())
			await outbox2.processDue(Date.now() + 100)
			const dlq = await outbox2.listDeadLetters()
			expect(dlq).toHaveLength(1)
			expect(dlq[0]?.id).toBe(j1.id)
			expect(harness.outbox).toHaveLength(0)

			// Chaos cleared -> replay from DLQ delivers exactly once
			await outbox2.retryDeadLetter(j1.id)
			await outbox2.processDue(Date.now() + 200)
			const finalJob = await outbox2.getJob(j1.id)
			expect(finalJob?.status).toBe('sent')
			expect(harness.outbox).toHaveLength(1)
			expect(harness.outbox[0]?.content).toEqual({ text: 'Order #1' })
		})
	})

	describe('Flight Recorder Inspector, Firewall & Embedded MCP Server (@wiersect/wacore/inspector & /mcp)', () => {
		it('redacts secrets, blocks forbidden outbound messages, and serves MCP over JSON-RPC, stdio, and HTTP Bridge', async () => {
			const inspector = createWiersectInspector({ maxEntries: 50 })
			inspector.addOutboundGuard('dlp-block', ({ content }) => {
				const txt = 'text' in content && typeof content.text === 'string' ? content.text : ''
				return txt.includes('BLOCK_ME') ? { allowed: false, reason: 'DLP violation' } : true
			})

			expect(redactSensitiveData({ passphrase: 'abc', nested: { apiKey: 'xyz', ok: 1 } })).toEqual({
				passphrase: '[REDACTED]',
				nested: { apiKey: '[REDACTED]', ok: 1 }
			})

			const harness = createWiersectTestHarness({
				inspector,
				outbox: { pollIntervalMs: 0 },
				mcp: true,
				bridge: { port: 0, apiKey: 'bridge-key' }
			})
			cleanups.push(() => harness.close())

			// Outbound firewall guard rejects forbidden payload and records blocked event
			await expect(harness.client.sendMessage('628111@s.whatsapp.net', { text: 'BLOCK_ME now' })).rejects.toThrow(
				/DLP violation/
			)
			expect(inspector.getEntries({ kind: 'message.blocked' })).toHaveLength(1)

			// Programmatic MCP JSON-RPC 2.0 dispatch
			const mcp = harness.client.mcp!
			const initRes = (await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' })) as {
				result: { protocolVersion: string }
			}
			expect(initRes.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION)

			const toolsRes = (await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
				result: { tools: { name: string }[] }
			}
			expect(toolsRes.result.tools.map(t => t.name)).toContain('wacore_send_text')
			expect(toolsRes.result.tools.map(t => t.name)).toContain('wacore_send_contact')

			await mcp.handleJsonRpc({
				jsonrpc: '2.0',
				id: 3,
				method: 'tools/call',
				params: {
					name: 'wacore_send_text',
					arguments: { jid: '628333@s.whatsapp.net', text: 'Sent via MCP Tool' }
				}
			})
			expect(harness.lastSent()?.content).toEqual({ text: 'Sent via MCP Tool' })

			await mcp.handleJsonRpc({
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: {
					name: 'wacore_send_contact',
					arguments: { jid: '628333@s.whatsapp.net', fullName: 'Support', phone: '+628111222' }
				}
			})
			expect('contacts' in (harness.lastSent()?.content ?? {})).toBe(true)

			const diagRes = (await mcp.handleJsonRpc({
				jsonrpc: '2.0',
				id: 5,
				method: 'resources/read',
				params: { uri: 'wacore://diagnostics' }
			})) as { result: { contents: { text: string }[] } }
			expect(JSON.parse(diagRes.result.contents[0]!.text)).toMatchObject({
				engine: WIERSECT_NAME,
				version: WIERSECT_VERSION
			})

			// Stdio MCP transport over PassThrough streams
			const stdin = new PassThrough()
			const stdout = new PassThrough()
			const detach = mcp.attachStdio(stdin, stdout)
			cleanups.push(detach)

			const stdioLine = new Promise<string>(resolve => {
				stdout.once('data', chunk => resolve(chunk.toString('utf8').trim()))
			})
			stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' })}\n`)
			expect(JSON.parse(await stdioLine)).toEqual({ jsonrpc: '2.0', id: 99, result: {} })

			// Unified HTTP Bridge: /diagnostics, /mcp, and /send/text with Idempotency-Key
			const info = await harness.client.bridge!.start(0, '127.0.0.1')
			const authHeaders = { Authorization: 'Bearer bridge-key', 'Content-Type': 'application/json' }

			const httpDiag = await fetch(`${info.url}/diagnostics`, { headers: authHeaders })
			expect(httpDiag.status).toBe(200)
			const diagJson = (await httpDiag.json()) as { ok: boolean; diagnostics: { version: string } }
			expect(diagJson.diagnostics.version).toBe(WIERSECT_VERSION)

			const httpMcp = await fetch(`${info.url}/mcp`, {
				method: 'POST',
				headers: authHeaders,
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 7,
					method: 'tools/call',
					params: { name: 'wacore_get_status', arguments: {} }
				})
			})
			expect(httpMcp.status).toBe(200)
			const mcpHttpJson = (await httpMcp.json()) as { result: { isError: boolean } }
			expect(mcpHttpJson.result.isError).toBe(false)

			harness.clearOutbox()
			const send1 = await fetch(`${info.url}/send/text`, {
				method: 'POST',
				headers: { ...authHeaders, 'Idempotency-Key': 'http-idem-1' },
				body: JSON.stringify({ jid: '628444@s.whatsapp.net', text: 'Idempotent HTTP' })
			})
			const send2 = await fetch(`${info.url}/send/text`, {
				method: 'POST',
				headers: { ...authHeaders, 'Idempotency-Key': 'http-idem-1' },
				body: JSON.stringify({ jid: '628444@s.whatsapp.net', text: 'Idempotent HTTP' })
			})
			expect(send1.status).toBe(200)
			expect(send2.status).toBe(200)
			expect(harness.outbox).toHaveLength(1)
		})
	})

	describe('Pure-JS Waveform, vCard 3.0, WhatsApp Flows, Sticky/Weighted Fleet & Mock WS Server', () => {
		it('computes 64-bar PTT waveforms from WAV & OggS buffers with zero external decoders', async () => {
			const wav = generateSineWavBuffer({ durationMs: 400, frequencyHz: 440 })
			const pureBars = computePureAudioWaveform(wav)
			expect(pureBars).toBeInstanceOf(Uint8Array)
			expect(pureBars.length).toBe(64)
			expect(Math.max(...pureBars)).toBe(100)

			// getAudioWaveform automatically falls back to pure-JS engine
			const fallbackBars = await getAudioWaveform(wav)
			expect(fallbackBars).toBeInstanceOf(Uint8Array)
			expect(fallbackBars?.length).toBe(64)
			expect(Math.max(...(fallbackBars ?? []))).toBe(100)

			// OggS container test
			const oggHeader = Buffer.concat([
				Buffer.from('OggS', 'ascii'),
				Buffer.alloc(22),
				Buffer.from([1, 32]),
				Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 19) % 256))
			])
			const oggBars = computePureAudioWaveform(oggHeader)
			expect(oggBars.length).toBe(64)
			expect(Math.max(...oggBars)).toBe(100)
		})

		it('builds & parses RFC 2426 vCard 3.0 contacts, WhatsApp Flows buttons, Sticky/Weighted Fleet & Mock WS', async () => {
			const card = createVCard('Budi Santoso')
				.organization('Wiersect Labs')
				.title('Lead Engineer')
				.phone('+62 812-3456-7890', 'WORK')
				.email('budi@wiersect.dev')
				.url('https://github.com/wiersect/wacore')
				.note('VIP;Priority')
			const vcardStr = card.build()
			expect(vcardStr).toContain('waid=6281234567890')

			const parsed = parseVCard(vcardStr)
			expect(parsed.fullName).toBe('Budi Santoso')
			expect(parsed.organization).toBe('Wiersect Labs')
			expect(parsed.phones[0]?.jid).toBe('6281234567890@s.whatsapp.net')
			expect(parsed.note).toBe('VIP;Priority')

			// WhatsApp Flows + Call Permission NativeFlow builders
			const flowBtn = Buttons.flow({ text: 'Open Form', flowId: 'FLOW_1', screen: 'START', data: { plan: 'pro' } }) as {
				name: string
				buttonParamsJson: string
			}
			expect(flowBtn.name).toBe('galaxy_message')
			expect(JSON.parse(flowBtn.buttonParamsJson)).toMatchObject({
				flow_id: 'FLOW_1',
				flow_cta: 'Open Form',
				flow_action_payload: { screen: 'START', data: { plan: 'pro' } }
			})

			const builtInteractive = createInteractive()
				.body('Test')
				.flow({ text: 'Go', flowId: 'F2' })
				.callPermission()
				.build()
			expect('interactiveButtons' in builtInteractive && builtInteractive.interactiveButtons).toHaveLength(2)

			// Fleet sticky-jid affinity & weighted routing
			const hA = createWiersectTestHarness({ botJid: '6280001:1@s.whatsapp.net' })
			const hB = createWiersectTestHarness({ botJid: '6280002:1@s.whatsapp.net' })
			cleanups.push(
				() => hA.close(),
				() => hB.close()
			)

			const fleet = createWiersectFleet()
			cleanups.push(() => fleet.stopAll())
			fleet.attach(
				'bot-a',
				Object.assign(hA.client, { closeSession: async () => {}, sessionBackend: 'memory' as const }),
				{
					weight: 3,
					tags: ['sales']
				}
			)
			fleet.attach(
				'bot-b',
				Object.assign(hB.client, { closeSession: async () => {}, sessionBackend: 'memory' as const }),
				{
					weight: 1,
					tags: ['sales']
				}
			)

			const firstSticky = await fleet.dispatchSend(
				'628999000111@s.whatsapp.net',
				{ text: '1' },
				{ strategy: 'sticky-jid' }
			)
			const secondSticky = await fleet.dispatchSend(
				'628999000111@s.whatsapp.net',
				{ text: '2' },
				{ strategy: 'sticky-jid' }
			)
			expect(secondSticky.botId).toBe(firstSticky.botId)

			const weightedPicks: string[] = []
			for (let i = 0; i < 4; i++) {
				const res = await fleet.dispatchSend(
					'628111@s.whatsapp.net',
					{ text: `w${i}` },
					{ strategy: 'weighted', tag: 'sales' }
				)
				weightedPicks.push(res.botId)
			}

			expect(weightedPicks.filter(id => id === 'bot-a')).toHaveLength(3)
			expect(weightedPicks.filter(id => id === 'bot-b')).toHaveLength(1)

			// Real loopback Mock WebSocketServer binary frame round-trip
			const mockWs = await createWiersectMockWsServer({
				onFrame: (frame, socket) => {
					socket.send(Buffer.concat([Buffer.from('ACK:'), frame]))
				}
			})
			cleanups.push(() => mockWs.close())

			const wsClient = new WebSocket(mockWs.url)
			cleanups.push(() => wsClient.terminate())
			const reply = await new Promise<Buffer>((resolve, reject) => {
				wsClient.once('open', () => wsClient.send(Buffer.from('HELLO_WABINARY')))
				wsClient.once('message', data => resolve(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)))
				wsClient.once('error', reject)
			})
			wsClient.close()
			expect(reply.toString('utf8')).toBe('ACK:HELLO_WABINARY')
			expect(mockWs.receivedFrames).toHaveLength(1)
		})
	})
})

export { createWiersectMcpServer }
