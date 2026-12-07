import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../Branding'
import { buildVCard } from '../Contacts'
import type { WiersectInspector } from '../Inspector'
import { createInteractive } from '../Interactive'
import type { WiersectTelemetry } from '../Telemetry'
import type {
	AnyMessageContent,
	MiscMessageGenerationOptions,
	ParticipantAction,
	SocketStatus,
	WAMessage,
	WAMessageKey
} from '../Types'

export const MCP_PROTOCOL_VERSION = '2024-11-05'

export type JsonRpcId = string | number | null

export type JsonRpcRequest = {
	jsonrpc?: string
	id?: JsonRpcId
	method: string
	params?: Record<string, unknown>
}

export type JsonRpcResponse = {
	jsonrpc: '2.0'
	id: JsonRpcId
	result?: unknown
	error?: { code: number; message: string; data?: unknown }
}

export type McpToolDefinition = {
	name: string
	description: string
	inputSchema: Record<string, unknown>
}

export type McpToolHandler = (args: Record<string, unknown>) => unknown

export type McpResourceDefinition = {
	uri: string
	name: string
	description?: string
	mimeType?: string
}

export type McpResourceReader = () => Promise<string> | string

export type McpPromptDefinition = {
	name: string
	description?: string
	arguments?: { name: string; description?: string; required?: boolean }[]
}

export type McpPromptBuilder = (args: Record<string, unknown>) => {
	description?: string
	messages: { role: 'user' | 'assistant'; content: { type: 'text'; text: string } }[]
}

export type McpHostClient = {
	readonly status?: SocketStatus
	readonly user?: { id?: string; name?: string; lid?: string }
	readonly telemetry?: WiersectTelemetry
	readonly inspector?: WiersectInspector
	readonly sendQueue?: { size: number; pending: number }
	readonly store?: {
		searchMessages?: (query: string, opts?: { chatJid?: string; limit?: number }) => WAMessage[] | Promise<WAMessage[]>
		getChatHistory?: (jid: string, limit?: number) => WAMessage[] | Promise<WAMessage[]>
	}
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	sendPoll?: (
		jid: string,
		name: string,
		values: string[],
		opts?: { selectableCount?: number }
	) => Promise<WAMessage | undefined>
	react?: (msgOrKey: WAMessage | WAMessageKey, emoji: string) => Promise<WAMessage | undefined>
	groupParticipantsUpdate?: (jid: string, participants: string[], action: ParticipantAction) => Promise<unknown>
}

export type WiersectMcpServerOptions = {
	serverName?: string
	serverVersion?: string
	/** Optional API key protecting HTTP MCP endpoints (`Bearer <key>` or `X-API-Key`) */
	apiKey?: string
	/** Maximum JSON-RPC HTTP body bytes (default: 2 MiB) */
	maxBodyBytes?: number
}

export type McpHttpStartOptions = {
	port?: number
	host?: string
	apiKey?: string
	path?: string
}

class McpHttpError extends Error {
	constructor(
		readonly statusCode: number,
		message: string
	) {
		super(message)
		this.name = 'McpHttpError'
	}
}

const ALLOWED_PARTICIPANT_ACTIONS = new Set<ParticipantAction>(['add', 'remove', 'promote', 'demote'])

const constantTimeEqual = (a: string, b: string): boolean => {
	const hashA = createHash('sha256').update(a, 'utf8').digest()
	const hashB = createHash('sha256').update(b, 'utf8').digest()
	return timingSafeEqual(hashA, hashB)
}

const hasJsonContentType = (req: IncomingMessage): boolean => {
	const contentType = req.headers['content-type']
	return typeof contentType === 'string' && contentType.toLowerCase().includes('application/json')
}

const readHttpJson = (req: IncomingMessage, maxBytes: number): Promise<unknown> => {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = []
		let total = 0
		let settled = false

		const fail = (err: Error) => {
			if (settled) {
				return
			}

			settled = true
			chunks.length = 0
			reject(err)
		}

		req.on('data', (chunk: Buffer) => {
			if (settled) {
				return
			}

			total += chunk.length
			if (total > maxBytes) {
				req.pause()
				fail(new McpHttpError(413, 'JSON-RPC payload too large'))
				return
			}

			chunks.push(chunk)
		})
		req.on('end', () => {
			if (settled) {
				return
			}

			try {
				const raw = Buffer.concat(chunks).toString('utf8')
				settled = true
				resolve(raw ? JSON.parse(raw) : null)
			} catch {
				fail(new McpHttpError(400, 'Invalid JSON'))
			}
		})
		req.on('error', err => fail(err instanceof Error ? err : new Error(String(err))))
	})
}

