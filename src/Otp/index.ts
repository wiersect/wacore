import { Boom } from '@hapi/boom'
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'crypto'
import { openSqliteSnapshotTable, type SqliteDatabaseTarget, type SqliteSnapshotHandle } from '../Store/sqlite-kv'
import type { AnyMessageContent, MiscMessageGenerationOptions, WAMessage, WAMessageKey } from '../Types'
import { jidNormalizedUser } from '../WABinary'

export type OtpLocale = 'id' | 'en'
export type OtpCharset = 'numeric' | 'alphanumeric'
export type OtpStatus = 'active' | 'used' | 'expired' | 'revoked' | 'locked'
export type OtpTerminalStatus = Exclude<OtpStatus, 'active'>
export type OtpDeliveryMode = 'interactive' | 'text'

/**
 * Automatic WhatsApp message update action triggered when an OTP expires, is verified/used, is revoked, or locks out.
 * - `'replace'` (default): Revokes the active message (removing the clickable "Salin kode" button) and sends a clean
 *   button-less interactive card with muted gray footer text (e.g. `"Kode ini sudah kedaluwarsa."`).
 * - `'notify'`: Keeps the original message untouched (no deleted-message tombstone) and replies with the gray-footer status card.
 * - `'revoke'`: Deletes the active OTP message for everyone without sending a replacement bubble.
 * - `'edit'`: Sends a WhatsApp `MESSAGE_EDIT` updating the message text in place (best paired with `deliveryMode: 'text'`).
 * - `'none'`: Updates internal OTP state only without sending any follow-up WhatsApp stanza.
 */
export type OtpEndAction = 'replace' | 'notify' | 'revoke' | 'edit' | 'none'

export type OtpTemplateOptions = {
	/** Default copy language preset (`'id'` Indonesian or `'en'` English; default: `'id'`) */
	locale?: OtpLocale
	/** Validity duration in milliseconds used for the active footer text (default: `300_000` = 5 minutes) */
	ttlMs?: number
	/** Optional header title above the OTP body (omitted by default for clean WhatsApp Auth look) */
	title?: string
	/** Optional header subtitle */
	subtitle?: string
	/** Optional brand/app name interpolated via `{{appName}}` in custom templates */
	appName?: string
	/** Custom body template supporting `{{code}}`, `{{minutes}}`, and `{{appName}}` */
	body?: string
	/** Custom muted-gray footer while active (default ID: `'Kode ini kedaluwarsa dalam {{minutes}} menit.'`) */
	activeFooter?: string
	/** Custom muted-gray footer when expired (default ID: `'Kode ini sudah kedaluwarsa.'`) */
	expiredFooter?: string
	/** Custom muted-gray footer when already used (default ID: `'Kode ini sudah digunakan.'`) */
	usedFooter?: string
	/** Custom muted-gray footer when revoked/superseded (default ID: `'Kode ini sudah dibatalkan.'`) */
	revokedFooter?: string
	/** Custom muted-gray footer when locked after max failed attempts */
	lockedFooter?: string
	/** Label on the native WhatsApp `cta_copy` button (default ID: `'Salin kode'`, EN: `'Copy code'`) */
	copyButtonText?: string
	/** Rendering mode: `'interactive'` (default, native `cta_copy` button + gray footer) or `'text'` */
	deliveryMode?: OtpDeliveryMode
	/** Attach WhatsApp `limited_time_offer` expiration metadata alongside `cta_copy` (default: `false`) */
	useLimitedTimeOffer?: boolean
	/** Mask OTP digits (`••••••`) in the expired/used status message instead of repeating the original code (default: `false`) */
	maskCodeOnEnd?: boolean
}

export type OtpSender = {
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
}

export type OtpRecord = {
	id: string
	jid: string
	purpose: string
	status: OtpStatus
	createdAt: number
	expiresAt: number
	consumedAt?: number
	attempts: number
	maxAttempts: number
	digits: number
	charset: OtpCharset
	messageKey?: WAMessageKey
	metadata?: Record<string, unknown>
}

export type OtpIssueOptions = {
	/** Logical scope such as `'login'`, `'register'`, `'withdraw'`, `'reset-password'` (default: `'default'`) */
	purpose?: string
	/** Provide a custom OTP code instead of auto-generating one */
	code?: string
	/** Override code length for this OTP (`4–12`) */
	digits?: number
	/** Override code charset (`'numeric'` or `'alphanumeric'`) */
	charset?: OtpCharset
	/** Override validity TTL in milliseconds */
	ttlMs?: number
	/** Override maximum verification attempts before lockout */
	maxAttempts?: number
	/** Override template options for this OTP */
	template?: OtpTemplateOptions
	/** Override WhatsApp sender for this call (set `null` to issue headless without sending) */
	sender?: OtpSender | null
	/** Extra `sendMessage` generation options (e.g. `quoted`) */
	sendOptions?: MiscMessageGenerationOptions
	/** Skip resend cooldown and window rate limits (e.g. admin resend) */
	bypassRateLimit?: boolean
	/** Arbitrary caller metadata stored with the OTP record */
	metadata?: Record<string, unknown>
}

