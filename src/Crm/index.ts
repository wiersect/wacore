import { randomBytes } from 'node:crypto'
import type { RouterContext, RouterMiddleware } from '../Router'
import { jidNormalizedUser } from '../WABinary'

export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent'
export type TicketStatus = 'open' | 'assigned' | 'pending_customer' | 'resolved' | 'closed'

export type HelpdeskAgent = {
	jid: string
	name: string
	online: boolean
	maxActiveTickets: number
}

export type TicketTranscriptEntry = {
	timestamp: number
	from: 'customer' | 'agent' | 'system'
	senderJid: string
	text: string
}

export type SupportTicket = {
	id: string
	customerJid: string
	subject: string
	status: TicketStatus
	priority: TicketPriority
	assignedAgentJid?: string
	tags: string[]
	notes: { timestamp: number; author: string; text: string }[]
	transcript: TicketTranscriptEntry[]
	createdAt: number
	updatedAt: number
	firstResponseAt?: number
	resolvedAt?: number
	csatRating?: number
}

export type HelpdeskOptions = {
	agents?: (string | { jid: string; name?: string; maxActiveTickets?: number })[]
	/** SLA threshold in ms for first agent response (default: 15 minutes) */
	firstResponseSlaMs?: number
	/** SLA threshold in ms for full resolution (default: 4 hours) */
	resolutionSlaMs?: number
}

const norm = (jid: string): string => jidNormalizedUser(jid) || jid

/**
 * Customer support Helpdesk CRM with live-agent takeover handoff, least-loaded agent routing,
 * transcript logging, SLA breach detection, and 1–5 star CSAT analytics.
 */
export class WiersectHelpdesk {
	private readonly agents = new Map<string, HelpdeskAgent>()
	private readonly tickets = new Map<string, SupportTicket>()
	private readonly activeByCustomer = new Map<string, string>()
	private readonly firstResponseSlaMs: number
	private readonly resolutionSlaMs: number

	constructor(options: HelpdeskOptions = {}) {
		this.firstResponseSlaMs = Math.max(1_000, options.firstResponseSlaMs ?? 15 * 60_000)
		this.resolutionSlaMs = Math.max(1_000, options.resolutionSlaMs ?? 4 * 60 * 60_000)

		for (const item of options.agents ?? []) {
			if (typeof item === 'string') {
				this.registerAgent(item)
			} else {
				this.registerAgent(item.jid, { name: item.name, maxActiveTickets: item.maxActiveTickets })
			}
		}
	}

	registerAgent(jid: string, opts: { name?: string; online?: boolean; maxActiveTickets?: number } = {}): HelpdeskAgent {
		const key = norm(jid)
		const agent: HelpdeskAgent = {
			jid: key,
			name: opts.name ?? key.split('@')[0] ?? key,
			online: opts.online !== false,
			maxActiveTickets: Math.max(1, opts.maxActiveTickets ?? 10)
		}
		this.agents.set(key, agent)
		return agent
	}

	setAgentOnline(jid: string, online: boolean): boolean {
		const agent = this.agents.get(norm(jid))
		if (!agent) {
			return false
		}

		agent.online = online
		return true
	}

	listAgents(): HelpdeskAgent[] {
		return Array.from(this.agents.values())
	}

	private countAgentActiveTickets(agentJid: string): number {
		let count = 0
		for (const t of this.tickets.values()) {
			if (t.assignedAgentJid === agentJid && t.status !== 'resolved' && t.status !== 'closed') {
				count++
			}
		}

		return count
	}

	private pickLeastLoadedAgent(): HelpdeskAgent | undefined {
		const candidates = Array.from(this.agents.values())
			.filter(a => a.online)
			.map(agent => ({ agent, load: this.countAgentActiveTickets(agent.jid) }))
			.filter(item => item.load < item.agent.maxActiveTickets)
			.sort((a, b) => a.load - b.load)

		return candidates[0]?.agent
	}

