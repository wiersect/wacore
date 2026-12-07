import { Boom } from '@hapi/boom'
import { createInteractive } from '../Interactive'
import type { RouterContext, RouterMiddleware } from '../Router'

export type WorkflowTrigger =
	| { type: 'command'; value: string }
	| { type: 'keyword'; value: string }
	| { type: 'regex'; value: string }
	| { type: 'action'; value: string }

export type WorkflowStep =
	| { type: 'send_text'; text: string; next?: string }
	| {
			type: 'send_interactive'
			title?: string
			body: string
			footer?: string
			buttons: { id: string; text: string }[]
			next?: string
	  }
	| {
			type: 'ask_input'
			prompt?: string
			saveAs: string
			validationRegex?: string
			invalidMessage?: string
			next?: string
	  }
	| {
			type: 'condition'
			variable: string
			operator: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'regex'
			value: string | number
			trueNext?: string
			falseNext?: string
	  }
	| { type: 'set_var'; variable: string; value: string | number | boolean; next?: string }
	| {
			type: 'http_request'
			url: string
			method?: 'GET' | 'POST'
			bodyTemplate?: string
			headers?: Record<string, string>
			saveResponseAs?: string
			next?: string
			errorNext?: string
	  }
	| { type: 'custom_action'; actionName: string; params?: Record<string, unknown>; next?: string }

export type WorkflowDefinition = {
	id: string
	name: string
	trigger: WorkflowTrigger
	initialStepId: string
	steps: Record<string, WorkflowStep>
}

export type WorkflowSessionState = {
	workflowId: string
	waitingStepId: string
	vars: Record<string, unknown>
	expiresAt: number
}

export type WorkflowActionHandler = (
	ctx: RouterContext,
	vars: Record<string, unknown>,
	params: Record<string, unknown>
) => unknown

export type WorkflowEngineOptions = {
	fetchImpl?: typeof fetch
	/** Idle session TTL in ms (default: `300_000` = 5 min) */
	ttlMs?: number
	/** Maximum steps executed in a single turn to guard against infinite cycles (default: `25`) */
	maxStepsPerTurn?: number
	/** Timeout in ms for outbound `http_request` steps (default: `15_000`) */
	httpTimeoutMs?: number
	/** Keywords that cancel an active multi-turn workflow session (default: `['!cancel', '/cancel', '!batal']`) */
	cancelKeywords?: string[]
	/** Reply text sent when a user cancels an active workflow session */
	cancelReply?: string
}

const MAX_REGEX_INPUT_LENGTH = 2_000
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key)

const isRepetitionAt = (s: string, idx: number, unboundedOnly: boolean): boolean => {
	const ch = s[idx]
	if (ch === '+' || ch === '*') {
		return true
	}

	if (ch !== '{') {
		return false
	}

	const m = /^\{(\d+)(,(\d*))?\}/.exec(s.slice(idx))
	if (!m) {
		return false
	}

	if (m[2] !== undefined) {
		const max = m[3] ? Number(m[3]) : Number.POSITIVE_INFINITY
		return unboundedOnly ? max > 5 : max > 1
	}

	return unboundedOnly ? Number(m[1]) > 5 : Number(m[1]) > 1
}

const hasNestedQuantifier = (pattern: string): boolean => {
	const stripped = pattern.replace(/\\./g, 'x').replace(/\[(?:\\.|[^\]\\])*\]/g, 'x')
	const groupHasQuantifier: boolean[] = []

	for (let i = 0; i < stripped.length; i++) {
		const ch = stripped[i]
		if (ch === '(') {
			groupHasQuantifier.push(false)
			continue
		}

		if (ch === ')') {
			const innerHadQuant = groupHasQuantifier.pop() ?? false
			const outerHasQuant = isRepetitionAt(stripped, i + 1, true)
			if (innerHadQuant && outerHasQuant) {
				return true
			}

			if ((innerHadQuant || outerHasQuant) && groupHasQuantifier.length > 0) {
				groupHasQuantifier[groupHasQuantifier.length - 1] = true
			}

			continue
		}

		if (groupHasQuantifier.length > 0 && isRepetitionAt(stripped, i, false)) {
			groupHasQuantifier[groupHasQuantifier.length - 1] = true
		}
	}

	return false
}