export type OtpIssueResult = {
	id: string
	code: string
	jid: string
	purpose: string
	expiresAt: number
	record: OtpRecord
	sentMessage?: WAMessage
}

export type OtpVerifyOptions = {
	purpose?: string
	/** Optional exact OTP record ID (otherwise checks latest record for `(jid, purpose)`) */
	id?: string
	/** Override WhatsApp sender used for the `onUsed` / `onExpire` / `onLock` action */
	sender?: OtpSender | null
}

export type OtpVerifyFailureReason = 'not_found' | 'expired' | 'used' | 'revoked' | 'locked' | 'invalid_code'

export type OtpVerifyResult =
	| {
			ok: true
			record: OtpRecord
	  }
	| {
			ok: false
			reason: OtpVerifyFailureReason
			attemptsRemaining?: number
			record?: OtpRecord
	  }

export type OtpManagerOptions = {
	/** Default code length (`4–12`, default: `6`) */
	digits?: number
	/** Default code alphabet (`'numeric'` or `'alphanumeric'`, default: `'numeric'`) */
	charset?: OtpCharset
	/** Default OTP validity duration in ms (default: `300_000` = 5 minutes) */
	ttlMs?: number
	/** Default maximum verification attempts before lockout (default: `5`) */
	maxAttempts?: number
	/** Minimum resend cooldown per `(jid, purpose)` in ms (default: `60_000`; set `0` to disable) */
	cooldownMs?: number
	/** Maximum OTPs sent per JID inside `rateLimitWindowMs` (default: `5`; set `0` to disable) */
	maxSendsPerWindow?: number
	/** Sliding rate-limit window duration in ms (default: `900_000` = 15 minutes) */
	rateLimitWindowMs?: number
	/** Action executed when an OTP expires (default: `'replace'`) */
	onExpire?: OtpEndAction
	/** Action executed when an OTP is verified/consumed (default: `'replace'`) */
	onUsed?: OtpEndAction
	/** Action executed when an OTP is revoked or superseded (default: `'replace'`) */
	onRevoke?: OtpEndAction
	/** Action executed when an OTP locks out after max failed attempts (default: `'replace'`) */
	onLock?: OtpEndAction
	/** Automatically schedule `.unref()` timers to trigger `onExpire` at `expiresAt` (default: `true`) */
	autoExpireTimer?: boolean
	/** Default WhatsApp OTP message copy & rendering options */
	template?: OtpTemplateOptions
	/** Optional hook called whenever an OTP transitions out of `'active'` */
	onStatusChange?: (record: OtpRecord, previousStatus: OtpStatus) => void | Promise<void>
	/** Optional error handler when a WhatsApp update/revoke action fails */
	onActionError?: (error: unknown, record: OtpRecord, action: OtpEndAction) => void
	/** Optional clock override for deterministic testing */
	now?: () => number
}

type StoredOtpEntry = OtpRecord & {
	salt: string
	codeHash: string
	templateSnapshot?: OtpTemplateOptions
}

export type OtpSnapshot = {
	records: StoredOtpEntry[]
	sendHistory: Record<string, number[]>
}

const ALPHANUMERIC_OTP_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const MAX_TIMEOUT_MS = 2_147_483_647

const LOCALE_DEFAULTS: Record<
	OtpLocale,
	{
		body: string
		activeFooter: string
		expiredFooter: string
		usedFooter: string
		revokedFooter: string
		lockedFooter: string
		copyButtonText: string
	}
> = {
	id: {
		body: '*{{code}}* adalah kode verifikasi Anda. Demi keamanan, jangan bagikan kode ini.',
		activeFooter: 'Kode ini kedaluwarsa dalam {{minutes}} menit.',
		expiredFooter: 'Kode ini sudah kedaluwarsa.',
		usedFooter: 'Kode ini sudah digunakan.',
		revokedFooter: 'Kode ini sudah dibatalkan.',
		lockedFooter: 'Kode ini dikunci karena terlalu banyak percobaan.',
		copyButtonText: 'Salin kode'
	},
	en: {
		body: '*{{code}}* is your verification code. For your security, do not share this code.',
		activeFooter: 'This code expires in {{minutes}} minutes.',
		expiredFooter: 'This code has expired.',
		usedFooter: 'This code has already been used.',
		revokedFooter: 'This code has been invalidated.',
		lockedFooter: 'This code was locked after too many failed attempts.',
		copyButtonText: 'Copy code'
	}
}