const writeHttpJson = (
	res: ServerResponse,
	statusCode: number,
	body: unknown,
	extraHeaders?: Record<string, string>
): void => {
	if (res.headersSent || res.writableEnded) {
		return
	}

	const json = JSON.stringify(body)
	res.writeHead(statusCode, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(json),
		...extraHeaders
	})
	res.end(json)
}

const asString = (val: unknown): string => (typeof val === 'string' ? val : '')

/**
 * Embedded zero-dependency Model Context Protocol (MCP) JSON-RPC 2.0 server for `@wiersect/wacore`.
 * Exposes WhatsApp tools, live telemetry/diagnostic resources, and prompts over programmatic dispatch,
 * newline-delimited `stdio`, or `node:http` Streamable HTTP / SSE.
 */
export class WiersectMcpServer {
	private readonly serverName: string
	private readonly serverVersion: string
	private readonly defaultApiKey?: string
	private readonly maxBodyBytes: number
	private readonly tools = new Map<string, { definition: McpToolDefinition; handler: McpToolHandler }>()
	private readonly resources = new Map<string, { definition: McpResourceDefinition; reader: McpResourceReader }>()
	private readonly prompts = new Map<string, { definition: McpPromptDefinition; builder: McpPromptBuilder }>()
	private readonly sseSessions = new Map<string, ServerResponse>()
	private httpServer?: Server

