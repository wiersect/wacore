import { afterEach, describe, expect, it } from '@jest/globals'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { type AddressInfo, createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proto } from 'protococktail'
import { useHttpKvAuthState, useSqlAuthState } from '../../Adapters'
import { anthropicProvider, createConversationMemory, createWiersectAiAgent, geminiProvider } from '../../Ai'
import { createCampaignManager, renderSpintaxTemplate } from '../../Campaigns'
import { createCartManager } from '../../Commerce'
import { buildVCard, parseVCard } from '../../Contacts'
import { createHelpdesk } from '../../Crm'
import { renderWiersectDashboardHtml } from '../../Dashboard'
import { createEconomyEngine } from '../../Economy'
import { createWiersectFleet } from '../../Fleet'
import { analyzeUrls, maskPiiText } from '../../Guard'
import { detectLocaleFromJid } from '../../I18n'
import { createPluginLoader } from '../../Loader'
import { createDurableOutbox, createSqliteOutboxStorage } from '../../Outbox'
import { createWriteBehindAuthState } from '../../Persistence'
import { encodeQrMatrix, type QrMatrix } from '../../Qr'
import { createRbac } from '../../Rbac'
import { parseRedisUrl, tryParseRespFrame, WiersectRespClient } from '../../Redis'
import { createWiersectScheduler } from '../../Scheduler'
import { useMemoryAuthState } from '../../Session'
import { createWiersectTestHarness } from '../../Testing'
import { aesDecryptGCM, aesEncryptGCM } from '../../Utils/crypto'
import { BufferJSON } from '../../Utils/generics'
import { getMessageReportingToken } from '../../Utils/reporting-utils'
import { BinaryInfo, encodeWAM } from '../../WAM'
import { createWorkflowEngine } from '../../Workflows'

// Independent ISO/IEC 18004 QR matrix verifier & decoder (ECC Level L, Byte mode, Versions 1..12)
const QR_SPECS_ISO = [
	{ v: 1, align: [], ecc: 7, g1: 1, d1: 19, g2: 0, d2: 0 },
	{ v: 2, align: [6, 18], ecc: 10, g1: 1, d1: 34, g2: 0, d2: 0 },
	{ v: 3, align: [6, 22], ecc: 15, g1: 1, d1: 55, g2: 0, d2: 0 },
	{ v: 4, align: [6, 26], ecc: 20, g1: 1, d1: 80, g2: 0, d2: 0 },
	{ v: 5, align: [6, 30], ecc: 26, g1: 1, d1: 108, g2: 0, d2: 0 },
	{ v: 6, align: [6, 34], ecc: 18, g1: 2, d1: 68, g2: 0, d2: 0 },
	{ v: 7, align: [6, 22, 38], ecc: 20, g1: 2, d1: 78, g2: 0, d2: 0 },
	{ v: 8, align: [6, 24, 42], ecc: 24, g1: 2, d1: 97, g2: 0, d2: 0 },
	{ v: 9, align: [6, 26, 46], ecc: 30, g1: 2, d1: 116, g2: 0, d2: 0 },
	{ v: 10, align: [6, 28, 50], ecc: 18, g1: 2, d1: 68, g2: 2, d2: 69 },
	{ v: 11, align: [6, 30, 54], ecc: 20, g1: 4, d1: 81, g2: 0, d2: 0 },
	{ v: 12, align: [6, 32, 58], ecc: 24, g1: 2, d1: 92, g2: 2, d2: 93 }
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
	let x = 1
	for (let i = 0; i < 255; i++) {
		GF_EXP[i] = x
		GF_LOG[x] = i
		x = x << 1
		if (x & 0x100) x ^= 0x11d
	}

	for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!
}

const gfMul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!)

const qrMaskFn = (maskId: number, r: number, c: number): boolean => {
	switch (maskId) {
		case 0:
			return (r + c) % 2 === 0
		case 1:
			return r % 2 === 0
		case 2:
			return c % 3 === 0
		case 3:
			return (r + c) % 3 === 0
		case 4:
			return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
		case 5:
			return ((r * c) % 2) + ((r * c) % 3) === 0
		case 6:
			return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
		default:
			return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
	}
}