const normJid = (jid: string): string => jidNormalizedUser(jid) || jid.trim()

const normalizePurpose = (purpose?: string): string => {
	const cleaned = purpose?.trim()
	return cleaned && cleaned.length > 0 ? cleaned : 'default'
}

const clampDigits = (digits?: number): number => {
	const value = Math.round(digits ?? 6)
	if (!Number.isFinite(value) || value < 4 || value > 12) {
		throw new Boom('OTP digits must be an integer between 4 and 12', { statusCode: 400 })
	}

	return value
}

const formatMinutes = (ttlMs: number): string => {
	const minutes = Math.max(1, Math.ceil(ttlMs / 60_000))
	return String(minutes)
}

const interpolateTemplate = (template: string, vars: { code: string; minutes: string; appName: string }): string =>
	template
		.replace(/\{\{\s*code\s*\}\}/g, vars.code)
		.replace(/\{\{\s*minutes\s*\}\}/g, vars.minutes)
		.replace(/\{\{\s*appName\s*\}\}/g, vars.appName)

const normalizeInputCode = (code: string, charset: OtpCharset): string => {
	const compact = code.trim().replace(/[\s-]+/g, '')
	return charset === 'alphanumeric' ? compact.toUpperCase() : compact
}

const hashOtpCode = (salt: string, normalizedCode: string): string =>
	createHmac('sha256', salt).update(normalizedCode).digest('hex')

const verifyOtpHash = (salt: string, expectedHex: string, candidate: string): boolean => {
	const candidateHex = hashOtpCode(salt, candidate)
	const expectedBuf = Buffer.from(expectedHex, 'hex')
	const candidateBuf = Buffer.from(candidateHex, 'hex')
	if (expectedBuf.length !== candidateBuf.length) {
		return false
	}

	return timingSafeEqual(expectedBuf, candidateBuf)
}

const maskCode = (digits: number): string => '•'.repeat(Math.max(4, Math.min(12, digits)))

const toPublicRecord = (entry: StoredOtpEntry): OtpRecord => ({
	id: entry.id,
	jid: entry.jid,
	purpose: entry.purpose,
	status: entry.status,
	createdAt: entry.createdAt,
	expiresAt: entry.expiresAt,
	...(entry.consumedAt !== undefined ? { consumedAt: entry.consumedAt } : {}),
	attempts: entry.attempts,
	maxAttempts: entry.maxAttempts,
	digits: entry.digits,
	charset: entry.charset,
	...(entry.messageKey ? { messageKey: { ...entry.messageKey } } : {}),
	...(entry.metadata ? { metadata: { ...entry.metadata } } : {})
})

/**
 * Generates a cryptographically secure One-Time Password using Node's `crypto.randomInt`.
 */
export const generateOtpCode = (digits = 6, charset: OtpCharset = 'numeric'): string => {
	const len = clampDigits(digits)
	if (charset === 'alphanumeric') {
		let out = ''
		for (let i = 0; i < len; i++) {
			out += ALPHANUMERIC_OTP_CHARS[randomInt(0, ALPHANUMERIC_OTP_CHARS.length)]
		}

		return out
	}

	let out = ''
	for (let i = 0; i < len; i++) {
		out += String(randomInt(0, 10))
	}

	return out
}

const resolveStatusFooter = (
	status: OtpTerminalStatus,
	options: OtpTemplateOptions | undefined,
	localeDefaults: (typeof LOCALE_DEFAULTS)[OtpLocale]
): string => {
	if (status === 'used') {
		return options?.usedFooter ?? localeDefaults.usedFooter
	}

	if (status === 'revoked') {
		return options?.revokedFooter ?? localeDefaults.revokedFooter
	}

	if (status === 'locked') {
		return options?.lockedFooter ?? localeDefaults.lockedFooter
	}

	return options?.expiredFooter ?? localeDefaults.expiredFooter
}

/**
 * Builds a WhatsApp OTP verification message with a native `cta_copy` ("Salin kode" / "Copy code") button
 * and muted gray expiration footer text (`interactiveMessage.footer`).
 */
