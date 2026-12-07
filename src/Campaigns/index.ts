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

const norm = (jid: string): string => jidNormalizedUser(jid) || jid

/**
 * Resolves `{{var}}` personalization placeholders and `{Option A|Option B|Option C}`
 * spintax groups so outbound notifications stay natural and unique.
 */
export const renderSpintaxTemplate = (
	template: string,
	vars: Record<string, string | number | boolean> = {},
	rng: () => number = Math.random
): string => {
	const withVars = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, k: string) =>
		k in vars ? String(vars[k]) : ''
	)
	return withVars.replace(/\{([^{}|]+(?:\|[^{}|]+)+)\}/g, (_m, group: string) => {
		const options = group.split('|')
		const idx = Math.min(options.length - 1, Math.floor(rng() * options.length))
		return options[idx] ?? ''
	})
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
		rng: () => number = Math.random
	): Promise<CampaignStats> {
		const allMatches = this.querySegment(def.segment, true)
		const byVariant: Record<string, { sent: number; failed: number }> = {}
		for (const v of def.variants) {
			byVariant[v.id] = { sent: 0, failed: 0 }
		}

		let sent = 0
		let failed = 0
		let skippedOptOut = 0
		let variantCursor = 0

		for (const contact of allMatches) {
			if (contact.optedOut) {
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

			const wait = (def.delayMs ?? 0) + (def.jitterMs ? Math.floor(rng() * def.jitterMs) : 0)
			if (wait > 0) {
				await delay(wait)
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
			const word = ctx.text.trim().toLowerCase()
			if (this.optOutKeywords.has(word)) {
				this.optOut(ctx.sender)
				await ctx.reply(confirmReply)
				return
			}

			await next()
		}
	}
}

export const createCampaignManager = (options?: { optOutKeywords?: string[] }): WiersectCampaignManager =>
	new WiersectCampaignManager(options)