const buildFunctionMask = (size: number, version: number, align: number[]): Uint8Array[] => {
	const fn = Array.from({ length: size }, () => new Uint8Array(size))
	const markBox = (r0: number, c0: number, r1: number, c1: number) => {
		for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
			for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) fn[r]![c] = 1
		}
	}

	// Finders + separators + format strips
	markBox(0, 0, 8, 8)
	markBox(0, size - 8, 8, size - 1)
	markBox(size - 8, 0, size - 1, 8)
	// Timing patterns
	for (let i = 0; i < size; i++) {
		fn[6]![i] = 1
		fn[i]![6] = 1
	}

	// Alignment patterns
	for (const r of align) {
		for (const c of align) {
			if ((r < 9 && c < 9) || (r < 9 && c > size - 10) || (r > size - 10 && c < 9)) continue
			markBox(r - 2, c - 2, r + 2, c + 2)
		}
	}

	// Version info blocks (v >= 7)
	if (version >= 7) {
		markBox(0, size - 11, 5, size - 9)
		markBox(size - 11, 0, size - 9, 5)
	}

	return fn
}

const decodeIsoQrMatrix = (qr: QrMatrix): string => {
	const { size, version } = qr
	const spec = QR_SPECS_ISO[version - 1]!
	expect(size).toBe(17 + 4 * version)
	// Dark module invariant
	expect(qr.isDark(4 * version + 9, 8)).toBe(true)

	// Read Copy 1 format bits (ISO 18004: bit 0 at [0,8] .. bit 14 at [8,0])
	const coords1: [number, number][] = [
		[0, 8],
		[1, 8],
		[2, 8],
		[3, 8],
		[4, 8],
		[5, 8],
		[7, 8],
		[8, 8],
		[8, 7],
		[8, 5],
		[8, 4],
		[8, 3],
		[8, 2],
		[8, 1],
		[8, 0]
	]
	let fmt1 = 0
	let fmt2 = 0
	for (let i = 0; i < 15; i++) {
		const [r1, c1] = coords1[i]!
		if (qr.isDark(r1, c1)) fmt1 |= 1 << i
		const r2 = i < 8 ? 8 : size - 15 + i
		const c2 = i < 8 ? size - 1 - i : 8
		if (qr.isDark(r2, c2)) fmt2 |= 1 << i
	}

	expect(fmt1).toBe(fmt2)
	const unmaskedFmt = fmt1 ^ 0x5412
	// Verify BCH(15,5) remainder === 0
	let bchRem = unmaskedFmt
	for (let i = 4; i >= 0; i--) {
		if (bchRem & (1 << (i + 10))) bchRem ^= 0x537 << i
	}

	expect(bchRem).toBe(0)
	const eccLevel = (unmaskedFmt >>> 13) & 0b11
	const maskId = (unmaskedFmt >>> 10) & 0b111
	expect(eccLevel).toBe(0b01) // Level L

	// Unmask & read zigzag bitstream
	const fnMask = buildFunctionMask(size, version, spec.align)
	const rawBits: number[] = []
	let upward = true
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5
		for (let step = 0; step < size; step++) {
			const r = upward ? size - 1 - step : step
			for (let off = 0; off < 2; off++) {
				const c = right - off
				if (fnMask[r]![c]) continue
				const bit = (qr.isDark(r, c) ? 1 : 0) ^ (qrMaskFn(maskId, r, c) ? 1 : 0)
				rawBits.push(bit)
			}
		}

		upward = !upward
	}

	const totalCw = spec.g1 * (spec.d1 + spec.ecc) + spec.g2 * (spec.d2 + spec.ecc)
	expect(Math.floor(rawBits.length / 8)).toBe(totalCw)
	const codewords = new Uint8Array(totalCw)
	for (let i = 0; i < totalCw; i++) {
		let b = 0
		for (let k = 0; k < 8; k++) b = (b << 1) | rawBits[i * 8 + k]!
		codewords[i] = b
	}

	// De-interleave blocks & verify Reed-Solomon syndromes === 0 for every block
	const dataBlocks: Uint8Array[] = []
	for (let i = 0; i < spec.g1; i++) dataBlocks.push(new Uint8Array(spec.d1))
	for (let i = 0; i < spec.g2; i++) dataBlocks.push(new Uint8Array(spec.d2))
	const eccBlocks = dataBlocks.map(() => new Uint8Array(spec.ecc))

	let cursor = 0
	const maxD = Math.max(spec.d1, spec.d2)
	for (let i = 0; i < maxD; i++) {
		for (const blk of dataBlocks) {
			if (i < blk.length) blk[i] = codewords[cursor++]!
		}
	}

	for (let i = 0; i < spec.ecc; i++) {
		for (const ecc of eccBlocks) ecc[i] = codewords[cursor++]!
	}

	for (let b = 0; b < dataBlocks.length; b++) {
		const full = Buffer.concat([dataBlocks[b]!, eccBlocks[b]!])
		for (let s = 0; s < spec.ecc; s++) {
			let syndrome = 0
			const root = GF_EXP[s]!
			for (const byte of full) syndrome = gfMul(syndrome, root) ^ byte
			expect(syndrome).toBe(0)
		}
	}

	const data = Buffer.concat(dataBlocks)
	let bitCursor = 0
	const readBits = (n: number): number => {
		let v = 0
		for (let i = 0; i < n; i++) {
			v = (v << 1) | ((data[bitCursor >>> 3]! >>> (7 - (bitCursor & 7))) & 1)
			bitCursor++
		}

		return v
	}

	expect(readBits(4)).toBe(0b0100) // Byte mode
	const byteLen = readBits(version <= 9 ? 8 : 16)
	const out = Buffer.alloc(byteLen)
	for (let i = 0; i < byteLen; i++) out[i] = readBits(8)
	return out.toString('utf8')
}

