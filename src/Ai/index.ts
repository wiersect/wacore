import { Boom } from '@hapi/boom'
import type { RouterContext, RouterHandler, RouterMiddleware } from '../Router'

export type AiRole = 'system' | 'user' | 'assistant' | 'tool'

export type AiToolCall = {
	id: string
	name: string
	arguments: Record<string, unknown>
}

export type AiImageInput = {
	mimeType: string
	dataBase64: string
}

export type AiMessage = {
	role: AiRole
	content: string
	image?: AiImageInput
	toolCalls?: AiToolCall[]
	toolCallId?: string
	name?: string
}

export type AiToolDefinition = {
	name: string
	description: string
	parameters: Record<string, unknown>
}

export type AiToolSpec = AiToolDefinition & {
	execute: (args: Record<string, unknown>, ctx?: RouterContext) => unknown
}

export type AiCompletionRequest = {
	messages: AiMessage[]
	tools?: AiToolDefinition[]
	temperature?: number
	maxTokens?: number
}

export type AiCompletionResult = {
	text: string
	toolCalls?: AiToolCall[]
	usage?: {
		inputTokens?: number
		outputTokens?: number
	}
}

export type AiCompletionProvider = (req: AiCompletionRequest) => Promise<AiCompletionResult>

export type OpenAiCompatibleOptions = {
	apiKey?: string
	/** Base API URL (works with OpenAI, Groq, DeepSeek, OpenRouter, vLLM, or local Ollama `http://127.0.0.1:11434/v1`) */
	baseUrl?: string
	model?: string
	headers?: Record<string, string>
	fetchImpl?: typeof fetch
}

const safeJsonParseObject = (raw: string | undefined): Record<string, unknown> => {
	if (!raw) {
		return {}
	}

	try {
		const parsed: unknown = JSON.parse(raw)
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
	} catch {
		return {}
	}
}

const formatOpenAiMessage = (msg: AiMessage): Record<string, unknown> => {
	if (msg.role === 'tool') {
		return {
			role: 'tool',
			tool_call_id: msg.toolCallId ?? 'call_0',
			content: msg.content
		}
	}

	if (msg.role === 'assistant' && msg.toolCalls?.length) {
		return {
			role: 'assistant',
			content: msg.content || null,
			tool_calls: msg.toolCalls.map(tc => ({
				id: tc.id,
				type: 'function',
				function: { name: tc.name, arguments: JSON.stringify(tc.arguments) }
			}))
		}
	}

	if (msg.image) {
		return {
			role: msg.role,
			content: [
				{ type: 'text', text: msg.content },
				{ type: 'image_url', image_url: { url: `data:${msg.image.mimeType};base64,${msg.image.dataBase64}` } }
			]
		}
	}

	return { role: msg.role, content: msg.content }
}

/**
 * Zero-dependency OpenAI-compatible chat completion provider using native `fetch`.
 * Works with OpenAI, Groq, DeepSeek, OpenRouter, Together, vLLM, and local Ollama.
 */
export const openaiCompatibleProvider = (options: OpenAiCompatibleOptions = {}): AiCompletionProvider => {
	const baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '')
	const model = options.model ?? 'gpt-4o-mini'
	const fetchFn = options.fetchImpl ?? globalThis.fetch

	return async req => {
		const payload: Record<string, unknown> = {
			model,
			messages: req.messages.map(formatOpenAiMessage),
			...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
			...(req.maxTokens !== undefined ? { max_tokens: req.maxTokens } : {})
		}

		if (req.tools?.length) {
			payload.tools = req.tools.map(t => ({
				type: 'function',
				function: {
					name: t.name,
					description: t.description,
					parameters: t.parameters
				}
			}))
		}

		const res = await fetchFn(`${baseUrl}/chat/completions`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}),
				...(options.headers ?? {})
			},
			body: JSON.stringify(payload)
		})

		if (!res.ok) {
			const errText = await res.text().catch(() => '')
			throw new Boom(`AI provider HTTP ${res.status}: ${errText.slice(0, 200)}`, { statusCode: res.status })
		}

		const json = (await res.json()) as {
			choices?: Array<{
				message?: {
					content?: string | null
					tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>
				}
			}>
			usage?: { prompt_tokens?: number; completion_tokens?: number }
		}

		const msg = json.choices?.[0]?.message
		const toolCalls: AiToolCall[] = (msg?.tool_calls ?? [])
			.filter(tc => typeof tc.function?.name === 'string')
			.map((tc, idx) => ({
				id: tc.id ?? `call_${idx}`,
				name: tc.function!.name!,
				arguments: safeJsonParseObject(tc.function?.arguments)
			}))

		return {
			text: typeof msg?.content === 'string' ? msg.content : '',
			...(toolCalls.length > 0 ? { toolCalls } : {}),
			usage: json.usage
				? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens }
				: undefined
		}
	}
}

