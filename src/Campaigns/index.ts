import { Boom } from '@hapi/boom'
import type { RouterMiddleware } from '../Router'
import type { AnyMessageContent, WAMessage } from '../Types'
import { delay } from '../Utils/generics'
import { jidNormalizedUser } from '../WABinary'

export type CampaignContact = {
	jid: string
	name?: string
	tags: string[]
	attributes: Record<string, string | number | boolean>
	optedOut: boolean
}

export type SegmentFilter = {
	tags?: string[]
	attributes?: Record<string, string | number | boolean>
}

export type CampaignVariant = {
	id: string
	template: string
}

export type CampaignDefinition = {
	id: string
	name: string
	variants: CampaignVariant[]
	segment?: SegmentFilter
	delayMs?: number
	jitterMs?: number
}

export type CampaignStats = {
	campaignId: string
	totalTargets: number
	sent: number
	failed: number
	skippedOptOut: number
	byVariant: Record<string, { sent: number; failed: number }>
}

export type CampaignSenderFn = (jid: string, content: AnyMessageContent) => Promise<WAMessage | undefined>

export type RunCampaignOptions = {
	rng?: () => number
	signal?: AbortSignal
}

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key)

const norm = (jid: string): string => {
	const trimmed = jid.trim()
	if (/^\+?\d{6,15}$/.test(trimmed)) {
		return `${trimmed.replace(/^\+/, '')}@s.whatsapp.net`
	}

	return jidNormalizedUser(trimmed) || trimmed
}

const waitWithSignal = async (ms: number, signal?: AbortSignal): Promise<void> => {
	if (ms <= 0 || signal?.aborted) {
		return
	}

	if (!signal) {
		await delay(ms)
		return
	}

	await new Promise<void>(resolve => {
		const onAbort = () => {
			clearTimeout(timer)
			resolve()
		}

		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort)
			resolve()
		}, ms)

		signal.addEventListener('abort', onAbort, { once: true })
	})
}

const SPINTAX_INNERMOST_REGEX = /\{([^{}]*\|[^{}]*)\}/g
const MAX_SPINTAX_PASSES = 20

/**
 * Resolves `{Option A|{Option B|Option C}}` spintax groups and `{{var}}` personalization
 * placeholders so outbound notifications stay natural and unique.
 */
export const renderSpintaxTemplate = (
	template: string,
	vars: Record<string, string | number | boolean> = {},
	rng: () => number = Math.random
): string => {
	// Protect `{{var}}` placeholders before spintax resolution so braces inside `{{var}}`
	// do not block enclosing spintax AND untrusted var values are never parsed as spintax.
	let tokenPrefix = '__WACORE_VAR_'
	while (template.includes(tokenPrefix)) {
		tokenPrefix += '_'
	}

	const placeholders: string[] = []
	let out = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k: string) => {
		const idx = placeholders.length
		placeholders.push(k)
		return `${tokenPrefix}${idx}__`
	})

	for (let pass = 0; pass < MAX_SPINTAX_PASSES; pass++) {
		let replaced = false
		out = out.replace(SPINTAX_INNERMOST_REGEX, (_m, group: string) => {
			replaced = true
			const options = group.split('|')
			const idx = Math.max(0, Math.min(options.length - 1, Math.floor(rng() * options.length)))
			return options[idx] ?? ''
		})
		if (!replaced) {
			break
		}
	}

	if (placeholders.length > 0) {
		const restoreRegex = new RegExp(`${tokenPrefix}(\\d+)__`, 'g')
		out = out.replace(restoreRegex, (_m, idxStr: string) => {
			const k = placeholders[Number(idxStr)]
			return k !== undefined && hasOwn(vars, k) ? String(vars[k]) : ''
		})
	}

	return out
}

const DEFAULT_OPT_OUT_KEYWORDS = new Set(['stop', 'unsub', 'unsubscribe', 'berhenti', 'batal'])

/**
 * Audience segmentation, opt-out/STOP suppression compliance, spintax personalization,
 * and A/B variant broadcast campaign manager for `@wiersect/wacore`.
 */
export class WiersectCampaignManager {
	private readonly contacts = new Map<string, CampaignContact>()
	private readonly optOutKeywords: Set<string>

	constructor(options: { optOutKeywords?: string[] } = {}) {
		this.optOutKeywords = options.optOutKeywords
			? new Set(options.optOutKeywords.map(k => k.toLowerCase()))
			: DEFAULT_OPT_OUT_KEYWORDS
	}