	constructor(
		private readonly client: McpHostClient,
		options: WiersectMcpServerOptions = {}
	) {
		this.serverName = options.serverName ?? '@wiersect/wacore-mcp'
		this.serverVersion = options.serverVersion ?? WIERSECT_VERSION
		this.defaultApiKey = options.apiKey
		this.maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? 2 * 1024 * 1024)
		this.registerDefaultPrimitives()
	}

	registerTool(definition: McpToolDefinition, handler: McpToolHandler): this {
		this.tools.set(definition.name, { definition, handler })
		return this
	}

	registerResource(definition: McpResourceDefinition, reader: McpResourceReader): this {
		this.resources.set(definition.uri, { definition, reader })
		return this
	}

	registerPrompt(definition: McpPromptDefinition, builder: McpPromptBuilder): this {
		this.prompts.set(definition.name, { definition, builder })
		return this
	}

	private registerDefaultPrimitives(): void {
		this.registerTool(
			{
				name: 'wacore_get_status',
				description:
					'Returns live @wiersect/wacore connection state, user identity, queue size, and telemetry snapshot.',
				inputSchema: { type: 'object', properties: {}, additionalProperties: false }
			},
			() => ({
				engine: WIERSECT_NAME,
				version: WIERSECT_VERSION,
				status: this.client.status ?? 'unknown',
				user: this.client.user ?? null,
				queue: {
					size: this.client.sendQueue?.size ?? 0,
					pending: this.client.sendQueue?.pending ?? 0
				},
				telemetry: this.client.telemetry?.getSnapshot({
					queueSize: this.client.sendQueue?.size ?? 0,
					queuePending: this.client.sendQueue?.pending ?? 0
				})
			})
		)

		this.registerTool(
			{
				name: 'wacore_send_text',
				description: 'Sends a WhatsApp text message to the specified JID.',
				inputSchema: {
					type: 'object',
					properties: {
						jid: { type: 'string', description: 'Recipient WhatsApp JID' },
						text: { type: 'string', description: 'Message text content' }
					},
					required: ['jid', 'text']
				}
			},
			async args => {
				const jid = asString(args.jid)
				const text = asString(args.text)
				if (!jid || !text) {
					throw new Error('Fields "jid" and "text" are required')
				}

				const sent = await this.client.sendMessage(jid, { text })
				return { ok: true, id: sent?.key?.id ?? null, jid }
			}
		)

		this.registerTool(
			{
				name: 'wacore_send_interactive',
				description: 'Sends an interactive NativeFlow button card to a WhatsApp chat.',
				inputSchema: {
					type: 'object',
					properties: {
						jid: { type: 'string' },
						title: { type: 'string' },
						body: { type: 'string' },
						footer: { type: 'string' },
						buttons: {
							type: 'array',
							items: {
								type: 'object',
								properties: { id: { type: 'string' }, text: { type: 'string' } },
								required: ['id', 'text']
							}
						}
					},
					required: ['jid', 'body', 'buttons']
				}
			},
			async args => {
				const jid = asString(args.jid)
				const body = asString(args.body)
				const buttons = Array.isArray(args.buttons) ? args.buttons : []
				if (!jid || !body || buttons.length === 0) {
					throw new Error('Fields "jid", "body", and non-empty "buttons" are required')
				}

				const builder = createInteractive().body(body)
				if (typeof args.title === 'string') {
					builder.title(args.title)
				}

				if (typeof args.footer === 'string') {
					builder.footer(args.footer)
				}

				let validButtonCount = 0
				for (const item of buttons) {
					if (!item || typeof item !== 'object') {
						continue
					}

					const btn = item as { id?: unknown; text?: unknown }
					if (typeof btn.id === 'string' && btn.id.trim() && typeof btn.text === 'string' && btn.text.trim()) {
						builder.quickReply(btn.text, btn.id)
						validButtonCount++
					}
				}

				if (validButtonCount === 0) {
					throw new Error('At least one valid button with string "id" and "text" is required')
				}

				const sent = await this.client.sendMessage(jid, builder.build())
				return { ok: true, id: sent?.key?.id ?? null, jid }
			}
		)

		this.registerTool(
			{
				name: 'wacore_send_poll',
				description: 'Sends a native WhatsApp poll message.',
				inputSchema: {
					type: 'object',
					properties: {
						jid: { type: 'string' },
						question: { type: 'string' },
						options: { type: 'array', items: { type: 'string' } },
						selectableCount: { type: 'number' }
					},
					required: ['jid', 'question', 'options']
				}
			},
			async args => {
				const jid = asString(args.jid)
				const question = asString(args.question)
				const options = Array.isArray(args.options)
					? args.options.filter((v): v is string => typeof v === 'string')
					: []
				const selectableCount = typeof args.selectableCount === 'number' ? args.selectableCount : 1
				if (!jid || !question || options.length < 2) {
					throw new Error('Fields "jid", "question", and at least 2 "options" are required')
				}

				const sent = this.client.sendPoll
					? await this.client.sendPoll(jid, question, options, { selectableCount })
					: await this.client.sendMessage(jid, { poll: { name: question, values: options, selectableCount } })
				return { ok: true, id: sent?.key?.id ?? null }
			}
		)

		this.registerTool(
			{
				name: 'wacore_react',
				description: 'Reacts to a WhatsApp message with an emoji.',
				inputSchema: {
					type: 'object',
					properties: {
						jid: { type: 'string' },
						messageId: { type: 'string' },
						emoji: { type: 'string' },
						fromMe: { type: 'boolean' }
					},
					required: ['jid', 'messageId', 'emoji']
				}
			},
			async args => {
				const jid = asString(args.jid)
				const messageId = asString(args.messageId)
				const emoji = asString(args.emoji)
				if (!jid || !messageId) {
					throw new Error('Fields "jid" and "messageId" are required')
				}

				const key: WAMessageKey = { remoteJid: jid, id: messageId, fromMe: Boolean(args.fromMe) }
				const sent = this.client.react
					? await this.client.react(key, emoji)
					: await this.client.sendMessage(jid, { react: { text: emoji, key } })
				return { ok: true, id: sent?.key?.id ?? null }
			}
		)

		this.registerTool(
			{
				name: 'wacore_send_contact',
				description: 'Sends an RFC 2426 vCard 3.0 WhatsApp contact card.',
				inputSchema: {
					type: 'object',
					properties: {
						jid: { type: 'string' },
						fullName: { type: 'string' },
						phone: { type: 'string' },
						organization: { type: 'string' }
					},
					required: ['jid', 'fullName', 'phone']
				}
			},
			async args => {
				const jid = asString(args.jid)
				const fullName = asString(args.fullName)
				const phone = asString(args.phone)
				if (!jid || !fullName || !phone) {
					throw new Error('Fields "jid", "fullName", and "phone" are required')
				}

				const vcard = buildVCard({
					fullName,
					phones: [phone],
					organization: typeof args.organization === 'string' ? args.organization : undefined
				})
				const sent = await this.client.sendMessage(jid, {
					contacts: { displayName: fullName, contacts: [{ displayName: fullName, vcard }] }
				})
				return { ok: true, id: sent?.key?.id ?? null }
			}
		)

		this.registerTool(
			{
				name: 'wacore_group_participants',
				description: 'Adds, removes, promotes, or demotes participants in a WhatsApp group.',
				inputSchema: {
					type: 'object',
					properties: {
						groupJid: { type: 'string' },
						participants: { type: 'array', items: { type: 'string' } },
						action: { type: 'string', enum: ['add', 'remove', 'promote', 'demote'] }
					},
					required: ['groupJid', 'participants', 'action']
				}
			},
			async args => {
				if (!this.client.groupParticipantsUpdate) {
					throw new Error('groupParticipantsUpdate is not available on this client')
				}

				const groupJid = asString(args.groupJid).trim()
				const action = asString(args.action) as ParticipantAction
				const participants = Array.isArray(args.participants)
					? args.participants.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
					: []
				if (!groupJid || participants.length === 0 || !ALLOWED_PARTICIPANT_ACTIONS.has(action)) {
					throw new Error(
						'Fields "groupJid", non-empty "participants", and valid "action" (add|remove|promote|demote) are required'
					)
				}

				const result = await this.client.groupParticipantsUpdate(groupJid, participants, action)
				return { ok: true, result }
			}
		)

		this.registerTool(
			{
				name: 'wacore_search_messages',
				description: 'Searches stored WhatsApp messages using the active store backend.',
				inputSchema: {
					type: 'object',
					properties: {
						query: { type: 'string' },
						chatJid: { type: 'string' },
						limit: { type: 'number' }
					},
					required: ['query']
				}
			},
			async args => {
				if (!this.client.store?.searchMessages) {
					return { ok: true, messages: [], note: 'Active store does not support searchMessages' }
				}

				const query = asString(args.query)
				const messages = await this.client.store.searchMessages(query, {
					chatJid: typeof args.chatJid === 'string' ? args.chatJid : undefined,
					limit: typeof args.limit === 'number' ? args.limit : 20
				})
				return { ok: true, count: messages.length, messages }
			}
		)

		this.registerTool(
			{
				name: 'wacore_get_chat_history',
				description: 'Retrieves recent stored messages for a specific WhatsApp chat JID.',
				inputSchema: {
					type: 'object',
					properties: {
						chatJid: { type: 'string' },
						limit: { type: 'number' }
					},
					required: ['chatJid']
				}
			},
			async args => {
				if (!this.client.store?.getChatHistory) {
					return { ok: true, messages: [], note: 'Active store does not support getChatHistory' }
				}

				const chatJid = asString(args.chatJid)
				const limit = typeof args.limit === 'number' ? args.limit : 20
				const messages = await this.client.store.getChatHistory(chatJid, limit)
				return { ok: true, count: messages.length, messages }
			}
		)

		this.registerResource(
			{
				uri: 'wacore://status',
				name: 'Engine Status',
				description: 'Live connection status and account metadata for @wiersect/wacore',
				mimeType: 'application/json'
			},
			() =>
				JSON.stringify(
					{
						engine: WIERSECT_NAME,
						version: WIERSECT_VERSION,
						status: this.client.status ?? 'unknown',
						user: this.client.user ?? null
					},
					null,
					2
				)
		)

		this.registerResource(
			{
				uri: 'wacore://metrics',
				name: 'Prometheus Telemetry',
				description: 'Prometheus text metrics exposition for @wiersect/wacore',
				mimeType: 'text/plain'
			},
			() =>
				this.client.telemetry
					? this.client.telemetry.toPrometheusText('wiersect_wacore', {
							queueSize: this.client.sendQueue?.size ?? 0,
							queuePending: this.client.sendQueue?.pending ?? 0
						})
					: '# telemetry disabled\n'
		)

		this.registerResource(
			{
				uri: 'wacore://diagnostics',
				name: 'Flight Recorder Diagnostics',
				description: 'Redacted blackbox flight recorder bundle from WiersectInspector',
				mimeType: 'application/json'
			},
			() =>
				JSON.stringify(
					this.client.inspector
						? this.client.inspector.exportDiagnosticBundle()
						: { engine: WIERSECT_NAME, version: WIERSECT_VERSION, inspector: 'disabled' },
					null,
					2
				)
		)

		this.registerPrompt(
			{
				name: 'whatsapp_reply_assistant',
				description: 'Drafts a concise WhatsApp reply tailored to a customer message.',
				arguments: [
					{ name: 'customerMessage', description: 'Incoming customer message', required: true },
					{ name: 'tone', description: 'Desired tone (e.g. friendly, formal)', required: false }
				]
			},
			args => ({
				description: 'Draft a WhatsApp response',
				messages: [
					{
						role: 'user',
						content: {
							type: 'text',
							text: `Draft a ${asString(args.tone) || 'helpful'} WhatsApp reply to: "${asString(args.customerMessage)}"`
						}
					}
				]
			})
		)

		this.registerPrompt(
			{
				name: 'whatsapp_broadcast_drafter',
				description: 'Drafts an anti-spam-safe WhatsApp broadcast announcement.',
				arguments: [{ name: 'topic', description: 'Announcement topic', required: true }]
			},
			args => ({
				description: 'Draft a broadcast announcement',
				messages: [
					{
						role: 'user',
						content: {
							type: 'text',
							text: `Write a clear, short WhatsApp broadcast message about: "${asString(args.topic)}"`
						}
					}
				]
			})
		)
	}

	private async dispatchSingle(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
		const isNotification = req.id === undefined
		const id: JsonRpcId = req.id ?? null
		const params = req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {}

		if (req.method === 'notifications/initialized') {
			return null
		}

		if (req.method === 'initialize') {
			return isNotification
				? null
				: {
						jsonrpc: '2.0',
						id,
						result: {
							protocolVersion: MCP_PROTOCOL_VERSION,
							capabilities: { tools: {}, resources: {}, prompts: {} },
							serverInfo: { name: this.serverName, version: this.serverVersion }
						}
					}
		}

		if (req.method === 'ping') {
			return isNotification ? null : { jsonrpc: '2.0', id, result: {} }
		}

		if (req.method === 'tools/list') {
			return isNotification
				? null
				: {
						jsonrpc: '2.0',
						id,
						result: { tools: Array.from(this.tools.values()).map(t => t.definition) }
					}
		}

		if (req.method === 'tools/call') {
			const name = asString(params.name)
			const tool = this.tools.get(name)
			if (!tool) {
				return isNotification
					? null
					: { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown MCP tool: ${name}` } }
			}

			try {
				const toolArgs =
					params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
						? (params.arguments as Record<string, unknown>)
						: {}
				const output = await tool.handler(toolArgs)
				return isNotification
					? null
					: {
							jsonrpc: '2.0',
							id,
							result: {
								content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }],
								isError: false
							}
						}
			} catch (error) {
				return isNotification
					? null
					: {
							jsonrpc: '2.0',
							id,
							result: {
								content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
								isError: true
							}
						}
			}
		}

		if (req.method === 'resources/list') {
			return isNotification
				? null
				: {
						jsonrpc: '2.0',
						id,
						result: { resources: Array.from(this.resources.values()).map(r => r.definition) }
					}
		}

		if (req.method === 'resources/read') {
			const uri = asString(params.uri)
			const resource = this.resources.get(uri)
			if (!resource) {
				return isNotification
					? null
					: { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown MCP resource: ${uri}` } }
			}

			try {
				const text = await resource.reader()
				return isNotification
					? null
					: {
							jsonrpc: '2.0',
							id,
							result: {
								contents: [{ uri, mimeType: resource.definition.mimeType ?? 'text/plain', text }]
							}
						}
			} catch (error) {
				return isNotification
					? null
					: {
							jsonrpc: '2.0',
							id,
							error: { code: -32603, message: error instanceof Error ? error.message : 'Internal error' }
						}
			}
		}

		if (req.method === 'prompts/list') {
			return isNotification
				? null
				: {
						jsonrpc: '2.0',
						id,
						result: { prompts: Array.from(this.prompts.values()).map(p => p.definition) }
					}
		}

		if (req.method === 'prompts/get') {
			const name = asString(params.name)
			const prompt = this.prompts.get(name)
			if (!prompt) {
				return isNotification
					? null
					: { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown MCP prompt: ${name}` } }
			}

			try {
				const promptArgs =
					params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
						? (params.arguments as Record<string, unknown>)
						: {}
				const result = prompt.builder(promptArgs)
				return isNotification ? null : { jsonrpc: '2.0', id, result }
			} catch (error) {
				return isNotification
					? null
					: {
							jsonrpc: '2.0',
							id,
							error: { code: -32603, message: error instanceof Error ? error.message : 'Internal error' }
						}
			}
		}

		return isNotification
			? null
			: { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } }
	}

	async handleJsonRpc(payload: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
		if (Array.isArray(payload)) {
			if (payload.length === 0) {
				return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC Request' } }
			}

			const responses: JsonRpcResponse[] = []
			for (const item of payload) {
				if (
					item &&
					typeof item === 'object' &&
					!Array.isArray(item) &&
					typeof (item as JsonRpcRequest).method === 'string'
				) {
					const res = await this.dispatchSingle(item as JsonRpcRequest)
					if (res) {
						responses.push(res)
					}
				} else {
					responses.push({
						jsonrpc: '2.0',
						id: null,
						error: { code: -32600, message: 'Invalid JSON-RPC Request' }
					})
				}
			}

			return responses.length > 0 ? responses : null
		}

		if (!payload || typeof payload !== 'object' || typeof (payload as JsonRpcRequest).method !== 'string') {
			return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC Request' } }
		}

		return this.dispatchSingle(payload as JsonRpcRequest)
	}

	/**
	 * Attaches newline-delimited JSON-RPC MCP transport to `stdin`/`stdout` (or custom Node streams).
	 */
	attachStdio(input: Readable = process.stdin, output: Writable = process.stdout): () => void {
		const rl = createInterface({ input, crlfDelay: Infinity })
		const onLine = (line: string) => {
			const trimmed = line.trim()
			if (!trimmed) {
				return
			}

			void (async () => {
				try {
					const parsed: unknown = JSON.parse(trimmed)
					const response = await this.handleJsonRpc(parsed)
					if (response !== null) {
						output.write(`${JSON.stringify(response)}\n`)
					}
				} catch {
					const err: JsonRpcResponse = {
						jsonrpc: '2.0',
						id: null,
						error: { code: -32700, message: 'Parse error' }
					}
					output.write(`${JSON.stringify(err)}\n`)
				}
			})()
		}

		rl.on('line', onLine)
		return () => {
			rl.off('line', onLine)
			rl.close()
		}
	}

	private isHttpAuthorized(req: IncomingMessage, apiKey?: string): boolean {
		const expected = apiKey ?? this.defaultApiKey
		if (!expected) {
			return true
		}

		const auth = req.headers.authorization
		const xKey = req.headers['x-api-key']
		const provided =
			typeof auth === 'string' && auth.startsWith('Bearer ')
				? auth.slice(7).trim()
				: typeof xKey === 'string'
					? xKey.trim()
					: ''
		return Boolean(provided && constantTimeEqual(provided, expected))
	}

	async handleHttpRequest(
		req: IncomingMessage,
		res: ServerResponse,
		opts: { apiKey?: string; basePath?: string; skipAuth?: boolean } = {}
	): Promise<void> {
		try {
			if (!opts.skipAuth && !this.isHttpAuthorized(req, opts.apiKey)) {
				writeHttpJson(res, 401, {
					jsonrpc: '2.0',
					id: null,
					error: { code: -32001, message: 'Unauthorized' }
				})
				return
			}

			const basePath = (opts.basePath ?? '/mcp').replace(/\/+$/, '') || '/mcp'
			const url = new URL(req.url || '/', 'http://localhost')
			const method = req.method || 'GET'

			if (method === 'GET' && url.pathname === `${basePath}/sse`) {
				const sessionId = randomUUID()
				res.writeHead(200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
					Connection: 'keep-alive'
				})
				res.write(`event: endpoint\ndata: ${basePath}?sessionId=${sessionId}\n\n`)
				this.sseSessions.set(sessionId, res)
				req.on('close', () => {
					this.sseSessions.delete(sessionId)
				})
				return
			}

			if (method === 'POST' && url.pathname === basePath) {
				if (!hasJsonContentType(req)) {
					writeHttpJson(res, 415, {
						jsonrpc: '2.0',
						id: null,
						error: { code: -32600, message: 'Unsupported Media Type: Content-Type must be application/json' }
					})
					return
				}

				const sessionId = url.searchParams.get('sessionId')
				let sseTarget: ServerResponse | undefined
				if (sessionId !== null) {
					sseTarget = this.sseSessions.get(sessionId)
					if (!sseTarget || sseTarget.writableEnded || sseTarget.destroyed) {
						this.sseSessions.delete(sessionId)
						writeHttpJson(res, 404, {
							jsonrpc: '2.0',
							id: null,
							error: { code: -32002, message: 'Unknown or closed MCP SSE session' }
						})
						return
					}
				}

				const payload = await readHttpJson(req, this.maxBodyBytes)
				const response = await this.handleJsonRpc(payload)
				if (sseTarget) {
					if (response !== null) {
						sseTarget.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`)
					}

					if (!res.headersSent && !res.writableEnded) {
						res.writeHead(202)
						res.end()
					}

					return
				}

				if (response === null) {
					if (!res.headersSent && !res.writableEnded) {
						res.writeHead(202)
						res.end()
					}

					return
				}

				writeHttpJson(res, 200, response)
				return
			}

			writeHttpJson(res, 404, { ok: false, error: 'Not Found' })
		} catch (error) {
			if (!res.headersSent && !res.writableEnded) {
				if (error instanceof McpHttpError && error.statusCode === 413) {
					res.once('finish', () => req.destroy())
					writeHttpJson(
						res,
						413,
						{
							jsonrpc: '2.0',
							id: null,
							error: { code: -32600, message: error.message }
						},
						{ Connection: 'close' }
					)
				} else if (error instanceof McpHttpError) {
					writeHttpJson(res, error.statusCode, {
						jsonrpc: '2.0',
						id: null,
						error: { code: -32700, message: error.message }
					})
				} else if ((error as { code?: string } | null)?.code === 'ERR_INVALID_URL') {
					writeHttpJson(res, 400, {
						jsonrpc: '2.0',
						id: null,
						error: { code: -32600, message: 'Bad Request: Invalid URL' }
					})
				} else {
					writeHttpJson(res, 500, {
						jsonrpc: '2.0',
						id: null,
						error: { code: -32603, message: error instanceof Error ? error.message : 'Internal error' }
					})
				}
			}
		}
	}

	startHttp(options: McpHttpStartOptions = {}): Promise<{ port: number; host: string; url: string }> {
		const host = options.host ?? '127.0.0.1'
		const port = options.port ?? 3100
		const basePath = (options.path ?? '/mcp').replace(/\/+$/, '') || '/mcp'

		if (this.httpServer) {
			const addr = this.httpServer.address() as AddressInfo
			return Promise.resolve({ port: addr.port, host, url: `http://${host}:${addr.port}${basePath}` })
		}

		return new Promise((resolve, reject) => {
			const server = createServer((req, res) => {
				void this.handleHttpRequest(req, res, { apiKey: options.apiKey, basePath }).catch(() => {})
			})
			server.once('error', reject)
			server.listen(port, host, () => {
				server.off('error', reject)
				this.httpServer = server
				const addr = server.address() as AddressInfo
				resolve({ port: addr.port, host, url: `http://${host}:${addr.port}${basePath}` })
			})
		})
	}

	async stopHttp(): Promise<void> {
		for (const clientRes of this.sseSessions.values()) {
			clientRes.end()
		}

		this.sseSessions.clear()
		const server = this.httpServer
		this.httpServer = undefined
		if (!server) {
			return
		}

		await new Promise<void>(resolve => {
			server.close(() => resolve())
			server.closeAllConnections?.()
		})
	}
}

export const createWiersectMcpServer = (client: McpHostClient, options?: WiersectMcpServerOptions): WiersectMcpServer =>
	new WiersectMcpServer(client, options)