export const buildOtpMessage = (
	code: string,
	options: OtpTemplateOptions & { buttonId?: string; expiresAt?: number } = {}
): AnyMessageContent => {
	const cleanedCode = code.trim()
	if (!cleanedCode) {
		throw new Boom('OTP code cannot be empty', { statusCode: 400 })
	}

	const locale: OtpLocale = options.locale ?? 'id'
	const defaults = LOCALE_DEFAULTS[locale]
	const ttlMs = Math.max(50, options.ttlMs ?? 5 * 60_000)
	const vars = {
		code: cleanedCode,
		minutes: formatMinutes(ttlMs),
		appName: options.appName?.trim() ?? ''
	}

	const bodyText = interpolateTemplate(options.body ?? defaults.body, vars)
	const footerText = interpolateTemplate(options.activeFooter ?? defaults.activeFooter, vars)
	const deliveryMode: OtpDeliveryMode = options.deliveryMode ?? 'interactive'

	if (deliveryMode === 'text') {
		return {
			text: `${bodyText}\n\n_${footerText}_`
		}
	}

	const copyButtonText = options.copyButtonText ?? defaults.copyButtonText
	const buttonId = options.buttonId ?? `otp_copy_${randomBytes(4).toString('hex')}`

	return {
		text: bodyText,
		footer: footerText,
		...(options.title ? { title: options.title } : {}),
		...(options.subtitle ? { subtitle: options.subtitle } : {}),
		...(options.useLimitedTimeOffer
			? {
					offer: {
						text: footerText,
						copyCode: cleanedCode,
						expirationTime: options.expiresAt ?? Date.now() + ttlMs
					}
				}
			: {}),
		interactiveButtons: [
			{
				name: 'cta_copy',
				buttonParamsJson: JSON.stringify({
					display_text: copyButtonText,
					id: buttonId,
					copy_code: cleanedCode
				})
			}
		],
		ai: false
	}
}

/**
 * Builds the expired/used/revoked/locked OTP card with muted gray footer text
 * (`"Kode ini sudah kedaluwarsa."` / `"Kode ini sudah digunakan."`) and zero copy buttons.
 */
export const buildOtpStatusMessage = (
	codeOrMasked: string,
	status: OtpTerminalStatus,
	options: OtpTemplateOptions = {}
): AnyMessageContent => {
	const locale: OtpLocale = options.locale ?? 'id'
	const defaults = LOCALE_DEFAULTS[locale]
	const ttlMs = Math.max(50, options.ttlMs ?? 5 * 60_000)
	const vars = {
		code: codeOrMasked.trim() || '••••••',
		minutes: formatMinutes(ttlMs),
		appName: options.appName?.trim() ?? ''
	}

	const bodyText = interpolateTemplate(options.body ?? defaults.body, vars)
	const footerText = interpolateTemplate(resolveStatusFooter(status, options, defaults), vars)
	const deliveryMode: OtpDeliveryMode = options.deliveryMode ?? 'interactive'

	if (deliveryMode === 'text') {
		return {
			text: `${bodyText}\n\n_${footerText}_`
		}
	}

	return {
		text: bodyText,
		footer: footerText,
		...(options.title ? { title: options.title } : {}),
		...(options.subtitle ? { subtitle: options.subtitle } : {}),
		interactiveButtons: [],
		ai: false
	}
}

/**
 * Native, standalone WhatsApp OTP verification lifecycle engine (`@wiersect/wacore/otp`):
 * - Cryptographically secure OTP generation + salted HMAC-SHA256 hash storage (no plaintext persisted to SQLite)
 * - Native WhatsApp `"Salin kode"` (`cta_copy`) button + gray expiration/used footer card
 * - Automatic `.unref()` expiration timers + instant invalidation on `verify()`
 * - Resend cooldown, sliding window rate-limiting, brute-force lockout, and optional SQLite persistence
 */
export class WiersectOtpManager {
	private readonly records = new Map<string, StoredOtpEntry>()
	private readonly latestByScope = new Map<string, string>()
	private readonly sendHistory = new Map<string, number[]>()
	private readonly ephemeralDisplayCodes = new Map<string, string>()
	private readonly sentMessages = new Map<string, WAMessage>()
	private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
	private readonly digits: number
	private readonly charset: OtpCharset
	private readonly ttlMs: number
	private readonly maxAttempts: number
	private readonly cooldownMs: number
	private readonly maxSendsPerWindow: number
	private readonly rateLimitWindowMs: number
	private readonly onExpire: OtpEndAction
	private readonly onUsed: OtpEndAction
	private readonly onRevoke: OtpEndAction
	private readonly onLock: OtpEndAction
	private readonly autoExpireTimer: boolean
	private readonly template: OtpTemplateOptions
	private readonly onStatusChange?: (record: OtpRecord, previousStatus: OtpStatus) => void | Promise<void>
	private readonly onActionError?: (error: unknown, record: OtpRecord, action: OtpEndAction) => void
	private readonly now: () => number
	private sender?: OtpSender
	private sqliteHandle?: SqliteSnapshotHandle