	upsertContact(input: {
		jid: string
		name?: string
		tags?: string[]
		attributes?: Record<string, string | number | boolean>
		optedOut?: boolean
	}): CampaignContact {
		const key = norm(input.jid)
		const prev = this.contacts.get(key)
		const mergedTags = Array.from(new Set([...(prev?.tags ?? []), ...(input.tags ?? [])]))
		const record: CampaignContact = {
			jid: key,
			name: input.name ?? prev?.name,
			tags: mergedTags,
			attributes: { ...(prev?.attributes ?? {}), ...(input.attributes ?? {}) },
			optedOut: input.optedOut ?? prev?.optedOut ?? false
		}
		this.contacts.set(key, record)
		return record
	}

	optOut(jid: string): void {
		const contact = this.upsertContact({ jid })
		contact.optedOut = true
	}

	optIn(jid: string): void {
		const contact = this.upsertContact({ jid })
		contact.optedOut = false
	}

	isOptedOut(jid: string): boolean {
		return Boolean(this.contacts.get(norm(jid))?.optedOut)
	}

	querySegment(filter: SegmentFilter = {}, includeOptedOut = false): CampaignContact[] {
		const results: CampaignContact[] = []
		for (const contact of this.contacts.values()) {
			if (!includeOptedOut && contact.optedOut) {
				continue
			}

			if (filter.tags?.length && !filter.tags.every(t => contact.tags.includes(t))) {
				continue
			}

			if (filter.attributes) {
				const allAttrMatch = Object.entries(filter.attributes).every(([k, v]) => contact.attributes[k] === v)
				if (!allAttrMatch) {
					continue
				}
			}

			results.push(contact)
		}

		return results
	}

	async runCampaign(
		sender: CampaignSenderFn,
		def: CampaignDefinition,
		rngOrOpts?: (() => number) | RunCampaignOptions
	): Promise<CampaignStats> {
		if (!def.variants.length) {
			throw new Boom('Campaign must define at least one variant', { statusCode: 400 })
		}

		const rng = typeof rngOrOpts === 'function' ? rngOrOpts : (rngOrOpts?.rng ?? Math.random)
		const signal = typeof rngOrOpts === 'function' ? undefined : rngOrOpts?.signal
		const allMatches = this.querySegment(def.segment, true)
		const byVariant: Record<string, { sent: number; failed: number }> = {}
		for (const v of def.variants) {
			byVariant[v.id] = { sent: 0, failed: 0 }
		}

		let sent = 0
		let failed = 0
		let skippedOptOut = 0
		let variantCursor = 0

		for (let i = 0; i < allMatches.length; i++) {
			if (signal?.aborted) {
				break
			}

			const contact = allMatches[i]!
			if (contact.optedOut || this.isOptedOut(contact.jid)) {
				skippedOptOut++
				continue
			}

			const variant = def.variants[variantCursor % def.variants.length]!
			variantCursor++

			const text = renderSpintaxTemplate(
				variant.template,
				{ name: contact.name ?? 'Kak', jid: contact.jid, ...contact.attributes },
				rng
			)

			try {
				await sender(contact.jid, { text })
				sent++
				byVariant[variant.id]!.sent++
			} catch {
				failed++
				byVariant[variant.id]!.failed++
			}

			if (i < allMatches.length - 1 && !signal?.aborted) {
				const hasMoreActive = allMatches.slice(i + 1).some(c => !c.optedOut && !this.isOptedOut(c.jid))
				const wait =
					Math.max(0, def.delayMs ?? 0) + (def.jitterMs && def.jitterMs > 0 ? Math.floor(rng() * def.jitterMs) : 0)
				if (hasMoreActive && wait > 0) {
					await waitWithSignal(wait, signal)
				}
			}
		}

		return {
			campaignId: def.id,
			totalTargets: allMatches.length,
			sent,
			failed,
			skippedOptOut,
			byVariant
		}
	}

	/**
	 * Router middleware automatically honoring `STOP` / `UNSUB` / `BERHENTI` opt-out replies.
	 */
	optOutMiddleware(confirmReply = 'Anda telah berhenti berlangganan notifikasi broadcast.'): RouterMiddleware {
		return async (ctx, next) => {
			if (ctx.isGroup) {
				await next()
				return
			}

			const word = ctx.text
				.trim()
				.replace(/[.!?]+$/, '')
				.trim()
				.toLowerCase()
			if (this.optOutKeywords.has(word)) {
				this.optOut(ctx.sender)
				if (ctx.senderAlt) {
					this.optOut(ctx.senderAlt)
				}

				await ctx.reply(confirmReply)
				return
			}

			await next()
		}
	}
}

export const createCampaignManager = (options?: { optOutKeywords?: string[] }): WiersectCampaignManager =>
	new WiersectCampaignManager(options)
