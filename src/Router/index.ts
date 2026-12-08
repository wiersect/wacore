import {
	resolveMessageSenderPn,
	type SerializedMessage,
	serializeMessage,
	type SerializerSocketContext
} from '../Serializer'
import type { BaileysEventEmitter, WAMessage } from '../Types'
import { areJidsSameUser, jidNormalizedUser } from '../WABinary'

const toComparableJid = (jid: string): string => {
	const trimmed = jid.trim()
	if (/^\+?\d{7,15}$/.test(trimmed)) {
		return `${trimmed.replace(/\D/g, '')}@s.whatsapp.net`
	}

	return jidNormalizedUser(trimmed) || trimmed
}

export type RouterContext = SerializedMessage & {
	client: SerializerSocketContext
	command: string | undefined
	prefix: string | undefined
	args: string[]
	argText: string
	match: RegExpExecArray | undefined
	state: Record<string, unknown>
}

export type RouterNext = () => Promise<void>
export type RouterMiddleware = (ctx: RouterContext, next: RouterNext) => void | Promise<void>
export type RouterHandler = (ctx: RouterContext) => unknown
export type HearsHandler = (ctx: RouterContext, next: RouterNext) => unknown
export type RouterErrorHandler = (error: unknown, ctx: RouterContext) => void | Promise<void>

export type CommandMetadata = {
	description?: string
	category?: string
	usage?: string
	aliases?: string[]
	middlewares?: RouterMiddleware[]
}

export type RegisteredCommandInfo = {
	name: string
	aliases: string[]
	description?: string
	category?: string
	usage?: string
}

export type RouterMediaType = 'image' | 'video' | 'ptv' | 'audio' | 'document' | 'sticker' | 'any'

export type WiersectRouterOptions = {
	/** Command prefixes (default: `['!', '.', '/']`) */
	prefixes?: string[]
	/** Ignore outgoing messages sent by the bot itself (default: `true`) */
	ignoreSelf?: boolean
	/** Ignore status@broadcast updates (default: `true`) */
	ignoreStatus?: boolean
	/** Case-sensitive command matching (default: `false`) */
	caseSensitive?: boolean
}

type CommandEntry = {
	primary: string
	names: Set<string>
	meta: RegisteredCommandInfo
	middlewares: RouterMiddleware[]
	handler: RouterHandler
}

type ActionEntry = {
	matcher: string | RegExp
	handler: RouterHandler
}

type HearsEntry = {
	matcher: string | RegExp
	handler: HearsHandler
}

type MediaEntry = {
	mediaType: RouterMediaType
	handler: RouterHandler
}

/**
 * Built-in composable guard middlewares for `WiersectRouter`.
 */