	constructor(sender?: OtpSender, options: OtpManagerOptions = {}) {
		this.sender = sender
		this.digits = clampDigits(options.digits ?? 6)
		this.charset = options.charset ?? 'numeric'
		this.ttlMs = Math.max(50, options.ttlMs ?? 5 * 60_000)
		this.maxAttempts = Math.max(1, Math.round(options.maxAttempts ?? 5))
		this.cooldownMs = Math.max(0, options.cooldownMs ?? 60_000)
		this.maxSendsPerWindow = Math.max(0, Math.round(options.maxSendsPerWindow ?? 5))
		this.rateLimitWindowMs = Math.max(1_000, options.rateLimitWindowMs ?? 15 * 60_000)
		this.onExpire = options.onExpire ?? 'replace'
		this.onUsed = options.onUsed ?? 'replace'
		this.onRevoke = options.onRevoke ?? 'replace'
		this.onLock = options.onLock ?? 'replace'
		this.autoExpireTimer = options.autoExpireTimer !== false
		this.template = { ...(options.template ?? {}) }
		this.onStatusChange = options.onStatusChange
		this.onActionError = options.onActionError
		this.now = options.now ?? (() => Date.now())
	}

	/** Attaches or swaps the WhatsApp sender (`WiersectClient` or `WASocket`) used to deliver & update OTP cards. */
	setSender(sender: OtpSender | undefined): this {
		this.sender = sender
		return this
	}

	private scopeKey(jid: string, purpose: string): string {
		return `${normJid(jid)}::${normalizePurpose(purpose)}`
	}

	private persistState(): void {
		this.sqliteHandle?.save(this.exportSnapshot())
	}

	async bindSqlite(dbPathOrHandle: SqliteDatabaseTarget, namespace = 'otp'): Promise<this> {
		this.sqliteHandle?.close()
		this.sqliteHandle = await openSqliteSnapshotTable(dbPathOrHandle, namespace)
		const saved = this.sqliteHandle.load<OtpSnapshot>()
		if (saved && Array.isArray(saved.records)) {
			this.importSnapshot(saved)
		} else {
			this.persistState()
		}

		return this
	}

	/** Clears all scheduled expiry timers and closes any bound SQLite handle cleanly. */
	close(): void {
		for (const timer of this.timers.values()) {
			clearTimeout(timer)
		}

		this.timers.clear()
		this.ephemeralDisplayCodes.clear()
		this.sentMessages.clear()
		this.sqliteHandle?.close()
		this.sqliteHandle = undefined
	}

	exportSnapshot(): OtpSnapshot {
		const sendHistoryObj: Record<string, number[]> = {}
		for (const [jid, timestamps] of this.sendHistory.entries()) {
			sendHistoryObj[jid] = [...timestamps]
		}

		return {
			records: Array.from(this.records.values()).map(entry => ({
				...entry,
				...(entry.messageKey ? { messageKey: { ...entry.messageKey } } : {}),
				...(entry.metadata ? { metadata: { ...entry.metadata } } : {}),
				...(entry.templateSnapshot ? { templateSnapshot: { ...entry.templateSnapshot } } : {})
			})),
			sendHistory: sendHistoryObj
		}
	}

	importSnapshot(snapshot: OtpSnapshot): void {
		for (const timer of this.timers.values()) {
			clearTimeout(timer)
		}

		this.timers.clear()
		this.records.clear()
		this.latestByScope.clear()
		this.sendHistory.clear()

		const sorted = [...snapshot.records].sort((a, b) => a.createdAt - b.createdAt)
		for (const entry of sorted) {
			const normalizedEntry: StoredOtpEntry = {
				...entry,
				jid: normJid(entry.jid),
				purpose: normalizePurpose(entry.purpose)
			}
			this.records.set(normalizedEntry.id, normalizedEntry)
			this.latestByScope.set(this.scopeKey(normalizedEntry.jid, normalizedEntry.purpose), normalizedEntry.id)
			if (normalizedEntry.status === 'active') {
				this.scheduleExpiry(normalizedEntry)
			}
		}

		for (const [jid, timestamps] of Object.entries(snapshot.sendHistory ?? {})) {
			if (Array.isArray(timestamps)) {
				this.sendHistory.set(
					normJid(jid),
					timestamps.filter(ts => typeof ts === 'number' && Number.isFinite(ts))
				)
			}
		}

		this.persistState()
	}

	private clearTimer(id: string): void {
		const existing = this.timers.get(id)
		if (existing) {
			clearTimeout(existing)
			this.timers.delete(id)
		}
	}

	private scheduleExpiry(entry: StoredOtpEntry): void {
		this.clearTimer(entry.id)
		if (!this.autoExpireTimer || entry.status !== 'active') {
			return
		}

		const remainingMs = Math.max(0, entry.expiresAt - this.now())
		const delay = Math.min(remainingMs, MAX_TIMEOUT_MS)
		const timer = setTimeout(() => {
			this.timers.delete(entry.id)
			const current = this.records.get(entry.id)
			if (current?.status !== 'active') {
				return
			}

			if (this.now() < current.expiresAt) {
				this.scheduleExpiry(current)
				return
			}

			void this.transitionEntry(current, 'expired')
		}, delay)
		timer.unref?.()
		this.timers.set(entry.id, timer)
	}

