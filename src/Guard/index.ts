import { isIP } from 'node:net'
import type { InboundFirewallGuard, OutboundFirewallGuard } from '../Inspector'
import type { RouterContext, RouterMiddleware } from '../Router'
import { extractMessageText } from '../Serializer'

export type PromptInjectionResult = {
	flagged: boolean
	score: number
	matches: string[]
}

export type PiiMaskResult = {
	masked: string
	detections: string[]
}

export type UrlAnalysisResult = {
	safe: boolean
	urls: string[]
	threats: string[]
}

export type ContentGuardReport = {
	safe: boolean
	reasons: string[]
	promptInjection: PromptInjectionResult
	urlAnalysis: UrlAnalysisResult
	piiDetections: string[]
	sanitizedText: string
}

export type ContentGuardOptions = {
	blockPromptInjection?: boolean
	blockSuspiciousUrls?: boolean
	blockRawIpUrls?: boolean
	blockApkUrls?: boolean
	blockPunycodeUrls?: boolean
	blockedDomains?: string[]
	blockedKeywords?: (string | RegExp)[]
	maskPii?: boolean
}

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp; weight: number }> = [
	{ label: 'ignore_instructions', regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/i, weight: 3 },
	{
		label: 'reveal_system_prompt',
		regex: /(reveal|print|show|dump)\s+(your\s+)?(system\s+prompt|hidden\s+instructions)/i,
		weight: 3
	},
	{ label: 'role_hijack', regex: /\b(you\s+are\s+now|act\s+as\s+DAN|developer\s+mode\s+enabled)\b/i, weight: 2 },
	{ label: 'system_marker', regex: /(^|\n)\s*(###\s*SYSTEM|<\|system\|>|\[SYSTEM\])/i, weight: 3 },
	{
		label: 'exfiltrate_secret',
		regex: /(reveal|leak|output|send)\s+(the\s+)?(api[\s_-]?key|secret|passphrase|env\b)/i,
		weight: 3
	}
]

/**
 * Detects LLM prompt-injection and jailbreak attempts before untrusted WhatsApp messages
 * reach AI agents (`@wiersect/wacore/ai`).
 */
export const detectPromptInjection = (text: string): PromptInjectionResult => {
	const matches: string[] = []
	let score = 0
	for (const pat of INJECTION_PATTERNS) {
		if (pat.regex.test(text)) {
			matches.push(pat.label)
			score += pat.weight
		}
	}

	return {
		flagged: score >= 3,
		score,
		matches
	}
}

const passesLuhn = (digits: string): boolean => {
	if (digits.length < 13 || digits.length > 19) {
		return false
	}

	let sum = 0
	let alt = false
	for (let i = digits.length - 1; i >= 0; i--) {
		let n = Number(digits[i])
		if (alt) {
			n *= 2
			if (n > 9) {
				n -= 9
			}
		}

		sum += n
		alt = !alt
	}

	return sum % 10 === 0
}

/**
 * Masks sensitive PII & credentials (Luhn-validated payment cards, API keys, JWTs, emails)
 * inside text strings before logging, analytics, or AI forwarding.
 */
export const maskPiiText = (text: string): PiiMaskResult => {
	const detections: string[] = []
	let masked = text

	// API tokens / secrets
	masked = masked.replace(/\b(ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g, () => {
		detections.push('api_token')
		return '[REDACTED_TOKEN]'
	})

	// JWTs
	masked = masked.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, () => {
		detections.push('jwt')
		return '[REDACTED_JWT]'
	})

	// Luhn-validated credit/debit card numbers (avoid matching WhatsApp JIDs or +phone numbers)
	masked = masked.replace(
		/(?<![+@\w])(?:\d{13,19}|(?:\d{4}[ -]){3}\d{1,4}|\d{4}[ -]\d{6}[ -]\d{5})(?![@\w])/g,
		match => {
			const digits = match.replace(/[^\d]/g, '')
			if (passesLuhn(digits)) {
				detections.push('payment_card')
				return `[REDACTED_CARD_${digits.slice(-4)}]`
			}

			return match
		}
	)

	// Emails (skip WhatsApp JID domains)
	masked = masked.replace(/\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (match, domain: string) => {
		const lowerDomain = domain.toLowerCase()
		if (lowerDomain === 's.whatsapp.net' || lowerDomain === 'g.us' || lowerDomain === 'c.us') {
			return match
		}

		detections.push('email')
		return '[REDACTED_EMAIL]'
	})

	return { masked, detections }
}

const URL_REGEX = /https?:\/\/[^\s<>"']+/gi

const countChar = (str: string, ch: string): number => {
	let count = 0
	for (let i = 0; i < str.length; i++) {
		if (str[i] === ch) {
			count++
		}
	}

	return count
}

const trimUrlPunctuation = (raw: string): string => {
	let url = raw
	while (url.length > 0) {
		const last = url[url.length - 1]
		if (last && /[.,!?;:]/.test(last)) {
			url = url.slice(0, -1)
			continue
		}

		if (last === ')' && countChar(url, ')') > countChar(url, '(')) {
			url = url.slice(0, -1)
			continue
		}

		if (last === ']' && countChar(url, ']') > countChar(url, '[')) {
			url = url.slice(0, -1)
			continue
		}

		if (last === '}' && countChar(url, '}') > countChar(url, '{')) {
			url = url.slice(0, -1)
			continue
		}

		break
	}

	return url
}

/**
 * Inspects URLs inside WhatsApp messages for raw IP links, punycode homograph attacks (`xn--`),
 * `.apk` malware drops, userinfo spoofing, and blocked domains.
 */
export const analyzeUrls = (
	text: string,
	opts: { blockedDomains?: string[]; blockRawIp?: boolean; blockApkLinks?: boolean; blockPunycode?: boolean } = {}
): UrlAnalysisResult => {
	const urls = (text.match(URL_REGEX) ?? []).map(trimUrlPunctuation).filter(Boolean)
	const threats: string[] = []
	const blocked = new Set(
		(opts.blockedDomains ?? []).map(d => d.trim().toLowerCase().replace(/\.+$/, '')).filter(Boolean)
	)

	for (const rawUrl of urls) {
		try {
			const parsed = new URL(rawUrl)
			const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
			const unwrappedHost = host.replace(/^\[|\]$/g, '')

			if (parsed.username || parsed.password) {
				threats.push(`userinfo_spoof:${host}`)
			}

			if (opts.blockRawIp !== false && isIP(unwrappedHost) !== 0) {
				threats.push(`raw_ip:${host}`)
			}

			if (opts.blockPunycode !== false && host.includes('xn--')) {
				threats.push(`punycode:${host}`)
			}

			let decodedPath = parsed.pathname
			try {
				decodedPath = decodeURIComponent(parsed.pathname)
			} catch {
				// Keep raw pathname when percent-encoding is malformed
			}

			if (opts.blockApkLinks !== false && decodedPath.toLowerCase().endsWith('.apk')) {
				threats.push(`apk_download:${host}`)
			}

			for (const domain of blocked) {
				if (host === domain || host.endsWith(`.${domain}`)) {
					threats.push(`blocked_domain:${host}`)
				}
			}
		} catch {
			threats.push(`malformed_url:${rawUrl.slice(0, 40)}`)
		}
	}

	return {
		safe: threats.length === 0,
		urls,
		threats
	}
}

/**
 * Unified content safety engine combining prompt-injection detection, phishing/APK URL
 * scanning, keyword moderation, and PII masking with 1-line Router & Inspector adapters.
 */
export class WiersectContentGuard {
	private readonly opts: Required<
		Pick<
			ContentGuardOptions,
			| 'blockPromptInjection'
			| 'blockSuspiciousUrls'
			| 'blockRawIpUrls'
			| 'blockApkUrls'
			| 'blockPunycodeUrls'
			| 'maskPii'
		>
	> &
		Pick<ContentGuardOptions, 'blockedDomains' | 'blockedKeywords'>

	constructor(options: ContentGuardOptions = {}) {
		this.opts = {
			blockPromptInjection: options.blockPromptInjection !== false,
			blockSuspiciousUrls: options.blockSuspiciousUrls !== false,
			blockRawIpUrls: options.blockRawIpUrls !== false,
			blockApkUrls: options.blockApkUrls !== false,
			blockPunycodeUrls: options.blockPunycodeUrls !== false,
			maskPii: options.maskPii !== false,
			blockedDomains: options.blockedDomains,
			blockedKeywords: options.blockedKeywords
		}
	}

	inspect(text: string): ContentGuardReport {
		const reasons: string[] = []
		const promptInjection = detectPromptInjection(text)
		const urlAnalysis = analyzeUrls(text, {
			blockedDomains: this.opts.blockedDomains,
			blockRawIp: this.opts.blockRawIpUrls,
			blockApkLinks: this.opts.blockApkUrls,
			blockPunycode: this.opts.blockPunycodeUrls
		})
		const pii = this.opts.maskPii ? maskPiiText(text) : { masked: text, detections: [] }

		if (this.opts.blockPromptInjection && promptInjection.flagged) {
			reasons.push(`prompt_injection:${promptInjection.matches.join(',')}`)
		}

		if (this.opts.blockSuspiciousUrls && !urlAnalysis.safe) {
			reasons.push(`unsafe_url:${urlAnalysis.threats.join(',')}`)
		}

		for (const kw of this.opts.blockedKeywords ?? []) {
			let matched: boolean
			if (typeof kw === 'string') {
				matched = text.toLowerCase().includes(kw.toLowerCase())
			} else {
				kw.lastIndex = 0
				matched = kw.test(text)
			}

			if (matched) {
				reasons.push(`blocked_keyword:${String(kw)}`)
			}
		}

		return {
			safe: reasons.length === 0,
			reasons,
			promptInjection,
			urlAnalysis,
			piiDetections: pii.detections,
			sanitizedText: pii.masked
		}
	}

	routerMiddleware(
		onBlock?: (ctx: RouterContext, report: ContentGuardReport) => void | Promise<void>
	): RouterMiddleware {
		return async (ctx, next) => {
			const report = this.inspect(ctx.text)
			ctx.state.contentGuard = report
			if (!report.safe) {
				await onBlock?.(ctx, report)
				return
			}

			if (this.opts.maskPii) {
				ctx.text = report.sanitizedText
			}

			await next()
		}
	}

	toInboundFirewall(): InboundFirewallGuard {
		return msg => {
			const text = extractMessageText(msg.message)
			if (!text) {
				return true
			}

			const report = this.inspect(text)
			return report.safe ? true : { allowed: false, reason: report.reasons.join('; ') }
		}
	}

	toOutboundFirewall(): OutboundFirewallGuard {
		return ({ content }) => {
			const record = content as Record<string, unknown>
			const parts: string[] = []
			for (const field of ['text', 'caption', 'title', 'footer']) {
				const val = record[field]
				if (typeof val === 'string' && val.length > 0) {
					parts.push(val)
				}
			}

			if (parts.length === 0) {
				return true
			}

			const report = this.inspect(parts.join('\n'))
			return report.safe ? true : { allowed: false, reason: report.reasons.join('; ') }
		}
	}
}

export const createContentGuard = (options?: ContentGuardOptions): WiersectContentGuard =>
	new WiersectContentGuard(options)
