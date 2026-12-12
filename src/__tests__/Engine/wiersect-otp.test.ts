import { afterEach, describe, expect, it } from '@jest/globals'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Buttons, createInteractive, getBizBinaryNode, shouldIncludeBizBinaryNode } from '../../Interactive'
import {
	buildOtpMessage,
	buildOtpStatusMessage,
	createOtpManager,
	createSqliteOtpManager,
	generateOtpCode
} from '../../Otp'
import { createWiersectTestHarness } from '../../Testing'
import { generateWAMessageContent } from '../../Utils'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

describe('@wiersect/wacore/otp standalone native WhatsApp OTP engine (zero SentinelX)', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('generates cryptographically valid numeric & alphanumeric OTPs and rejects out-of-range digit lengths', () => {
		const num6 = generateOtpCode()
		expect(num6).toMatch(/^\d{6}$/)

		const num8 = generateOtpCode(8, 'numeric')
		expect(num8).toMatch(/^\d{8}$/)

		const alpha6 = generateOtpCode(6, 'alphanumeric')
		expect(alpha6).toMatch(/^[2-9A-HJ-NP-Z]{6}$/)

		expect(() => generateOtpCode(3)).toThrow(/between 4 and 12/)
		expect(() => generateOtpCode(13)).toThrow(/between 4 and 12/)
	})

	it('compiles active cta_copy OTP card & button-less gray-footer expired/used cards to valid WA interactive protobufs', async () => {
		const uploadMock = async () => ({ mediaUrl: 'https://example.invalid', directPath: '/mock' })

		// 1. Active Indonesian OTP card with native "Salin kode" cta_copy button + gray expiration footer
		const activePayload = buildOtpMessage('781601', { ttlMs: 5 * 60_000, locale: 'id' })
		const activeProto = await generateWAMessageContent(activePayload, {
			jid: '628111000@s.whatsapp.net',
			upload: uploadMock
		})

		expect(activeProto.interactiveMessage?.body?.text).toBe(
			'*781601* adalah kode verifikasi Anda. Demi keamanan, jangan bagikan kode ini.'
		)
		expect(activeProto.interactiveMessage?.footer?.text).toBe('Kode ini kedaluwarsa dalam 5 menit.')
		expect(activeProto.interactiveMessage?.nativeFlowMessage?.buttons).toHaveLength(1)
		const copyBtn = activeProto.interactiveMessage?.nativeFlowMessage?.buttons?.[0]
		expect(copyBtn?.name).toBe('cta_copy')
		expect(JSON.parse(copyBtn?.buttonParamsJson ?? '{}')).toMatchObject({
			display_text: 'Salin kode',
			copy_code: '781601'
		})
		expect(shouldIncludeBizBinaryNode(activeProto)).toBe(true)
		expect(getBizBinaryNode(activeProto).tag).toBe('biz')
		expect((activePayload as { ai?: boolean }).ai).toBe(false)

		// 2. Expired card: exact gray footer "Kode ini sudah kedaluwarsa." with ZERO copy buttons
		const expiredPayload = buildOtpStatusMessage('781601', 'expired', { locale: 'id' })
		const expiredProto = await generateWAMessageContent(expiredPayload, {
			jid: '628111000@s.whatsapp.net',
			upload: uploadMock
		})

		expect(expiredProto.interactiveMessage?.body?.text).toBe(
			'*781601* adalah kode verifikasi Anda. Demi keamanan, jangan bagikan kode ini.'
		)
		expect(expiredProto.interactiveMessage?.footer?.text).toBe('Kode ini sudah kedaluwarsa.')
		expect(expiredProto.interactiveMessage?.nativeFlowMessage?.buttons).toEqual([])
		expect(shouldIncludeBizBinaryNode(expiredProto)).toBe(true)

		// 3. Used card in English + masked digits + limitedTimeOffer active card + Buttons.otpCopy fluent helper
		const usedEn = buildOtpStatusMessage('••••••', 'used', { locale: 'en' })
		const usedEnProto = await generateWAMessageContent(usedEn, {
			jid: '628111000@s.whatsapp.net',
			upload: uploadMock
		})
		expect(usedEnProto.interactiveMessage?.body?.text).toContain('*••••••* is your verification code.')
		expect(usedEnProto.interactiveMessage?.footer?.text).toBe('This code has already been used.')
		expect(usedEnProto.interactiveMessage?.nativeFlowMessage?.buttons).toEqual([])

		const ltoPayload = buildOtpMessage('992211', {
			locale: 'en',
			useLimitedTimeOffer: true,
			expiresAt: 1_900_000_000_000
		})
		const ltoProto = await generateWAMessageContent(ltoPayload, {
			jid: '628111000@s.whatsapp.net',
			upload: uploadMock
		})
		const ltoParams = JSON.parse(ltoProto.interactiveMessage?.nativeFlowMessage?.messageParamsJson ?? '{}')
		expect(ltoParams.limited_time_offer).toMatchObject({
			copy_code: '992211',
			expiration_time: 1_900_000_000_000
		})

		const fluentOtp = createInteractive()
			.body('*445566* kode verifikasi Anda.')
			.footer('Berlaku 3 menit.')
			.otpCopy('445566', 'Salin kode', 'btn-otp-1')
			.build()
		expect((fluentOtp as { interactiveButtons?: unknown[] }).interactiveButtons?.[0]).toEqual(
			Buttons.otpCopy('445566', 'Salin kode', 'btn-otp-1')
		)
	})

	it('sends active OTP with Salin kode button and automatically replaces it with gray-footer used/expired card', async () => {
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		expect(harness.client.sentinelx).toBeUndefined()

		// 1. Coordinator stateless helpers
		await harness.client.messages.sendOtp('628111222333@s.whatsapp.net', '781601')
		const statelessOut = harness.lastSent()?.content as {
			footer?: string
			interactiveButtons?: Array<{ name?: string; buttonParamsJson?: string }>
		}
		expect(statelessOut.footer).toBe('Kode ini kedaluwarsa dalam 5 menit.')
		expect(statelessOut.interactiveButtons?.[0]?.name).toBe('cta_copy')

		await harness.client.messages.sendOtpStatus('628111222333@s.whatsapp.net', '781601', 'expired')
		const statelessExpired = harness.lastSent()?.content as {
			footer?: string
			interactiveButtons?: unknown[]
		}
		expect(statelessExpired.footer).toBe('Kode ini sudah kedaluwarsa.')
		expect(statelessExpired.interactiveButtons).toEqual([])

		// 2. Full WiersectOtpManager: issue -> verify (with dash formatting) -> auto revoke + gray "Kode ini sudah digunakan."
		const transitions: Array<{ status: string; previous: string }> = []
		const otp = createOtpManager(harness.client, {
			ttlMs: 5 * 60_000,
			cooldownMs: 0,
			maxSendsPerWindow: 0,
			onStatusChange: (record, prev) => {
				transitions.push({ status: record.status, previous: prev })
			}
		})
		cleanups.push(() => otp.close())

		harness.clearOutbox()
		const issued = await otp.issue('628123456789:4@s.whatsapp.net', {
			purpose: 'login',
			code: '781601'
		})
		expect(issued.jid).toBe('628123456789@s.whatsapp.net')
		expect(issued.record.status).toBe('active')
		expect(harness.outbox).toHaveLength(1)
		const sentActive = harness.outbox[0]?.content as {
			text?: string
			footer?: string
			interactiveButtons?: Array<{ name?: string }>
		}
		expect(sentActive.text).toContain('*781601*')
		expect(sentActive.footer).toBe('Kode ini kedaluwarsa dalam 5 menit.')
		expect(sentActive.interactiveButtons?.[0]?.name).toBe('cta_copy')

		// Wrong code decrements attemptsRemaining without invalidating OTP
		const wrong = await otp.verify('628123456789@s.whatsapp.net', '000000', { purpose: 'login' })
		expect(wrong.ok).toBe(false)
		if (!wrong.ok) {
			expect(wrong.reason).toBe('invalid_code')
			expect(wrong.attemptsRemaining).toBe(4)
		}

		// Correct code (formatted with dash) succeeds and triggers 'replace' (delete active + gray-footer used card)
		harness.clearOutbox()
		const verified = await otp.verify('628123456789@s.whatsapp.net', '781-601', { purpose: 'login' })
		expect(verified.ok).toBe(true)
		if (verified.ok) {
			expect(verified.record.status).toBe('used')
		}

		expect(harness.outbox).toHaveLength(2)
		expect('delete' in harness.outbox[0]!.content).toBe(true)
		const usedCard = harness.outbox[1]!.content as {
			text?: string
			footer?: string
			interactiveButtons?: unknown[]
		}
		expect(usedCard.text).toContain('*781601*')
		expect(usedCard.footer).toBe('Kode ini sudah digunakan.')
		expect(usedCard.interactiveButtons).toEqual([])

		// Replaying the same code is rejected with 'used'
		const replay = await otp.verify('628123456789@s.whatsapp.net', '781601', { purpose: 'login' })
		expect(replay.ok).toBe(false)
		if (!replay.ok) {
			expect(replay.reason).toBe('used')
		}

		// 3. Real auto-expire timer flips active OTP to gray "Kode ini sudah kedaluwarsa." automatically
		harness.clearOutbox()
		const shortOtp = createOtpManager(harness.client, {
			ttlMs: 80,
			cooldownMs: 0,
			maxSendsPerWindow: 0
		})
		cleanups.push(() => shortOtp.close())

		const expIssued = await shortOtp.issue('628999000111@s.whatsapp.net', { code: '112233' })
		expect(shortOtp.getActive('628999000111@s.whatsapp.net')?.id).toBe(expIssued.id)

		await sleep(160)
		expect(shortOtp.getRecord(expIssued.id)?.status).toBe('expired')
		// Outbox: [active card, delete active, gray expired card]
		expect(harness.outbox).toHaveLength(3)
		expect('delete' in harness.outbox[1]!.content).toBe(true)
		const expiredCard = harness.outbox[2]!.content as {
			text?: string
			footer?: string
			interactiveButtons?: unknown[]
		}
		expect(expiredCard.text).toContain('*112233*')
		expect(expiredCard.footer).toBe('Kode ini sudah kedaluwarsa.')
		expect(expiredCard.interactiveButtons).toEqual([])

		const afterExpire = await shortOtp.verify('628999000111@s.whatsapp.net', '112233')
		expect(afterExpire.ok).toBe(false)
		if (!afterExpire.ok) {
			expect(afterExpire.reason).toBe('expired')
		}

		expect(transitions).toEqual([{ status: 'used', previous: 'active' }])
	})

	it('enforces cooldown, sliding rate-limits, brute-force lockout, supersede revocation, and alternate end actions', async () => {
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		let clock = 1_700_000_000_000
		const otp = createOtpManager(harness.client, {
			ttlMs: 60_000,
			cooldownMs: 30_000,
			maxSendsPerWindow: 2,
			rateLimitWindowMs: 300_000,
			maxAttempts: 2,
			autoExpireTimer: false,
			now: () => clock
		})
		cleanups.push(() => otp.close())

		const jid = '628555000111@s.whatsapp.net'
		const first = await otp.issue(jid, { code: '101010' })

		// Cooldown blocks immediate resend
		await expect(otp.issue(jid)).rejects.toMatchObject({ output: { statusCode: 429 } })

		// After cooldown passes, second issue supersedes first (revoked)
		clock += 31_000
		const second = await otp.issue(jid, { code: '202020' })
		expect(otp.getRecord(first.id)?.status).toBe('revoked')
		expect(otp.getRecord(second.id)?.status).toBe('active')

		// Third issue inside sliding window triggers window rate limit
		clock += 31_000
		await expect(otp.issue(jid)).rejects.toMatchObject({ output: { statusCode: 429 } })

		// Brute-force lockout after 2 wrong attempts
		harness.clearOutbox()
		const attempt1 = await otp.verify(jid, '999999')
		expect(attempt1.ok).toBe(false)
		if (!attempt1.ok) {
			expect(attempt1.reason).toBe('invalid_code')
			expect(attempt1.attemptsRemaining).toBe(1)
		}

		const attempt2 = await otp.verify(jid, '888888')
		expect(attempt2.ok).toBe(false)
		if (!attempt2.ok) {
			expect(attempt2.reason).toBe('locked')
			expect(attempt2.attemptsRemaining).toBe(0)
		}

		const lockedCard = harness.lastSent()?.content as { footer?: string; interactiveButtons?: unknown[] }
		expect(lockedCard.footer).toContain('dikunci')
		expect(lockedCard.interactiveButtons).toEqual([])

		// Alternative actions: 'notify' (keeps original, sends quoted gray card), 'revoke' (delete only), 'edit' (MESSAGE_EDIT on text mode)
		const notifyMgr = createOtpManager(harness.client, {
			cooldownMs: 0,
			maxSendsPerWindow: 0,
			onExpire: 'notify',
			autoExpireTimer: false
		})
		cleanups.push(() => notifyMgr.close())
		harness.clearOutbox()
		const nIssued = await notifyMgr.issue(jid, { code: '303030' })
		await notifyMgr.expire(nIssued.id)
		expect(harness.outbox).toHaveLength(2)
		expect('delete' in harness.outbox[1]!.content).toBe(false)
		expect((harness.outbox[1]!.content as { footer?: string }).footer).toBe('Kode ini sudah kedaluwarsa.')

		const revokeMgr = createOtpManager(harness.client, {
			cooldownMs: 0,
			maxSendsPerWindow: 0,
			onExpire: 'revoke',
			autoExpireTimer: false
		})
		cleanups.push(() => revokeMgr.close())
		harness.clearOutbox()
		const rIssued = await revokeMgr.issue(jid, { code: '404040' })
		await revokeMgr.expire(rIssued.id)
		expect(harness.outbox).toHaveLength(2)
		expect('delete' in harness.outbox[1]!.content).toBe(true)

		const editMgr = createOtpManager(harness.client, {
			cooldownMs: 0,
			maxSendsPerWindow: 0,
			onExpire: 'edit',
			autoExpireTimer: false,
			template: { deliveryMode: 'text', maskCodeOnEnd: true }
		})
		cleanups.push(() => editMgr.close())
		harness.clearOutbox()
		const eIssued = await editMgr.issue(jid, { code: '505050' })
		await editMgr.expire(eIssued.id)
		expect(harness.outbox).toHaveLength(2)
		const editPayload = harness.outbox[1]!.content as { text?: string; edit?: unknown }
		expect(editPayload.edit).toBeDefined()
		expect(editPayload.text).toContain('*••••••*')
		expect(editPayload.text).toContain('Kode ini sudah kedaluwarsa.')
	})

	it('persists only salted HMAC hashes in SQLite (zero plaintext on disk) and verifies cleanly across restarts', async () => {
		const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-otp-sqlite-'))
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
		const dbPath = join(dir, 'otp.db')

		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		const jid = '628777888999@s.whatsapp.net'
		const mgr1 = await createSqliteOtpManager(dbPath, harness.client, {
			ttlMs: 5 * 60_000,
			cooldownMs: 0,
			autoExpireTimer: false
		})
		const issued = await mgr1.issue(jid, { purpose: 'withdraw', code: '849201' })
		mgr1.close()

		// Confirm plaintext OTP code NEVER appears in the SQLite file on disk
		const rawDbBytes = await fs.readFile(dbPath)
		expect(rawDbBytes.toString('latin1')).not.toContain('849201')

		// Reopen fresh instance on same SQLite DB and verify
		const mgr2 = await createSqliteOtpManager(dbPath, harness.client, {
			ttlMs: 5 * 60_000,
			cooldownMs: 0,
			autoExpireTimer: false
		})
		cleanups.push(() => mgr2.close())

		expect(mgr2.getActive(jid, 'withdraw')?.id).toBe(issued.id)

		harness.clearOutbox()
		const check = await mgr2.verify(jid, '849201', { purpose: 'withdraw' })
		expect(check.ok).toBe(true)
		if (check.ok) {
			expect(check.record.status).toBe('used')
		}

		// After restart without plaintext in RAM, replacement card gracefully masks code with gray footer
		const usedAfterRestart = harness.lastSent()?.content as {
			text?: string
			footer?: string
			interactiveButtons?: unknown[]
		}
		expect(usedAfterRestart.text).toContain('*••••••*')
		expect(usedAfterRestart.footer).toBe('Kode ini sudah digunakan.')
		expect(usedAfterRestart.interactiveButtons).toEqual([])
	})
})