	private actionForStatus(status: OtpTerminalStatus): OtpEndAction {
		if (status === 'used') {
			return this.onUsed
		}

		if (status === 'revoked') {
			return this.onRevoke
		}

		if (status === 'locked') {
			return this.onLock
		}

		return this.onExpire
	}

	private async executeEndAction(
		entry: StoredOtpEntry,
		status: OtpTerminalStatus,
		displayCode: string,
		senderOverride?: OtpSender | null
	): Promise<void> {
		const action = this.actionForStatus(status)
		const effectiveSender = senderOverride === undefined ? this.sender : senderOverride
		if (action === 'none' || !effectiveSender) {
			return
		}

		const mergedTemplate: OtpTemplateOptions = {
			...this.template,
			...(entry.templateSnapshot ?? {})
		}
		const renderedCode = mergedTemplate.maskCodeOnEnd ? maskCode(entry.digits) : displayCode
		const publicRecord = toPublicRecord(entry)

		try {
			if (action === 'revoke') {
				if (entry.messageKey) {
					await effectiveSender.sendMessage(entry.jid, { delete: entry.messageKey })
				}

				return
			}

			if (action === 'edit') {
				if (entry.messageKey) {
					const textPayload = buildOtpStatusMessage(renderedCode, status, {
						...mergedTemplate,
						deliveryMode: 'text'
					}) as { text: string }
					await effectiveSender.sendMessage(entry.jid, {
						text: textPayload.text,
						edit: entry.messageKey
					})
				}

				return
			}

			if (action === 'notify') {
				const originalMsg = this.sentMessages.get(entry.id)
				const statusContent = buildOtpStatusMessage(renderedCode, status, mergedTemplate)
				await effectiveSender.sendMessage(entry.jid, statusContent, originalMsg ? { quoted: originalMsg } : undefined)
				return
			}

			// Default: 'replace' — delete the active button card and send clean gray-footer card without buttons
			if (entry.messageKey) {
				await effectiveSender.sendMessage(entry.jid, { delete: entry.messageKey })
			}

			const statusContent = buildOtpStatusMessage(renderedCode, status, mergedTemplate)
			await effectiveSender.sendMessage(entry.jid, statusContent)
		} catch (error) {
			this.onActionError?.(error, publicRecord, action)
		}
	}

	private async transitionEntry(
		entry: StoredOtpEntry,
		nextStatus: OtpTerminalStatus,
		senderOverride?: OtpSender | null
	): Promise<OtpRecord> {
		if (entry.status !== 'active') {
			return toPublicRecord(entry)
		}

		const previousStatus = entry.status
		this.clearTimer(entry.id)
		entry.status = nextStatus
		entry.consumedAt = this.now()
		const displayCode = this.ephemeralDisplayCodes.get(entry.id) ?? maskCode(entry.digits)
		this.ephemeralDisplayCodes.delete(entry.id)
		this.persistState()

		await this.executeEndAction(entry, nextStatus, displayCode, senderOverride)
		this.sentMessages.delete(entry.id)

		const snapshot = toPublicRecord(entry)
		try {
			await this.onStatusChange?.(snapshot, previousStatus)
		} catch (error) {
			this.onActionError?.(error, snapshot, this.actionForStatus(nextStatus))
		}

		return snapshot
	}

	private enforceRateLimits(jid: string, purpose: string, nowTs: number): void {
		const scope = this.scopeKey(jid, purpose)
		const latestId = this.latestByScope.get(scope)
		if (this.cooldownMs > 0 && latestId) {
			const latest = this.records.get(latestId)
			if (latest && nowTs - latest.createdAt < this.cooldownMs) {
				const retryAfterMs = this.cooldownMs - (nowTs - latest.createdAt)
				throw new Boom(`OTP resend cooldown active; retry in ${Math.ceil(retryAfterMs / 1000)}s`, {
					statusCode: 429,
					data: { retryAfterMs, reason: 'cooldown' }
				})
			}
		}

		if (this.maxSendsPerWindow > 0) {
			const history = (this.sendHistory.get(jid) ?? []).filter(ts => nowTs - ts < this.rateLimitWindowMs)
			this.sendHistory.set(jid, history)
			if (history.length >= this.maxSendsPerWindow) {
				const oldest = history[0] ?? nowTs
				const retryAfterMs = Math.max(1_000, this.rateLimitWindowMs - (nowTs - oldest))
				throw new Boom(`OTP rate limit exceeded (${this.maxSendsPerWindow} sends per window)`, {
					statusCode: 429,
					data: { retryAfterMs, reason: 'rate_limit' }
				})
			}
		}
	}