	openTicket(
		customerJid: string,
		subject: string,
		opts: { priority?: TicketPriority; tags?: string[]; autoAssign?: boolean } = {}
	): SupportTicket {
		const customer = norm(customerJid)
		const existingId = this.activeByCustomer.get(customer)
		if (existingId) {
			const existing = this.tickets.get(existingId)
			if (existing && existing.status !== 'resolved' && existing.status !== 'closed') {
				return existing
			}
		}

		const now = Date.now()
		const agent = opts.autoAssign !== false ? this.pickLeastLoadedAgent() : undefined
		let id: string
		do {
			id = `TCK-${randomBytes(4).toString('hex').toUpperCase()}`
		} while (this.tickets.has(id))

		const ticket: SupportTicket = {
			id,
			customerJid: customer,
			subject: subject.trim() || 'General Support',
			status: agent ? 'assigned' : 'open',
			priority: opts.priority ?? 'normal',
			assignedAgentJid: agent?.jid,
			tags: opts.tags ? [...opts.tags] : [],
			notes: [],
			transcript: [{ timestamp: now, from: 'system', senderJid: customer, text: `Ticket opened: ${subject}` }],
			createdAt: now,
			updatedAt: now
		}
		this.tickets.set(id, ticket)
		this.activeByCustomer.set(customer, id)
		return ticket
	}

	assignTicket(ticketId: string, agentJid: string): SupportTicket | undefined {
		const ticket = this.tickets.get(ticketId)
		if (!ticket || ticket.status === 'resolved' || ticket.status === 'closed') {
			return undefined
		}

		ticket.assignedAgentJid = norm(agentJid)
		if (ticket.status === 'open') {
			ticket.status = 'assigned'
		}

		ticket.updatedAt = Date.now()
		return ticket
	}

	getTicket(ticketId: string): SupportTicket | undefined {
		return this.tickets.get(ticketId)
	}

	getActiveTicketByCustomer(customerJid: string): SupportTicket | undefined {
		const id = this.activeByCustomer.get(norm(customerJid))
		if (!id) {
			return undefined
		}

		const ticket = this.tickets.get(id)
		if (!ticket || ticket.status === 'resolved' || ticket.status === 'closed') {
			this.activeByCustomer.delete(norm(customerJid))
			return undefined
		}

		return ticket
	}

	isHandoffActive(customerJid: string): boolean {
		return Boolean(this.getActiveTicketByCustomer(customerJid))
	}

	appendMessage(ticketId: string, from: 'customer' | 'agent', senderJid: string, text: string): boolean {
		const ticket = this.tickets.get(ticketId)
		if (!ticket || ticket.status === 'resolved' || ticket.status === 'closed') {
			return false
		}

		const now = Date.now()
		ticket.transcript.push({ timestamp: now, from, senderJid: norm(senderJid), text })
		if (from === 'agent' && !ticket.firstResponseAt) {
			ticket.firstResponseAt = now
		}

		ticket.updatedAt = now
		return true
	}

	addNote(ticketId: string, author: string, text: string): boolean {
		const ticket = this.tickets.get(ticketId)
		if (!ticket) {
			return false
		}

		ticket.notes.push({ timestamp: Date.now(), author, text })
		ticket.updatedAt = Date.now()
		return true
	}

	resolveTicket(ticketId: string): SupportTicket | undefined {
		const ticket = this.tickets.get(ticketId)
		if (!ticket) {
			return undefined
		}

		const now = Date.now()
		ticket.status = 'resolved'
		ticket.resolvedAt = now
		ticket.updatedAt = now
		if (this.activeByCustomer.get(ticket.customerJid) === ticketId) {
			this.activeByCustomer.delete(ticket.customerJid)
		}

		return ticket
	}

	closeTicket(ticketId: string): SupportTicket | undefined {
		const ticket = this.tickets.get(ticketId)
		if (!ticket) {
			return undefined
		}

		const now = Date.now()
		ticket.status = 'closed'
		ticket.resolvedAt ??= now
		ticket.updatedAt = now
		if (this.activeByCustomer.get(ticket.customerJid) === ticketId) {
			this.activeByCustomer.delete(ticket.customerJid)
		}

		return ticket
	}

	recordCsat(ticketId: string, rating: number): boolean {
		if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
			return false
		}

		const ticket = this.tickets.get(ticketId)
		if (!ticket) {
			return false
		}