describe('@wiersect/wacore v4.0.1 exhaustive audit regression suite', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('decodes ISO/IEC 18004 QR codes bit-for-bit across Versions 1, 4, and 8 (WhatsApp pairing length)', () => {
		const payloads = [
			'hello',
			'https://github.com/wiersect/wacore?v=4.0.1&mode=production&ok=true',
			'2@AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/==,PubKeyBase64Sample1234567890ABCDEF==,IdentityKey9876543210==,1,WiersectCoreV4PairingPayloadExtraPadding0123456789abcdef'
		]

		for (const payload of payloads) {
			const qr = encodeQrMatrix(payload)
			expect(decodeIsoQrMatrix(qr)).toBe(payload)
		}
	})

	it('rejects truncated AES-256-GCM ciphertexts (< 16 bytes) and prevents short-tag forgery', () => {
		const key = randomBytes(32)
		const iv = randomBytes(12)
		const aad = Buffer.from('aad')
		const enc = aesEncryptGCM(Buffer.from('secret'), key, iv, aad)
		expect(aesDecryptGCM(enc, key, iv, aad).toString('utf8')).toBe('secret')

		expect(() => aesDecryptGCM(enc.subarray(0, 12), key, iv, aad)).toThrow(/Invalid AES-GCM ciphertext length/)
	})

	it('prevents infinite loops in reporting-utils on negative 5-byte varints and encodes WAM fields properly', async () => {
		// Field 1 (0x0a, conversation) LEN with 5-byte signed-negative varint (-7 -> would loop forever pre-fix!)
		const malicious = Buffer.from([0x0a, 0xf9, 0xff, 0xff, 0xff, 0x0f])
		await expect(
			getMessageReportingToken(
				malicious,
				{ conversation: 'hi', messageContextInfo: { messageSecret: randomBytes(32) } },
				{ id: 'MSG-1', remoteJid: '628111@s.whatsapp.net', fromMe: true }
			)
		).resolves.toBeNull()

		// BufferJSON does NOT corrupt JID-keyed maps with numeric values
		const jidMap = { '628123456789@s.whatsapp.net': 1, '100000000000101@lid': 2 }
		const revived = JSON.parse(JSON.stringify(jidMap, BufferJSON.replacer), BufferJSON.reviver)
		expect(Buffer.isBuffer(revived)).toBe(false)
		expect(revived).toEqual(jidMap)

		// WAM encode handles null event properties without throwing 'missing' and encodes non-final fields as FLAG_FIELD
		const bin = new BinaryInfo({
			sequence: 1,
			events: [
				{
					WamClientErrors: {
						props: {
							wamClientDroppedEventCount: 5,
							wamClientDroppedEventSize: null,
							wamClientErrorType: 2
						},
						globals: {}
					}
				}
			]
		})
		const encodedWam = encodeWAM(bin)
		expect(Buffer.isBuffer(encodedWam)).toBe(true)
		expect(encodedWam.length).toBeGreaterThan(8)
	})

	it('fixes Redis IPv6 parsing, RESP2 array error frame consumption, and AUTH/SELECT handshake ordering', async () => {
		expect(parseRedisUrl('redis://[::1]:6380/2')).toMatchObject({ host: '::1', port: 6380, db: 2 })

		// Array error at element 0 MUST consume remaining element 1 (+OK\r\n) so nextOffset reaches end of array
		const buf = Buffer.from('*2\r\n-ERR bad\r\n+OK\r\n+NEXT\r\n')
		const frame1 = tryParseRespFrame(buf, 0)!
		expect(frame1.isError).toBe(true)
		const frame2 = tryParseRespFrame(buf, frame1.nextOffset)!
		expect(frame2.value).toBe('NEXT')

		// AUTH and SELECT must precede concurrent commands on the wire
		const receivedCmds: string[] = []
		const server = createNetServer(socket => {
			let acc = ''
			socket.on('data', chunk => {
				acc += chunk.toString('utf8')
				while (acc.length > 0) {
					const m = /^\*(\d+)\r\n/.exec(acc)
					if (!m) break
					const argc = Number(m[1])
					const parts = acc.split('\r\n')
					if (parts.length < 1 + argc * 2 + 1) break
					const argv: string[] = []
					for (let i = 0; i < argc; i++) argv.push(parts[2 + i * 2]!)
					const consumed = parts.slice(0, 1 + argc * 2).join('\r\n').length + 2
					acc = acc.slice(consumed)
					receivedCmds.push(argv[0]!.toUpperCase())
					const reply = argv[0]!.toUpperCase() === 'AUTH' ? '+OK\r\n' : '+OK\r\n'
					if (argv[0]!.toUpperCase() === 'AUTH') {
						setTimeout(() => socket.write(reply), 25)
					} else {
						socket.write(reply)
					}
				}
			})
		})
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
		cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
		const port = (server.address() as AddressInfo).port

		const client = new WiersectRespClient(`redis://:secret@127.0.0.1:${port}/3`)
		cleanups.push(() => client.close())
		await Promise.all([client.exec(['PING']), client.exec(['SET', 'k', 'v'])])
		expect(receivedCmds.slice(0, 2)).toEqual(['AUTH', 'SELECT'])
	})

	it('fixes Durable Outbox concurrent processDue single-send, crashed processing recovery, and dead idempotencyKey re-enqueue', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-outbox-v401-'))
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
		const dbPath = join(dir, 'outbox.db')

		// 1. Concurrent processDue delivers exactly once
		const storage1 = await createSqliteOutboxStorage(dbPath)
		let sends = 0
		const outbox1 = createDurableOutbox(
			async () => {
				sends++
				await new Promise(r => setTimeout(r, 25))
				return { key: { id: `m-${sends}` } }
			},
			{ storage: storage1, autoDrain: false, pollIntervalMs: 0, defaultMaxAttempts: 1 }
		)
		cleanups.push(() => outbox1.close())

		await outbox1.enqueue('628111@s.whatsapp.net', { text: 'Once only' }, { idempotencyKey: 'idem-single' })
		await Promise.all([outbox1.processDue(), outbox1.processDue(), outbox1.processDue()])
		expect(sends).toBe(1)

		// 2. Dead job with idempotencyKey can be re-enqueued without SQLite UNIQUE constraint crash
		const failOutbox = createDurableOutbox(
			async () => {
				throw new Error('boom')
			},
			{ storage: storage1, autoDrain: false, pollIntervalMs: 0, defaultMaxAttempts: 1 }
		)
		const deadJob = await failOutbox.enqueue(
			'628222@s.whatsapp.net',
			{ text: 'Try 1' },
			{ idempotencyKey: 'idem-retry' }
		)
		await failOutbox.processDue()
		expect((await failOutbox.getJob(deadJob.id))?.status).toBe('dead')

		const reenqueued = await outbox1.enqueue(
			'628222@s.whatsapp.net',
			{ text: 'Try 2' },
			{ idempotencyKey: 'idem-retry' }
		)
		expect(reenqueued.id).toBe(deadJob.id)
		expect(reenqueued.status).toBe('pending')

		// 3. Simulate crashed 'processing' row -> reopened SQLite storage recovers it to 'pending'
		await storage1.put({ ...reenqueued, status: 'processing' })
		await outbox1.close()

		const storage2 = await createSqliteOutboxStorage(dbPath)
		cleanups.push(() => storage2.close?.())
		expect((await storage2.get(deadJob.id))?.status).toBe('pending')
	})

	it('fixes WriteBehind flush failure retention, SQL MySQL LONGTEXT + AppStateSyncKeyData revival, and HTTP-KV 5xx errors', async () => {
		const backing = useMemoryAuthState()
		let shouldFail = true
		const flakyBacking = {
			...backing,
			state: {
				creds: backing.state.creds,
				keys: {
					...backing.state.keys,
					set: async (data: Parameters<typeof backing.state.keys.set>[0]) => {
						if (shouldFail) throw new Error('transient DB outage')
						await backing.state.keys.set(data)
					}
				}
			}
		}

		const wb = createWriteBehindAuthState(flakyBacking, { flushIntervalMs: 0 })
		cleanups.push(() => wb.close())
		await wb.state.keys.set({ 'identity-key': { k1: Buffer.from([1, 2, 3]) } })
		await expect(wb.flush()).rejects.toThrow('transient DB outage')

		// Dirty key must still be retained & visible in list(), then flushed when backing recovers
		const listed: string[] = []
		for await (const [id] of wb.state.keys.list!('identity-key')) listed.push(id)
		expect(listed).toEqual(['k1'])

		shouldFail = false
		await wb.flush()
		expect(Buffer.from((await backing.state.keys.get('identity-key', ['k1'])).k1!)).toEqual(Buffer.from([1, 2, 3]))

		// SQL MySQL schema uses LONGTEXT and revives AppStateSyncKeyData.keyData as Uint8Array
		const ddls: string[] = []
		const rows = new Map<string, string>()
		const mockSql = {
			query: async (sql: string, params: unknown[] = []) => {
				if (sql.includes('CREATE TABLE')) ddls.push(sql)
				if (sql.includes('INSERT INTO')) {
					for (let i = 0; i < params.length; i += 5) {
						rows.set(`${params[i + 1]}:${params[i + 2]}`, String(params[i + 3]))
					}
				}

				if (sql.includes('SELECT item_id, payload')) {
					const cat = String(params[1])
					return {
						rows: [...rows.entries()]
							.filter(([k]) => k.startsWith(`${cat}:`))
							.map(([k, v]) => ({ item_id: k.slice(cat.length + 1), payload: v }))
					}
				}

				return { rows: [] }
			}
		}
		const sqlAuth = await useSqlAuthState({ executor: mockSql, dialect: 'mysql' })
		expect(ddls.some(d => d.includes('LONGTEXT'))).toBe(true)
		await sqlAuth.state.keys.set({
			'app-state-sync-key': {
				kA: proto.Message.AppStateSyncKeyData.create({ keyData: Buffer.from([9, 8, 7, 6]) })
			}
		})
		const loaded = await sqlAuth.state.keys.get('app-state-sync-key', ['kA'])
		expect(loaded.kA?.keyData).toBeInstanceOf(Uint8Array)
		expect(Buffer.from(loaded.kA!.keyData!)).toEqual(Buffer.from([9, 8, 7, 6]))

		// HTTP-KV list() throws on HTTP 500 instead of silently returning empty
		const errServer = createServer((_req: IncomingMessage, res: ServerResponse) => {
			res.writeHead(500)
			res.end('internal error')
		})
		await new Promise<void>(resolve => errServer.listen(0, '127.0.0.1', resolve))
		cleanups.push(() => {
			errServer.closeAllConnections?.()
			return new Promise<void>(resolve => errServer.close(() => resolve()))
		})
		const errPort = (errServer.address() as AddressInfo).port
		const kvAuth = await useHttpKvAuthState({
			baseUrl: `http://127.0.0.1:${errPort}`,
			fetchImpl: async (url, init) => {
				if (String(url).includes('creds') && (!init?.method || init.method === 'GET')) {
					return new Response('', { status: 404 })
				}

				return fetch(url, init)
			}
		})
		await expect(
			(async () => {
				const entries: unknown[] = []
				for await (const entry of kvAuth.state.keys.list!('session')) {
					entries.push(entry)
				}

				return entries
			})()
		).rejects.toThrow(/HTTP KV list failed/i)
	})

	it('hardens Bridge SSRF/local-file block + Dashboard XSS + Client central dedup/firewall across Fleet & Router', async () => {
		const harness = createWiersectTestHarness({
			bridge: { port: 0, apiKey: 'sec-key' },
			dedup: true,
			inspector: true
		})
		cleanups.push(() => harness.close())

		const info = await harness.client.bridge!.start(0, '127.0.0.1')
		cleanups.push(() => harness.client.bridge!.stop())

		// Local filesystem read attempt blocked with 400
		const lfiRes = await fetch(`${info.url}/send/interactive`, {
			method: 'POST',
			headers: { Authorization: 'Bearer sec-key', 'Content-Type': 'application/json' },
			body: JSON.stringify({ jid: '628111@s.whatsapp.net', payload: { image: { url: '/etc/passwd' } } })
		})
		expect(lfiRes.status).toBe(400)

		// Private SSRF attempt blocked with 400
		const ssrfRes = await fetch(`${info.url}/send/interactive`, {
			method: 'POST',
			headers: { Authorization: 'Bearer sec-key', 'Content-Type': 'application/json' },
			body: JSON.stringify({ jid: '628111@s.whatsapp.net', payload: { image: { url: 'http://127.0.0.1:8080/a.png' } } })
		})
		expect(ssrfRes.status).toBe(400)

		// Dashboard dead-letter rendering uses data-job-id (no inline onclick XSS)
		const html = renderWiersectDashboardHtml({
			status: 'open',
			uptimeSec: 10,
			queueSize: 0,
			queuePending: 0,
			deadLetters: [
				{
					id: "x');alert(1);//",
					jid: '628111@s.whatsapp.net',
					content: { text: 'a' },
					status: 'dead',
					attempts: 1,
					maxAttempts: 1,
					nextAttemptAt: 0,
					createdAt: 0,
					updatedAt: 0
				}
			]
		})
		expect(html).not.toContain('onclick="retryJob(')
		expect(html).toContain('data-job-id="x&#39;);alert(1);//"')

		// Multi-listener onMessage + Fleet BOTH receive the message under dedup: true, and inspector blocks Router too
		let listener1Count = 0
		let fleetCount = 0
		let routerHit = 0
		harness.client.onMessage(() => {
			listener1Count++
		})
		const fleet = createWiersectFleet()
		cleanups.push(() => fleet.stopAll())
		fleet.attach(
			'bot-1',
			Object.assign(harness.client, { closeSession: async () => {}, sessionBackend: 'memory' as const })
		)
		fleet.on('message', () => {
			fleetCount++
		})
		harness.client.router.command('secret', () => {
			routerHit++
		})
		harness.client.inspector!.addInboundGuard('block-keyword', ({ message }) => {
			const txt = message?.conversation ?? ''
			return txt.includes('BLOCKED') ? { allowed: false, reason: 'policy' } : true
		})

		await harness.injectText('628111@s.whatsapp.net', '!secret ok', { id: 'DUP-1' })
		await harness.injectText('628111@s.whatsapp.net', '!secret ok', { id: 'DUP-1' }) // exact duplicate dropped!
		await harness.injectText('628111@s.whatsapp.net', '!secret BLOCKED', { id: 'BLK-1' }) // blocked by inspector!

		expect(listener1Count).toBe(1)
		expect(fleetCount).toBe(1)
		expect(routerHit).toBe(1)
	})

	it('fixes Scheduler 32-bit overflow (>25d), Loader bare-specifier hot-reload, AI Turn 11+ & tool coalescing, and all v4 business/security engines', async () => {
		// 1. Scheduler: 35-day future schedule does NOT fire immediately; NaN throws 400
		const sched = createWiersectScheduler()
		cleanups.push(() => sched.stopAll())
		let firedEarly = false
		sched.scheduleOnce('far-future', Date.now() + 35 * 86_400_000, () => {
			firedEarly = true
		})
		await new Promise(r => setTimeout(r, 30))
		expect(firedEarly).toBe(false)
		expect(() => sched.scheduleOnce('bad', Number.NaN, () => {})).toThrow()

		// 2. Loader: hot-reloads file with bare node: import without ERR_UNSUPPORTED_RESOLVE_REQUEST
		const loaderDir = await fs.mkdtemp(join(tmpdir(), 'wacore-loader-v401-'))
		cleanups.push(() => fs.rm(loaderDir, { recursive: true, force: true }))
		const cmdPath = join(loaderDir, 'sub', 'hello.mjs')
		await fs.mkdir(join(loaderDir, 'sub'), { recursive: true })
		await fs.writeFile(
			cmdPath,
			`import { basename } from 'node:path'\nexport default { name: 'hello', execute: async ctx => { await ctx.reply('v1:' + basename('${cmdPath}')) } }\n`
		)
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())
		const loaderErrors: unknown[] = []
		const loader = createPluginLoader(
			{ router: harness.client.router },
			{
				directory: loaderDir,
				onError: (_file, err) => {
					loaderErrors.push(err)
				}
			}
		)
		const initialLoaded = await loader.loadAll()
		expect(loaderErrors).toEqual([])
		expect(initialLoaded).toHaveLength(1)
		await fs.writeFile(
			cmdPath,
			`import { basename } from 'node:path'\nexport default { name: 'hello', execute: async ctx => { await ctx.reply('v2:' + basename('${cmdPath}')) } }\n`
		)
		expect(await loader.loadFile(cmdPath)).toBeDefined()
		await harness.injectText('628111@s.whatsapp.net', '!hello')
		expect(harness.lastSent()?.content).toEqual({ text: 'v2:hello.mjs' })

		// 3. AI: Turn 11+ keeps leading 'user' role & Anthropic/Gemini coalesce consecutive tool turns
		let observedFirstRole = ''
		const ai = createWiersectAiAgent({
			memory: createConversationMemory({ maxMessagesPerSession: 4 }),
			provider: async ({ messages }) => {
				const nonSys = messages.filter(m => m.role !== 'system')
				observedFirstRole = nonSys[0]?.role ?? ''
				return { text: 'ok' }
			}
		})
		for (let i = 0; i < 6; i++) {
			await ai.chat('sess-1', `msg-${i}`)
			expect(observedFirstRole).toBe('user')
		}

		let anthropicBody: { messages?: Array<{ role: string; content: unknown }> } = {}
		const anth = anthropicProvider({
			apiKey: 'k',
			fetchImpl: async (_u, init) => {
				anthropicBody = JSON.parse(String(init?.body))
				return new Response(JSON.stringify({ content: [{ type: 'text', text: 'done' }] }), { status: 200 })
			}
		})
		await anth({
			messages: [
				{ role: 'user', content: 'run 2 tools' },
				{
					role: 'assistant',
					content: '',
					toolCalls: [
						{ id: 'c1', name: 't1', arguments: {} },
						{ id: 'c2', name: 't2', arguments: {} }
					]
				},
				{ role: 'tool', toolCallId: 'c1', name: 't1', content: 'r1' },
				{ role: 'tool', toolCallId: 'c2', name: 't2', content: 'r2' }
			]
		})
		expect(anthropicBody.messages).toHaveLength(3)
		expect(Array.isArray(anthropicBody.messages?.[2]?.content)).toBe(true)
		expect((anthropicBody.messages?.[2]?.content as unknown[]).length).toBe(2)

		let geminiBody: { contents?: Array<{ role: string; parts: unknown[] }> } = {}
		const gem = geminiProvider({
			apiKey: 'k',
			fetchImpl: async (_u, init) => {
				geminiBody = JSON.parse(String(init?.body))
				return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'done' }] } }] }), {
					status: 200
				})
			}
		})
		await gem({
			messages: [
				{ role: 'user', content: 'run 2 tools' },
				{
					role: 'assistant',
					content: '',
					toolCalls: [
						{ id: 'c1', name: 't1', arguments: {} },
						{ id: 'c2', name: 't2', arguments: {} }
					]
				},
				{ role: 'tool', toolCallId: 'c1', name: 't1', content: 'r1' },
				{ role: 'tool', toolCallId: 'c2', name: 't2', content: 'r2' }
			]
		})
		expect(geminiBody.contents).toHaveLength(3)
		expect(geminiBody.contents?.[2]?.parts).toHaveLength(2)

		// 4. Commerce: stock check on setQuantity & deduction on checkout + NaN/negative guards
		const cart = createCartManager()
		cart.registerProduct({ id: 'gpu', name: 'GPU', price: 1000, stock: 2 })
		cart.addItem('628111@s.whatsapp.net', 'gpu', 1)
		expect(() => cart.setQuantity('628111@s.whatsapp.net', 'gpu', 50)).toThrow(/Insufficient stock/)
		expect(() => cart.setQuantity('628111@s.whatsapp.net', 'gpu', Number.NaN)).toThrow()
		cart.setQuantity('628111@s.whatsapp.net', 'gpu', 0.5)
		expect(cart.getSummary('628111@s.whatsapp.net').items).toHaveLength(0)
		cart.addItem('628111@s.whatsapp.net', 'gpu', 2)
		const order = cart.checkout('628111@s.whatsapp.net')
		expect(order.total).toBe(2000)
		expect(() => cart.addItem('628222@s.whatsapp.net', 'gpu', 1)).toThrow(/Insufficient stock/)

		// 5. Economy & RBAC NaN/negative/ban hardening
		const econ = createEconomyEngine({ startingCoins: 100 })
		expect(() => econ.transferCoins('6281@s.whatsapp.net', '6282@s.whatsapp.net', Number.NaN)).toThrow()
		expect(econ.getProfile('6282@s.whatsapp.net').coins).toBe(100)

		const rbac = createRbac()
		rbac.setRole('628bad@s.whatsapp.net', 'banned')
		rbac.grantVip('628bad@s.whatsapp.net', 60_000)
		expect(rbac.getRole('628bad@s.whatsapp.net')).toBe('banned')
		expect(rbac.isVip('628bad@s.whatsapp.net')).toBe(false)
		expect(() => rbac.deductCredits('6281@s.whatsapp.net', -500)).toThrow(/Invalid credit amount/)
		expect(() => rbac.deductCredits('6281@s.whatsapp.net', Number.NaN)).toThrow(/Invalid credit amount/)

		// 6. CRM, Guard, i18n, Campaigns, Workflows, Contacts
		const crm = createHelpdesk()
		const tck = crm.openTicket('6281@s.whatsapp.net', 'Help')
		expect(crm.recordCsat(tck.id, Number.NaN)).toBe(false)
		expect(crm.recordCsat(tck.id, 10)).toBe(false)

		const urlReport = analyzeUrls('Unduh (https://evil.test/app.apk) dan https://phish.com./login dan http://[::1]/a', {
			blockedDomains: ['phish.com']
		})
		expect(urlReport.safe).toBe(false)
		expect(urlReport.threats.some(t => t.startsWith('apk_download:'))).toBe(true)
		expect(urlReport.threats.some(t => t.startsWith('blocked_domain:'))).toBe(true)
		expect(urlReport.threats.some(t => t.startsWith('raw_ip:'))).toBe(true)

		// Luhn-valid 13-digit WhatsApp JID must NOT be redacted as a payment card!
		const jidPii = maskPiiText('Chat 6281234567896@s.whatsapp.net and 100000000000108@lid')
		expect(jidPii.detections).not.toContain('payment_card')
		expect(jidPii.masked).toContain('6281234567896@s.whatsapp.net')

		expect(detectLocaleFromJid('100000000000101@lid', 'id')).toBe('id')

		expect(renderSpintaxTemplate('{Halo|Hai {Kak|Gan}}', {}, () => 1)).toBe('Hai Gan')
		const camp = createCampaignManager()
		camp.upsertContact({ jid: '6281@s.whatsapp.net', name: 'A' })
		camp.upsertContact({ jid: '6282@s.whatsapp.net', name: 'B' })
		let campCount = 0
		await camp.runCampaign(
			async jid => {
				campCount++
				if (jid.startsWith('6281')) camp.optOut('6282@s.whatsapp.net')
				return undefined
			},
			{ id: 'c1', name: 'Test', variants: [{ id: 'v1', template: 'hi' }] }
		)
		expect(campCount).toBe(1)

		const wf = createWorkflowEngine()
		expect(() =>
			wf.registerWorkflow({
				id: 'bad-re',
				name: 'Bad Regex',
				trigger: { type: 'regex', value: '[unclosed' },
				initialStepId: 's1',
				steps: { s1: { type: 'send_text', text: 'hi' } }
			})
		).toThrow()

		const vcard = buildVCard({
			fullName: 'Budi',
			note: 'Path C:\\new_folder',
			urls: ['https://maps.google.com/?q=-6.2,106.8']
		})
		expect(vcard).toContain('URL:https://maps.google.com/?q=-6.2,106.8')
		const parsedCard = parseVCard(vcard)
		expect(parsedCard.note).toBe('Path C:\\new_folder')
		expect(parsedCard.urls).toEqual(['https://maps.google.com/?q=-6.2,106.8'])
	})
})