const validateWorkflowRegex = (pattern: string, label: string): void => {
	if (hasNestedQuantifier(pattern)) {
		throw new Boom(`Unsafe regex pattern (nested quantifiers) in ${label}`, { statusCode: 400 })
	}

	try {
		// Validate regex syntax eagerly on registration
		void new RegExp(pattern, 'i')
	} catch (err) {
		throw new Boom(`Invalid regex in ${label}: ${err instanceof Error ? err.message : String(err)}`, {
			statusCode: 400
		})
	}
}

const safeRegexTest = (pattern: string, input: string, flags?: string): boolean => {
	try {
		const bounded = input.length > MAX_REGEX_INPUT_LENGTH ? input.slice(0, MAX_REGEX_INPUT_LENGTH) : input
		return new RegExp(pattern, flags).test(bounded)
	} catch {
		return false
	}
}

const resolveVarPath = (
	path: string,
	vars: Record<string, unknown>,
	ctx?: Pick<RouterContext, 'pushName' | 'sender' | 'chat'>
): unknown => {
	if (ctx) {
		if (path === 'pushName') {
			return ctx.pushName ?? ''
		}

		if (path === 'sender') {
			return ctx.sender
		}

		if (path === 'chat') {
			return ctx.chat
		}
	}

	const parts = path.split('.')
	let cur: unknown = vars
	for (const seg of parts) {
		if (FORBIDDEN_KEYS.has(seg)) {
			return undefined
		}

		if (cur !== null && cur !== undefined && typeof cur === 'object' && hasOwn(cur, seg)) {
			cur = (cur as Record<string, unknown>)[seg]
		} else {
			return undefined
		}
	}

	return cur
}

const interpolateTemplate = (
	tpl: string,
	vars: Record<string, unknown>,
	ctx: RouterContext,
	transform?: (value: string) => string
): string => {
	return tpl.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, path: string) => {
		const cur = resolveVarPath(path, vars, ctx)
		const str = cur === undefined || cur === null ? '' : String(cur)
		return transform ? transform(str) : str
	})
}

const toFiniteNumber = (value: unknown): number | undefined => {
	if (typeof value === 'number') {
		return Number.isFinite(value) ? value : undefined
	}

	if (typeof value === 'string') {
		const trimmed = value.trim()
		if (!trimmed) {
			return undefined
		}

		const parsed = Number(trimmed)
		return Number.isFinite(parsed) ? parsed : undefined
	}

	return undefined
}

const evaluateCondition = (
	actual: unknown,
	op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'regex',
	expected: string | number
): boolean => {
	const actualStr = actual === undefined || actual === null ? '' : String(actual)
	if (op === 'eq') {
		return actualStr.toLowerCase() === String(expected).toLowerCase()
	}

	if (op === 'neq') {
		return actualStr.toLowerCase() !== String(expected).toLowerCase()
	}

	if (op === 'contains') {
		return actualStr.toLowerCase().includes(String(expected).toLowerCase())
	}

	if (op === 'gt' || op === 'lt') {
		const lhs = toFiniteNumber(actual)
		const rhs = toFiniteNumber(expected)
		if (lhs === undefined || rhs === undefined) {
			return false
		}

		return op === 'gt' ? lhs > rhs : lhs < rhs
	}

	return safeRegexTest(String(expected), actualStr, 'i')
}

const matchesTrigger = (trigger: WorkflowTrigger, ctx: RouterContext): boolean => {
	const text = ctx.text.trim()
	if (trigger.type === 'command') {
		const lower = trigger.value.toLowerCase().replace(/^[!./]+/, '')
		if (ctx.command) {
			return ctx.command.toLowerCase() === lower
		}

		const stripped = text
			.replace(/^[!./]+/, '')
			.split(/\s+/)[0]
			?.toLowerCase()
		return /^[!./]/.test(text) && stripped === lower
	}

	if (trigger.type === 'keyword') {
		return text.toLowerCase().includes(trigger.value.toLowerCase())
	}

	if (trigger.type === 'regex') {
		return safeRegexTest(trigger.value, text, 'i')
	}

	return Boolean(ctx.buttonId && ctx.buttonId === trigger.value)
}

const escapeJsonStringContent = (value: string): string => JSON.stringify(value).slice(1, -1)

const getHeaderCaseInsensitive = (headers: Record<string, string> | undefined, name: string): string | undefined => {
	if (!headers) {
		return undefined
	}

	const lower = name.toLowerCase()
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === lower) {
			return v
		}
	}

	return undefined
}

/**
 * Declarative JSON-serializable DAG workflow & chatbot funnel engine for `@wiersect/wacore`.
 * Enables no-code visual bot builders, multi-turn `ask_input` validation, branching conditions,
 * outbound REST `http_request` steps, and interactive cards.
 */