	/**
	 * Issues a new OTP for `jid`, supersedes any previous active OTP in the same scope,
	 * sends the WhatsApp verification card with `"Salin kode"` (`cta_copy`) button, and schedules automatic expiry.
	 */
	async issue(jid: string, options: OtpIssueOptions = {}): Promise<OtpIssueResult> {
		const normalizedJid = normJid(jid)
		const purpose = normalizePurpose(options.purpose)
		const nowTs = this.now()

		if (!options.bypassRateLimit) {
			this.enforceRateLimits(normalizedJid, purpose, nowTs)
		}

		const charset: OtpCharset = options.charset ?? this.charset
		const rawCode = options.code?.trim()
		const code = rawCode && rawCode.length > 0 ? rawCode : generateOtpCode(options.digits ?? this.digits, charset)
		const digits = rawCode ? rawCode.length : clampDigits(options.digits ?? this.digits)
		const ttlMs = Math.max(50, options.ttlMs ?? this.ttlMs)
		const maxAttempts = Math.max(1, Math.round(options.maxAttempts ?? this.maxAttempts))
		const expiresAt = nowTs + ttlMs

		// Supersede any existing active OTP in the same (jid, purpose) scope
		const scope = this.scopeKey(normalizedJid, purpose)
		const prevId = this.latestByScope.get(scope)
		if (prevId) {
			const prev = this.records.get(prevId)
			if (prev?.status === 'active') {
				await this.transitionEntry(prev, 'revoked', options.sender)
			}
		}

		const id = `otp_${randomBytes(8).toString('hex')}`
		const salt = randomBytes(16).toString('hex')
		const normalizedCode = normalizeInputCode(code, charset)
		const codeHash = hashOtpCode(salt, normalizedCode)

		const mergedTemplate: OtpTemplateOptions = {
			...this.template,
			...(options.template ?? {}),
			ttlMs
		}

		const effectiveSender = options.sender === undefined ? this.sender : options.sender
		let sentMessage: WAMessage | undefined
		if (effectiveSender) {
			const payload = buildOtpMessage(code, {
				...mergedTemplate,
				buttonId: `otp_copy_${id}`,
				expiresAt
			})
			sentMessage = await effectiveSender.sendMessage(normalizedJid, payload, options.sendOptions)
		}

		const entry: StoredOtpEntry = {
			id,
			jid: normalizedJid,
			purpose,
			status: 'active',
			createdAt: nowTs,
			expiresAt,
			attempts: 0,
			maxAttempts,
			digits,
			charset,
			salt,
			codeHash,
			templateSnapshot: mergedTemplate,
			...(sentMessage?.key ? { messageKey: { ...sentMessage.key } } : {}),
			...(options.metadata ? { metadata: { ...options.metadata } } : {})
		}

		this.records.set(id, entry)
		this.latestByScope.set(scope, id)
		this.ephemeralDisplayCodes.set(id, code)
		if (sentMessage) {
			this.sentMessages.set(id, sentMessage)
		}

		const history = (this.sendHistory.get(normalizedJid) ?? []).filter(ts => nowTs - ts < this.rateLimitWindowMs)
		history.push(nowTs)
		this.sendHistory.set(normalizedJid, history)

		this.persistState()
		this.scheduleExpiry(entry)

		return {
			id,
			code,
			jid: normalizedJid,
			purpose,
			expiresAt,
			record: toPublicRecord(entry),
			...(sentMessage ? { sentMessage } : {})
		}
	}

	/**
	 * Verifies a user-submitted OTP using constant-time comparison (`crypto.timingSafeEqual`).
	 * Immediately transitions the OTP to `'used'` on match (triggering `onUsed` gray-footer card),
	 * `'expired'` if past `expiresAt`, or `'locked'` after `maxAttempts` failures.
	 */
	async verify(jid: string, inputCode: string, options: OtpVerifyOptions = {}): Promise<OtpVerifyResult> {
		const normalizedJid = normJid(jid)
		const purpose = normalizePurpose(options.purpose)
		const targetId = options.id ?? this.latestByScope.get(this.scopeKey(normalizedJid, purpose))
		if (!targetId) {
			return { ok: false, reason: 'not_found' }
		}

		const entry = this.records.get(targetId)
		if (entry?.jid !== normalizedJid) {
			return { ok: false, reason: 'not_found' }
		}

		if (entry.status !== 'active') {
			return { ok: false, reason: entry.status, record: toPublicRecord(entry) }
		}

		if (this.now() >= entry.expiresAt) {
			const expiredRecord = await this.transitionEntry(entry, 'expired', options.sender)
			return { ok: false, reason: 'expired', record: expiredRecord }
		}

		const normalizedCandidate = normalizeInputCode(inputCode, entry.charset)
		if (normalizedCandidate && verifyOtpHash(entry.salt, entry.codeHash, normalizedCandidate)) {
			const usedRecord = await this.transitionEntry(entry, 'used', options.sender)
			return { ok: true, record: usedRecord }
		}

		entry.attempts += 1
		if (entry.attempts >= entry.maxAttempts) {
			const lockedRecord = await this.transitionEntry(entry, 'locked', options.sender)
			return { ok: false, reason: 'locked', attemptsRemaining: 0, record: lockedRecord }
		}

		this.persistState()
		return {
			ok: false,
			reason: 'invalid_code',
			attemptsRemaining: Math.max(0, entry.maxAttempts - entry.attempts),
			record: toPublicRecord(entry)
		}
	}