		ticket.csatRating = Math.round(rating)
		ticket.updatedAt = Date.now()
		return true
	}

	checkSlaBreaches(now = Date.now()): Array<{ ticket: SupportTicket; breach: 'first_response' | 'resolution' }> {
		const breaches: Array<{ ticket: SupportTicket; breach: 'first_response' | 'resolution' }> = []
		for (const ticket of this.tickets.values()) {
			if (ticket.status === 'resolved' || ticket.status === 'closed') {
				continue
			}

			if (!ticket.firstResponseAt && now - ticket.createdAt > this.firstResponseSlaMs) {
				breaches.push({ ticket, breach: 'first_response' })
			}

			if (now - ticket.createdAt > this.resolutionSlaMs) {
				breaches.push({ ticket, breach: 'resolution' })
			}
		}

		return breaches
	}

	private hasBreachedSla(ticket: SupportTicket, now: number): boolean {
		const isDone = ticket.status === 'resolved' || ticket.status === 'closed'
		const endTime = isDone ? (ticket.resolvedAt ?? ticket.updatedAt) : now
		const firstResponseElapsed =
			ticket.firstResponseAt !== undefined ? ticket.firstResponseAt - ticket.createdAt : endTime - ticket.createdAt
		if (firstResponseElapsed > this.firstResponseSlaMs) {
			return true
		}

		return endTime - ticket.createdAt > this.resolutionSlaMs
	}

	getAnalytics(now = Date.now()) {
		let openCount = 0
		let resolvedCount = 0
		let csatSum = 0
		let csatCount = 0
		let breachedCount = 0

		for (const t of this.tickets.values()) {
			if (t.status === 'resolved' || t.status === 'closed') {
				resolvedCount++
			} else {
				openCount++
			}

			if (t.csatRating !== undefined) {
				csatSum += t.csatRating
				csatCount++
			}

			if (this.hasBreachedSla(t, now)) {
				breachedCount++
			}
		}

		return {
			totalTickets: this.tickets.size,
			openCount,
			resolvedCount,
			avgCsat: csatCount > 0 ? Number((csatSum / csatCount).toFixed(2)) : null,
			breachedCount
		}
	}

	/**
	 * Router middleware that pauses automated bot handling while a customer has an active
	 * human-agent handoff ticket and optionally relays incoming customer messages to the assigned agent.
	 */
	handoffMiddleware(
		opts: {
			relayToAssignedAgent?: boolean
			passthroughCommands?: string[]
			onCustomerMessage?: (ticket: SupportTicket, ctx: RouterContext) => void | Promise<void>
		} = {}
	): RouterMiddleware {
		const relay = opts.relayToAssignedAgent !== false
		const passthroughSet = new Set(
			(opts.passthroughCommands ?? [])
				.map(cmd =>
					cmd
						.trim()
						.replace(/^[!./]+/, '')
						.toLowerCase()
				)
				.filter(Boolean)
		)

		return async (ctx, next) => {
			if (ctx.isGroup || ctx.isNewsletter || ctx.isStatus) {
				await next()
				return
			}

			const trimmed = ctx.text.trim()
			const cmd =
				ctx.command?.toLowerCase() ??
				(/^[!./]/.test(trimmed)
					? trimmed
							.replace(/^[!./]+/, '')
							.split(/\s+/)[0]
							?.toLowerCase()
					: undefined)
			if (cmd && passthroughSet.has(cmd)) {
				await next()
				return
			}

			const active =
				this.getActiveTicketByCustomer(ctx.sender) ??
				(ctx.senderAlt ? this.getActiveTicketByCustomer(ctx.senderAlt) : undefined)
			if (!active) {
				await next()
				return
			}

			const bodyText = ctx.text || (ctx.isMedia ? `[Media: ${ctx.type}]` : '')
			this.appendMessage(active.id, 'customer', ctx.sender, bodyText)
			if (relay && active.assignedAgentJid) {
				await ctx.client.sendMessage(active.assignedAgentJid, {
					text: `*[${active.id}]* ${ctx.pushName ?? ctx.sender}:\n${bodyText}`
				})
			}

			await opts.onCustomerMessage?.(active, ctx)
		}
	}
}

export const createHelpdesk = (options?: HelpdeskOptions): WiersectHelpdesk => new WiersectHelpdesk(options)