export class WiersectWorkflowEngine {
	private readonly workflows = new Map<string, WorkflowDefinition>()
	private readonly actions = new Map<string, WorkflowActionHandler>()
	private readonly sessions = new Map<string, WorkflowSessionState>()
	private readonly fetchFn: typeof fetch
	private readonly ttlMs: number
	private readonly maxStepsPerTurn: number
	private readonly httpTimeoutMs: number
	private readonly cancelKeywords: Set<string>
	private readonly cancelReply: string

	constructor(options: WorkflowEngineOptions = {}) {
		this.fetchFn = options.fetchImpl ?? globalThis.fetch
		this.ttlMs = Math.max(5_000, options.ttlMs ?? 300_000)
		this.maxStepsPerTurn = Math.max(2, options.maxStepsPerTurn ?? 25)
		this.httpTimeoutMs =
			options.httpTimeoutMs !== undefined && Number.isFinite(options.httpTimeoutMs)
				? Math.max(0, options.httpTimeoutMs)
				: 15_000
		this.cancelKeywords = new Set(
			(options.cancelKeywords ?? ['!cancel', '/cancel', '!batal']).map(k => k.trim().toLowerCase()).filter(Boolean)
		)
		this.cancelReply = options.cancelReply ?? 'Alur dibatalkan.'
	}

	registerWorkflow(def: WorkflowDefinition): this {
		if (def.trigger.type === 'regex') {
			validateWorkflowRegex(def.trigger.value, `workflow "${def.id}" trigger`)
		}

		for (const [stepId, step] of Object.entries(def.steps)) {
			if (step.type === 'ask_input' && step.validationRegex) {
				validateWorkflowRegex(step.validationRegex, `workflow "${def.id}" step "${stepId}"`)
			}

			if (step.type === 'condition' && step.operator === 'regex') {
				validateWorkflowRegex(String(step.value), `workflow "${def.id}" step "${stepId}"`)
			}
		}

		this.workflows.set(def.id, def)
		return this
	}

	removeWorkflow(id: string): boolean {
		return this.workflows.delete(id)
	}

	registerAction(name: string, handler: WorkflowActionHandler): this {
		this.actions.set(name, handler)
		return this
	}

	cancelSession(chatOrCtx: string | Pick<RouterContext, 'chat' | 'sender'>, sender?: string): boolean {
		if (typeof chatOrCtx !== 'string') {
			return this.sessions.delete(this.sessionKey(chatOrCtx))
		}

		if (sender !== undefined) {
			return this.sessions.delete(`${chatOrCtx}::${sender}`)
		}

		if (this.sessions.delete(chatOrCtx)) {
			return true
		}

		return this.sessions.delete(`${chatOrCtx}::${chatOrCtx}`)
	}

	private pruneExpiredSessions(now = Date.now()): void {
		for (const [key, session] of this.sessions.entries()) {
			if (session.expiresAt <= now) {
				this.sessions.delete(key)
			}
		}
	}

	exportWorkflows(): WorkflowDefinition[] {
		return Array.from(this.workflows.values())
	}

	importWorkflows(jsonOrList: string | WorkflowDefinition[]): number {
		const list = typeof jsonOrList === 'string' ? (JSON.parse(jsonOrList) as WorkflowDefinition[]) : jsonOrList
		for (const wf of list) {
			this.registerWorkflow(wf)
		}

		return list.length
	}

	private sessionKey(ctx: Pick<RouterContext, 'chat' | 'sender'>): string {
		return `${ctx.chat}::${ctx.sender}`
	}