export const Filters = {
	groupOnly: (onReject?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware => {
		return async (ctx, next) => {
			if (!ctx.isGroup) {
				await onReject?.(ctx)
				return
			}

			await next()
		}
	},

	privateOnly: (onReject?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware => {
		return async (ctx, next) => {
			if (ctx.isGroup || ctx.isNewsletter || ctx.isStatus) {
				await onReject?.(ctx)
				return
			}

			await next()
		}
	},

	fromUsers: (allowedJids: string[], onReject?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware => {
		const normalizedAllowed = allowedJids.map(toComparableJid)
		return async (ctx, next) => {
			const candidates = [ctx.sender, ctx.senderPn, ctx.senderAlt, ctx.senderLid].filter((j): j is string => Boolean(j))
			const matched = normalizedAllowed.some(allowed =>
				candidates.some(candidate => areJidsSameUser(allowed, candidate))
			)
			if (!matched) {
				await onReject?.(ctx)
				return
			}

			await next()
		}
	},

	cooldown: (
		durationMs: number,
		onCooldown?: (ctx: RouterContext, remainingMs: number) => unknown
	): RouterMiddleware => {
		const timestamps = new Map<string, number>()
		return async (ctx, next) => {
			const now = Date.now()
			for (const [k, ts] of timestamps) {
				if (now - ts >= durationMs) {
					timestamps.delete(k)
				}
			}

			const key = `${ctx.senderPn || ctx.sender}:${ctx.command ?? ctx.buttonId ?? 'msg'}`
			const last = timestamps.get(key)
			if (last !== undefined && now - last < durationMs) {
				await onCooldown?.(ctx, durationMs - (now - last))
				return
			}

			timestamps.set(key, now)
			await next()
		}
	}
}

const matchesMediaType = (messageType: SerializedMessage['type'], expected: RouterMediaType): boolean => {
	if (!messageType) {
		return false
	}

	if (expected === 'any') {
		return (
			messageType === 'imageMessage' ||
			messageType === 'videoMessage' ||
			messageType === 'ptvMessage' ||
			messageType === 'audioMessage' ||
			messageType === 'documentMessage' ||
			messageType === 'stickerMessage'
		)
	}

	if (expected === 'video') {
		return messageType === 'videoMessage' || messageType === 'ptvMessage'
	}

	return messageType === `${expected}Message`
}

const runPipeline = async (
	middlewares: RouterMiddleware[],
	ctx: RouterContext,
	terminal: () => Promise<void>
): Promise<void> => {
	let index = -1
	const dispatchAt = async (i: number): Promise<void> => {
		if (i <= index) {
			throw new Error('next() called multiple times in router middleware')
		}

		index = i
		const fn = middlewares[i]
		if (!fn) {
			await terminal()
			return
		}

		await fn(ctx, () => dispatchAt(i + 1))
	}

	await dispatchAt(0)
}

/**
 * Lightweight, composable command, interactive button action, regex, media, and middleware router
 * for `@wiersect/wacore`.
 */
export class WiersectRouter {
	private readonly prefixes: string[]
	private readonly ignoreSelf: boolean
	private readonly ignoreStatus: boolean
	private readonly caseSensitive: boolean

	private readonly middlewares: RouterMiddleware[] = []
	private readonly commands: CommandEntry[] = []
	private readonly actions: ActionEntry[] = []
	private readonly hearsRoutes: HearsEntry[] = []
	private readonly mediaRoutes: MediaEntry[] = []
	private errorHandler?: RouterErrorHandler

	constructor(options: WiersectRouterOptions = {}) {
		this.prefixes = options.prefixes ? [...options.prefixes].sort((a, b) => b.length - a.length) : ['!', '.', '/']
		this.ignoreSelf = options.ignoreSelf ?? true
		this.ignoreStatus = options.ignoreStatus ?? true
		this.caseSensitive = options.caseSensitive ?? false
	}

	get hasRoutes(): boolean {
		return (
			this.middlewares.length > 0 ||
			this.commands.length > 0 ||
			this.actions.length > 0 ||
			this.hearsRoutes.length > 0 ||
			this.mediaRoutes.length > 0
		)
	}

	use(middleware: RouterMiddleware): this {
		this.middlewares.push(middleware)
		return this
	}

	command(names: string | string[], handler: RouterHandler, meta: CommandMetadata = {}): this {
		const rawNames = [...(Array.isArray(names) ? names : [names]), ...(meta.aliases ?? [])]
			.map(name => name.trim())
			.filter(Boolean)

		if (rawNames.length === 0) {
			throw new Error('Command must define at least one name')
		}

		const primary = rawNames[0]!
		const aliases = rawNames.slice(1)
		const normalizedSet = new Set(rawNames.map(n => (this.caseSensitive ? n : n.toLowerCase())))

		this.commands.push({
			primary,
			names: normalizedSet,
			meta: {
				name: primary,
				aliases,
				description: meta.description,
				category: meta.category,
				usage: meta.usage
			},
			middlewares: meta.middlewares ?? [],
			handler
		})
		return this
	}

	action(idOrPattern: string | RegExp, handler: RouterHandler): this {
		this.actions.push({ matcher: idOrPattern, handler })
		return this
	}

	hears(pattern: string | RegExp, handler: HearsHandler): this {
		this.hearsRoutes.push({ matcher: pattern, handler })
		return this
	}

	onMedia(mediaType: RouterMediaType, handler: RouterHandler): this {
		this.mediaRoutes.push({ mediaType, handler })
		return this
	}

	onError(handler: RouterErrorHandler): this {
		this.errorHandler = handler
		return this
	}

	getCommands(): RegisteredCommandInfo[] {
		return this.commands.map(entry => ({
			...entry.meta,
			aliases: [...entry.meta.aliases]
		}))
	}

	removeCommand(name: string): boolean {
		const target = this.caseSensitive ? name.trim() : name.trim().toLowerCase()
		const before = this.commands.length
		for (let i = this.commands.length - 1; i >= 0; i--) {
			const entry = this.commands[i]!
			const primary = this.caseSensitive ? entry.primary : entry.primary.toLowerCase()
			if (primary === target || entry.names.has(target)) {
				this.commands.splice(i, 1)
			}
		}

		return this.commands.length < before
	}

	clearCommands(): void {
		this.commands.splice(0, this.commands.length)
	}

	generateHelpText(header = 'Available Commands'): string {
		const defaultPrefix = this.prefixes[0] ?? '!'
		const grouped = new Map<string, RegisteredCommandInfo[]>()
		for (const cmd of this.getCommands()) {
			const category = cmd.category ?? 'General'
			const bucket = grouped.get(category) ?? []
			bucket.push(cmd)
			grouped.set(category, bucket)
		}

		const lines: string[] = [`*${header}*`, '']
		for (const [category, cmds] of grouped.entries()) {
			lines.push(`*${category}*`)
			for (const cmd of cmds) {
				const usage = cmd.usage ? ` ${cmd.usage}` : ''
				const desc = cmd.description ? ` — ${cmd.description}` : ''
				const aliasText = cmd.aliases.length > 0 ? ` (${cmd.aliases.join(', ')})` : ''
				lines.push(`• \`${defaultPrefix}${cmd.name}${usage}\`${aliasText}${desc}`)
			}

			lines.push('')
		}

		return lines.join('\n').trim()
	}

	private tryMatchHears(route: HearsEntry, trimmedText: string): { matched: boolean; match?: RegExpExecArray } {
		if (typeof route.matcher === 'string') {
			const matched = this.caseSensitive
				? trimmedText === route.matcher
				: trimmedText.toLowerCase() === route.matcher.toLowerCase()
			return { matched }
		}

		route.matcher.lastIndex = 0
		const match = route.matcher.exec(trimmedText)
		return match ? { matched: true, match } : { matched: false }
	}

	async dispatch(sock: SerializerSocketContext, raw: WAMessage): Promise<boolean> {
		if (!this.hasRoutes || !raw.message) {
			return false
		}

		if (this.ignoreSelf && raw.key.fromMe) {
			return false
		}

		const serialized = await resolveMessageSenderPn(sock, serializeMessage(sock, raw))
		if (this.ignoreStatus && serialized.isStatus) {
			return false
		}

		const ctx: RouterContext = {
			...serialized,
			client: sock,
			command: undefined,
			prefix: undefined,
			args: [],
			argText: '',
			match: undefined,
			state: {}
		}

		const trimmedText = serialized.text.trim()
		const compareText = this.caseSensitive ? trimmedText : trimmedText.toLowerCase()
		for (const prefix of this.prefixes) {
			if (!prefix) {
				continue
			}

			const comparePrefix = this.caseSensitive ? prefix : prefix.toLowerCase()
			if (compareText.startsWith(comparePrefix)) {
				const withoutPrefix = trimmedText.slice(prefix.length).trim()
				if (withoutPrefix) {
					const parts = withoutPrefix.split(/\s+/)
					ctx.prefix = prefix
					ctx.command = parts[0]
					ctx.args = parts.slice(1)
					ctx.argText = withoutPrefix.slice(parts[0]!.length).trim()
				}

				break
			}
		}

		let handled = false

		const executeRoute = async () => {
			// 1. Interactive button / list / native flow action
			if (ctx.buttonId) {
				for (const route of this.actions) {
					if (typeof route.matcher === 'string') {
						if (route.matcher === ctx.buttonId) {
							await route.handler(ctx)
							handled = true
							return
						}
					} else {
						route.matcher.lastIndex = 0
						const match = route.matcher.exec(ctx.buttonId)
						if (match) {
							ctx.match = match
							await route.handler(ctx)
							handled = true
							return
						}
					}
				}
			}

			// 2. Prefix command
			if (ctx.command) {
				const lookup = this.caseSensitive ? ctx.command : ctx.command.toLowerCase()
				for (const entry of this.commands) {
					if (entry.names.has(lookup)) {
						await runPipeline(entry.middlewares, ctx, async () => {
							await entry.handler(ctx)
							handled = true
						})
						return
					}
				}
			}

			// 3. Text / caption hears matcher (supports pass-through via `await next()` or returning `false`)
			if (trimmedText) {
				for (const route of this.hearsRoutes) {
					const res = this.tryMatchHears(route, trimmedText)
					if (!res.matched) {
						continue
					}

					ctx.match = res.match
					let passThrough = false
					const next: RouterNext = async () => {
						passThrough = true
					}

					const out = await route.handler(ctx, next)
					if (!passThrough && out !== false) {
						handled = true
						return
					}
				}
			}

			// 4. Media type routes
			if (ctx.isMedia) {
				for (const route of this.mediaRoutes) {
					if (matchesMediaType(ctx.type, route.mediaType)) {
						await route.handler(ctx)
						handled = true
						return
					}
				}
			}
		}

		try {
			await runPipeline(this.middlewares, ctx, executeRoute)
		} catch (error) {
			handled = false
			sock.onRouterError?.(error)
			if (this.errorHandler) {
				await this.errorHandler(error, ctx)
			} else {
				sock.logger?.error({ err: error, messageId: ctx.id, chat: ctx.chat }, 'Unhandled error in WiersectRouter')
			}
		}

		return handled
	}

	bind(sock: SerializerSocketContext & { ev: Pick<BaileysEventEmitter, 'on' | 'off'> }): () => void {
		const onUpsert = ({ messages, type }: { messages: WAMessage[]; type: string }) => {
			if (type !== 'notify' || !this.hasRoutes) {
				return
			}

			for (const msg of messages) {
				void this.dispatch(sock, msg)
			}
		}

		sock.ev.on('messages.upsert', onUpsert)
		return () => {
			sock.ev.off('messages.upsert', onUpsert)
		}
	}
}

export const createWiersectRouter = (options?: WiersectRouterOptions): WiersectRouter => new WiersectRouter(options)