export type GeminiProviderOptions = {
	apiKey: string
	model?: string
	baseUrl?: string
	fetchImpl?: typeof fetch
}

/**
 * Zero-dependency Google Gemini REST `generateContent` provider supporting text,
 * multimodal vision images, and function calling.
 */
export const geminiProvider = (options: GeminiProviderOptions): AiCompletionProvider => {
	const model = options.model ?? 'gemini-2.0-flash'
	const baseUrl = (options.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '')
	const fetchFn = options.fetchImpl ?? globalThis.fetch

	return async req => {
		const systemParts: { text: string }[] = []
		const contents: Record<string, unknown>[] = []

		for (const msg of req.messages) {
			if (msg.role === 'system') {
				systemParts.push({ text: msg.content })
				continue
			}

			if (msg.role === 'tool') {
				contents.push({
					role: 'user',
					parts: [{ functionResponse: { name: msg.name ?? 'tool', response: { result: msg.content } } }]
				})
				continue
			}

			const parts: Record<string, unknown>[] = []
			if (msg.content) {
				parts.push({ text: msg.content })
			}

			if (msg.image) {
				parts.push({ inlineData: { mimeType: msg.image.mimeType, data: msg.image.dataBase64 } })
			}

			if (msg.toolCalls?.length) {
				for (const tc of msg.toolCalls) {
					parts.push({ functionCall: { name: tc.name, args: tc.arguments } })
				}
			}

			contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts })
		}

		const body: Record<string, unknown> = {
			contents,
			...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
			...(req.tools?.length
				? {
						tools: [
							{
								functionDeclarations: req.tools.map(t => ({
									name: t.name,
									description: t.description,
									parameters: t.parameters
								}))
							}
						]
					}
				: {}),
			...(req.temperature !== undefined || req.maxTokens !== undefined
				? {
						generationConfig: {
							...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
							...(req.maxTokens !== undefined ? { maxOutputTokens: req.maxTokens } : {})
						}
					}
				: {})
		}

		const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(options.apiKey)}`
		const res = await fetchFn(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		})

		if (!res.ok) {
			const errText = await res.text().catch(() => '')
			throw new Boom(`Gemini HTTP ${res.status}: ${errText.slice(0, 200)}`, { statusCode: res.status })
		}

		const json = (await res.json()) as {
			candidates?: Array<{
				content?: {
					parts?: Array<{
						text?: string
						functionCall?: { name?: string; args?: Record<string, unknown> }
					}>
				}
			}>
			usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number }
		}

		const parts = json.candidates?.[0]?.content?.parts ?? []
		const texts: string[] = []
		const toolCalls: AiToolCall[] = []

		for (let i = 0; i < parts.length; i++) {
			const part = parts[i]!
			if (typeof part.text === 'string') {
				texts.push(part.text)
			}

			if (part.functionCall?.name) {
				toolCalls.push({
					id: `gemini_call_${i}`,
					name: part.functionCall.name,
					arguments: part.functionCall.args ?? {}
				})
			}
		}

		return {
			text: texts.join(''),
			...(toolCalls.length > 0 ? { toolCalls } : {}),
			usage: json.usageMetadata
				? {
						inputTokens: json.usageMetadata.promptTokenCount,
						outputTokens: json.usageMetadata.candidatesTokenCount
					}
				: undefined
		}
	}
}

export type AnthropicProviderOptions = {
	apiKey: string
	model?: string
	baseUrl?: string
	maxTokens?: number
	fetchImpl?: typeof fetch
}

/**
 * Zero-dependency Anthropic Messages REST provider supporting vision images and tool calling.
 */
export const anthropicProvider = (options: AnthropicProviderOptions): AiCompletionProvider => {
	const model = options.model ?? 'claude-3-5-haiku-latest'
	const baseUrl = (options.baseUrl ?? 'https://api.anthropic.com/v1').replace(/\/+$/, '')
	const defaultMaxTokens = options.maxTokens ?? 1024
	const fetchFn = options.fetchImpl ?? globalThis.fetch

	return async req => {
		const systemLines: string[] = []
		const messages: Record<string, unknown>[] = []

		for (const msg of req.messages) {
			if (msg.role === 'system') {
				systemLines.push(msg.content)
				continue
			}

			if (msg.role === 'tool') {
				messages.push({
					role: 'user',
					content: [{ type: 'tool_result', tool_use_id: msg.toolCallId ?? 'tool_0', content: msg.content }]
				})
				continue
			}

			if (msg.role === 'assistant' && msg.toolCalls?.length) {
				const blocks: Record<string, unknown>[] = []
				if (msg.content) {
					blocks.push({ type: 'text', text: msg.content })
				}

				for (const tc of msg.toolCalls) {
					blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments })
				}

				messages.push({ role: 'assistant', content: blocks })
				continue
			}

			if (msg.image) {
				messages.push({
					role: msg.role,
					content: [
						{
							type: 'image',
							source: { type: 'base64', media_type: msg.image.mimeType, data: msg.image.dataBase64 }
						},
						{ type: 'text', text: msg.content }
					]
				})
				continue
			}

			messages.push({ role: msg.role, content: msg.content })
		}

		const payload: Record<string, unknown> = {
			model,
			max_tokens: req.maxTokens ?? defaultMaxTokens,
			messages,
			...(systemLines.length > 0 ? { system: systemLines.join('\n') } : {}),
			...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
			...(req.tools?.length
				? {
						tools: req.tools.map(t => ({
							name: t.name,
							description: t.description,
							input_schema: t.parameters
						}))
					}
				: {})
		}

		const res = await fetchFn(`${baseUrl}/messages`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'x-api-key': options.apiKey,
				'anthropic-version': '2023-06-01'
			},
			body: JSON.stringify(payload)
		})

		if (!res.ok) {
			const errText = await res.text().catch(() => '')
			throw new Boom(`Anthropic HTTP ${res.status}: ${errText.slice(0, 200)}`, { statusCode: res.status })
		}

		const json = (await res.json()) as {
			content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>
			usage?: { input_tokens?: number; output_tokens?: number }
		}

		const texts: string[] = []
		const toolCalls: AiToolCall[] = []
		for (const block of json.content ?? []) {
			if (block.type === 'text' && typeof block.text === 'string') {
				texts.push(block.text)
			} else if (block.type === 'tool_use' && block.name) {
				toolCalls.push({
					id: block.id ?? `anth_${toolCalls.length}`,
					name: block.name,
					arguments: block.input ?? {}
				})
			}
		}

		return {
			text: texts.join(''),
			...(toolCalls.length > 0 ? { toolCalls } : {}),
			usage: json.usage ? { inputTokens: json.usage.input_tokens, outputTokens: json.usage.output_tokens } : undefined
		}
	}
}

export type ConversationMemoryOptions = {
	/** Maximum retained messages per chat/user session (default: `20`) */
	maxMessagesPerSession?: number
	/** Maximum tracked sessions before LRU eviction (default: `2_000`) */
	maxSessions?: number
	/** Session expiration TTL in ms (default: `1_800_000` = 30 min) */
	ttlMs?: number
}

type MemorySessionEntry = {
	messages: AiMessage[]
	expiresAt: number
}

/**
 * Bounded LRU + TTL sliding-window conversational memory store for WhatsApp AI agents.
 */
export class WiersectConversationMemory {
	private readonly sessions = new Map<string, MemorySessionEntry>()
	private readonly maxMessages: number
	private readonly maxSessions: number
	private readonly ttlMs: number

	constructor(options: ConversationMemoryOptions = {}) {
		this.maxMessages = Math.max(2, options.maxMessagesPerSession ?? 20)
		this.maxSessions = Math.max(10, options.maxSessions ?? 2_000)
		this.ttlMs = Math.max(1_000, options.ttlMs ?? 30 * 60_000)
	}

	get size(): number {
		return this.sessions.size
	}

	getHistory(sessionKey: string, now = Date.now()): AiMessage[] {
		const entry = this.sessions.get(sessionKey)
		if (!entry) {
			return []
		}

		if (entry.expiresAt <= now) {
			this.sessions.delete(sessionKey)
			return []
		}

		return [...entry.messages]
	}

	append(sessionKey: string, message: AiMessage, now = Date.now()): void {
		const existing = this.sessions.get(sessionKey)
		const messages = existing && existing.expiresAt > now ? existing.messages : []
		messages.push(message)
		while (messages.length > this.maxMessages) {
			messages.shift()
		}

		this.sessions.delete(sessionKey)
		this.sessions.set(sessionKey, { messages, expiresAt: now + this.ttlMs })

		while (this.sessions.size > this.maxSessions) {
			const oldest = this.sessions.keys().next().value
			if (oldest === undefined) {
				break
			}

			this.sessions.delete(oldest)
		}
	}

	clear(sessionKey: string): boolean {
		return this.sessions.delete(sessionKey)
	}

	clearAll(): void {
		this.sessions.clear()
	}
}

export const createConversationMemory = (options?: ConversationMemoryOptions): WiersectConversationMemory =>
	new WiersectConversationMemory(options)

export type WiersectAiAgentOptions = {
	provider: AiCompletionProvider
	systemPrompt?: string
	memory?: WiersectConversationMemory
	memoryScope?: 'user' | 'chat'
	tools?: AiToolSpec[]
	maxToolRounds?: number
	temperature?: number
	maxTokens?: number
	/** Text commands that reset conversation memory (default: `['!reset', '/reset', '!clear']`) */
	resetKeywords?: string[]
	resetReply?: string
}

export type AiMiddlewareOptions = {
	/** Automatically answer private chat messages without requiring a command prefix (default: `true`) */
	privateAutoReply?: boolean
	/** In groups, only respond when the bot is mentioned or quoted (default: `true`) */
	mentionOnlyInGroups?: boolean
	/** Optional trigger prefix (e.g. `'!ai '`) */
	triggerPrefix?: string
	/** Ignore messages starting with command prefixes so router commands still execute (default: `['!', '.', '/']`) */
	ignoreCommandPrefixes?: string[]
	/** Download attached image automatically for Vision-capable models (default: `false`) */
	enableVision?: boolean
}

/**
 * Turnkey conversational AI agent for `@wiersect/wacore` with sliding-window per-chat memory,
 * automatic multi-round tool/function calling, and 1-line `WiersectRouter` middleware integration.
 */
export class WiersectAiAgent {
	public readonly memory: WiersectConversationMemory
	private readonly provider: AiCompletionProvider
	private readonly systemPrompt?: string
	private readonly memoryScope: 'user' | 'chat'
	private readonly tools = new Map<string, AiToolSpec>()
	private readonly maxToolRounds: number
	private readonly temperature?: number
	private readonly maxTokens?: number
	private readonly resetKeywords: Set<string>
	private readonly resetReply: string

	constructor(options: WiersectAiAgentOptions) {
		this.provider = options.provider
		this.systemPrompt = options.systemPrompt
		this.memory = options.memory ?? createConversationMemory()
		this.memoryScope = options.memoryScope ?? 'user'
		this.maxToolRounds = Math.max(1, options.maxToolRounds ?? 4)
		this.temperature = options.temperature
		this.maxTokens = options.maxTokens
		this.resetKeywords = new Set((options.resetKeywords ?? ['!reset', '/reset', '!clear']).map(k => k.toLowerCase()))
		this.resetReply = options.resetReply ?? 'Conversation memory cleared.'

		for (const tool of options.tools ?? []) {
			this.tools.set(tool.name, tool)
		}
	}

	registerTool(tool: AiToolSpec): this {
		this.tools.set(tool.name, tool)
		return this
	}

	resolveSessionKey(ctx: Pick<RouterContext, 'chat' | 'sender'>): string {
		return this.memoryScope === 'chat' ? ctx.chat : `${ctx.chat}::${ctx.sender}`
	}

	private getToolDefinitions(): AiToolDefinition[] | undefined {
		if (this.tools.size === 0) {
			return undefined
		}

		return Array.from(this.tools.values()).map(({ name, description, parameters }) => ({
			name,
			description,
			parameters
		}))
	}

	async chat(
		sessionKey: string,
		userText: string,
		opts: { image?: AiImageInput; routerCtx?: RouterContext } = {}
	): Promise<string> {
		const trimmed = userText.trim()
		if (this.resetKeywords.has(trimmed.toLowerCase())) {
			this.memory.clear(sessionKey)
			return this.resetReply
		}

		const userMsg: AiMessage = {
			role: 'user',
			content: trimmed,
			...(opts.image ? { image: opts.image } : {})
		}
		this.memory.append(sessionKey, userMsg)

		const workingMessages: AiMessage[] = [
			...(this.systemPrompt ? [{ role: 'system' as const, content: this.systemPrompt }] : []),
			...this.memory.getHistory(sessionKey)
		]

		const toolDefs = this.getToolDefinitions()
		let finalText = ''

		for (let round = 0; round < this.maxToolRounds; round++) {
			const res = await this.provider({
				messages: workingMessages,
				tools: toolDefs,
				temperature: this.temperature,
				maxTokens: this.maxTokens
			})

			if (!res.toolCalls?.length) {
				finalText = res.text
				this.memory.append(sessionKey, { role: 'assistant', content: finalText })
				return finalText
			}

			workingMessages.push({ role: 'assistant', content: res.text, toolCalls: res.toolCalls })

			for (const call of res.toolCalls) {
				const spec = this.tools.get(call.name)
				let toolOutput: string
				if (!spec) {
					toolOutput = JSON.stringify({ error: `Unknown tool: ${call.name}` })
				} else {
					try {
						const raw = await spec.execute(call.arguments, opts.routerCtx)
						toolOutput = typeof raw === 'string' ? raw : JSON.stringify(raw)
					} catch (error) {
						toolOutput = JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
					}
				}

				workingMessages.push({
					role: 'tool',
					toolCallId: call.id,
					name: call.name,
					content: toolOutput
				})
			}
		}

		this.memory.append(sessionKey, { role: 'assistant', content: finalText })
		return finalText
	}

	commandHandler(opts: { enableVision?: boolean } = {}): RouterHandler {
		return async ctx => {
			const prompt = ctx.argText.trim()
			if (!prompt) {
				await ctx.reply('Kirim pesan setelah perintah AI.')
				return
			}

			let image: AiImageInput | undefined
			if (opts.enableVision && ctx.type === 'imageMessage') {
				const buf = await ctx.download().catch(() => undefined)
				if (buf) {
					image = { mimeType: ctx.mimetype ?? 'image/jpeg', dataBase64: buf.toString('base64') }
				}
			}

			const reply = await this.chat(this.resolveSessionKey(ctx), prompt, { image, routerCtx: ctx })
			if (reply) {
				await ctx.reply(reply)
			}
		}
	}

	middleware(opts: AiMiddlewareOptions = {}): RouterMiddleware {
		const privateAutoReply = opts.privateAutoReply !== false
		const mentionOnlyInGroups = opts.mentionOnlyInGroups !== false
		const ignorePrefixes = opts.ignoreCommandPrefixes ?? ['!', '.', '/']

		return async (ctx, next) => {
			const rawText = ctx.text.trim()
			if (!rawText) {
				await next()
				return
			}

			if (this.resetKeywords.has(rawText.toLowerCase())) {
				const reply = await this.chat(this.resolveSessionKey(ctx), rawText, { routerCtx: ctx })
				await ctx.reply(reply)
				return
			}

			let prompt: string | undefined
			if (opts.triggerPrefix) {
				if (rawText.toLowerCase().startsWith(opts.triggerPrefix.toLowerCase())) {
					prompt = rawText.slice(opts.triggerPrefix.length).trim()
				}
			} else {
				const isOtherCmd = ignorePrefixes.some(p => rawText.startsWith(p))
				if (!isOtherCmd) {
					if (!ctx.isGroup && privateAutoReply) {
						prompt = rawText
					} else if (ctx.isGroup && (!mentionOnlyInGroups || ctx.quoted?.fromMe)) {
						prompt = rawText
					}
				}
			}

			if (!prompt) {
				await next()
				return
			}

			let image: AiImageInput | undefined
			if (opts.enableVision && ctx.type === 'imageMessage') {
				const buf = await ctx.download().catch(() => undefined)
				if (buf) {
					image = { mimeType: ctx.mimetype ?? 'image/jpeg', dataBase64: buf.toString('base64') }
				}
			}

			const reply = await this.chat(this.resolveSessionKey(ctx), prompt, { image, routerCtx: ctx })
			if (reply) {
				await ctx.reply(reply)
			}
		}
	}
}

export const createWiersectAiAgent = (options: WiersectAiAgentOptions): WiersectAiAgent => new WiersectAiAgent(options)