	private async executeStep(
		step: WorkflowStep,
		ctx: RouterContext,
		vars: Record<string, unknown>
	): Promise<{ nextStepId?: string; pauseAtStep?: boolean }> {
		if (step.type === 'send_text') {
			await ctx.reply(interpolateTemplate(step.text, vars, ctx))
			return { nextStepId: step.next }
		}

		if (step.type === 'send_interactive') {
			const builder = createInteractive().body(interpolateTemplate(step.body, vars, ctx))
			if (step.title) {
				builder.title(interpolateTemplate(step.title, vars, ctx))
			}

			if (step.footer) {
				builder.footer(interpolateTemplate(step.footer, vars, ctx))
			}

			for (const btn of step.buttons) {
				builder.quickReply(btn.text, btn.id)
			}

			await ctx.reply(builder.build())
			return { nextStepId: step.next }
		}

		if (step.type === 'ask_input') {
			if (step.prompt) {
				await ctx.reply(interpolateTemplate(step.prompt, vars, ctx))
			}

			return { pauseAtStep: true }
		}

		if (step.type === 'set_var') {
			vars[step.variable] = typeof step.value === 'string' ? interpolateTemplate(step.value, vars, ctx) : step.value
			return { nextStepId: step.next }
		}

		if (step.type === 'condition') {
			const actual = resolveVarPath(step.variable, vars, ctx)
			const passed = evaluateCondition(actual, step.operator, step.value)
			return { nextStepId: passed ? step.trueNext : step.falseNext }
		}

		if (step.type === 'http_request') {
			const controller = new AbortController()
			const timer = this.httpTimeoutMs > 0 ? setTimeout(() => controller.abort(), this.httpTimeoutMs) : undefined
			try {
				const url = interpolateTemplate(step.url, vars, ctx, encodeURIComponent)
				const method = step.method ?? 'GET'
				const explicitContentType = getHeaderCaseInsensitive(step.headers, 'content-type')
				const isJsonBody = !explicitContentType || explicitContentType.toLowerCase().includes('json')
				const body = step.bodyTemplate
					? interpolateTemplate(step.bodyTemplate, vars, ctx, isJsonBody ? escapeJsonStringContent : undefined)
					: undefined
				const res = await this.fetchFn(url, {
					method,
					headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(step.headers ?? {}) },
					...(body ? { body } : {}),
					...(timer !== undefined ? { signal: controller.signal } : {})
				})
				const text = await res.text()
				let parsed: unknown = text
				try {
					parsed = JSON.parse(text)
				} catch {
					// keep raw text
				}

				if (step.saveResponseAs) {
					vars[step.saveResponseAs] = parsed
				}

				return { nextStepId: res.ok ? step.next : (step.errorNext ?? step.next) }
			} catch {
				return { nextStepId: step.errorNext }
			} finally {
				if (timer !== undefined) {
					clearTimeout(timer)
				}
			}
		}

		const fn = this.actions.get(step.actionName)
		if (fn) {
			await fn(ctx, vars, step.params ?? {})
		}

		return { nextStepId: step.next }
	}

	private async runFromStep(
		wf: WorkflowDefinition,
		startStepId: string,
		ctx: RouterContext,
		vars: Record<string, unknown>
	): Promise<void> {
		const key = this.sessionKey(ctx)
		let currentId: string | undefined = startStepId

		for (let i = 0; i < this.maxStepsPerTurn && currentId; i++) {
			const step = wf.steps[currentId]
			if (!step) {
				break
			}

			const outcome = await this.executeStep(step, ctx, vars)
			if (outcome.pauseAtStep) {
				const now = Date.now()
				this.pruneExpiredSessions(now)
				this.sessions.set(key, {
					workflowId: wf.id,
					waitingStepId: currentId,
					vars,
					expiresAt: now + this.ttlMs
				})
				return
			}

			currentId = outcome.nextStepId
		}

		this.sessions.delete(key)
	}

	middleware(): RouterMiddleware {
		return async (ctx, next) => {
			const key = this.sessionKey(ctx)
			const now = Date.now()
			this.pruneExpiredSessions(now)
			const active = this.sessions.get(key)

			if (active && active.expiresAt > now) {
				const wf = this.workflows.get(active.workflowId)
				const step = wf?.steps[active.waitingStepId]
				if (wf && step?.type === 'ask_input') {
					const answer = (ctx.buttonId ?? ctx.text).trim()
					if (this.cancelKeywords.has(answer.toLowerCase())) {
						this.sessions.delete(key)
						await ctx.reply(this.cancelReply)
						return
					}

					if (step.validationRegex && !safeRegexTest(step.validationRegex, answer)) {
						await ctx.reply(step.invalidMessage ?? 'Input tidak valid, silakan coba lagi.')
						return
					}

					active.vars[step.saveAs] = answer
					this.sessions.delete(key)
					if (step.next) {
						await this.runFromStep(wf, step.next, ctx, active.vars)
					}

					return
				}
			} else if (active) {
				this.sessions.delete(key)
			}

			for (const wf of this.workflows.values()) {
				if (matchesTrigger(wf.trigger, ctx)) {
					await this.runFromStep(wf, wf.initialStepId, ctx, {})
					return
				}
			}

			await next()
		}
	}
}

export const createWorkflowEngine = (options?: WorkflowEngineOptions): WiersectWorkflowEngine =>
	new WiersectWorkflowEngine(options)