	/** Manually marks an active OTP as expired right now and runs `onExpire`. */
	async expire(idOrJid: string, purpose?: string, senderOverride?: OtpSender | null): Promise<OtpRecord | undefined> {
		const entry = this.resolveEntry(idOrJid, purpose)
		if (!entry) {
			return undefined
		}

		return this.transitionEntry(entry, 'expired', senderOverride)
	}

	/** Manually cancels/revokes an active OTP right now and runs `onRevoke`. */
	async revoke(idOrJid: string, purpose?: string, senderOverride?: OtpSender | null): Promise<OtpRecord | undefined> {
		const entry = this.resolveEntry(idOrJid, purpose)
		if (!entry) {
			return undefined
		}

		return this.transitionEntry(entry, 'revoked', senderOverride)
	}

	private resolveEntry(idOrJid: string, purpose?: string): StoredOtpEntry | undefined {
		const byId = this.records.get(idOrJid)
		if (byId) {
			return byId
		}

		const scopedId = this.latestByScope.get(this.scopeKey(idOrJid, normalizePurpose(purpose)))
		return scopedId ? this.records.get(scopedId) : undefined
	}

	/** Returns the currently active OTP for `(jid, purpose)`, or `undefined` if none is active. */
	getActive(jid: string, purpose?: string): OtpRecord | undefined {
		const scopedId = this.latestByScope.get(this.scopeKey(jid, normalizePurpose(purpose)))
		if (!scopedId) {
			return undefined
		}

		const entry = this.records.get(scopedId)
		if (entry?.status !== 'active') {
			return undefined
		}

		if (this.now() >= entry.expiresAt) {
			void this.transitionEntry(entry, 'expired')
			return undefined
		}

		return toPublicRecord(entry)
	}

	getRecord(id: string): OtpRecord | undefined {
		const entry = this.records.get(id)
		return entry ? toPublicRecord(entry) : undefined
	}

	listRecords(filter?: { jid?: string; purpose?: string; status?: OtpStatus }): OtpRecord[] {
		const targetJid = filter?.jid ? normJid(filter.jid) : undefined
		const targetPurpose = filter?.purpose ? normalizePurpose(filter.purpose) : undefined
		const results: OtpRecord[] = []
		for (const entry of this.records.values()) {
			if (targetJid && entry.jid !== targetJid) {
				continue
			}

			if (targetPurpose && entry.purpose !== targetPurpose) {
				continue
			}

			if (filter?.status && entry.status !== filter.status) {
				continue
			}

			results.push(toPublicRecord(entry))
		}

		return results
	}

	/** Sweeps all active OTPs whose `expiresAt <= now` and executes `onExpire` for each. */
	async sweepExpired(senderOverride?: OtpSender | null): Promise<OtpRecord[]> {
		const nowTs = this.now()
		const expired: OtpRecord[] = []
		for (const entry of this.records.values()) {
			if (entry.status === 'active' && nowTs >= entry.expiresAt) {
				expired.push(await this.transitionEntry(entry, 'expired', senderOverride))
			}
		}

		return expired
	}
}

/**
 * Creates a standalone in-memory WhatsApp OTP lifecycle manager (`@wiersect/wacore/otp`).
 */
export const createOtpManager = (sender?: OtpSender, options?: OtpManagerOptions): WiersectOtpManager =>
	new WiersectOtpManager(sender, options)

/**
 * Creates a SQLite-backed WhatsApp OTP lifecycle manager (`@wiersect/wacore/otp`) storing only salted HMAC-SHA256
 * hashes so active OTP records and cooldown windows survive process restarts safely.
 */
export const createSqliteOtpManager = async (
	dbPathOrHandle: SqliteDatabaseTarget,
	sender?: OtpSender,
	options: OtpManagerOptions & { namespace?: string } = {}
): Promise<WiersectOtpManager> => {
	const { namespace = 'otp', ...managerOpts } = options
	const manager = new WiersectOtpManager(sender, managerOpts)
	await manager.bindSqlite(dbPathOrHandle, namespace)
	return manager
}
