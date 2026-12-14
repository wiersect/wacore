import { Boom } from '@hapi/boom'
import { extname } from 'node:path'
import { proto } from 'protococktail'
import { printWiersectBanner, type WiersectBannerOptions } from '../Branding'
import {
	createWebhookDispatcher,
	createWiersectBridge,
	type WiersectBridgeOptions,
	WiersectHttpBridge,
	WiersectWebhookDispatcher,
	type WiersectWebhookOptions
} from '../Bridge'
import {
	awaitButton,
	type AwaitButtonOptions,
	awaitMessage,
	type AwaitMessageOptions,
	awaitPollVote,
	type AwaitPollVoteOptions,
	createMessageCollector,
	type MessageCollectorOptions,
	type WiersectMessageCollector
} from '../Collector'
import { createWiersectCoordinators, type WiersectCoordinators } from '../Coordinators'
import { DEFAULT_CONNECTION_CONFIG } from '../Defaults'
import { createWiersectInspector, WiersectInspector, type WiersectInspectorOptions } from '../Inspector'
import { createSmartReconnectPolicy, type SmartReconnectOptions } from '../Lifecycle'
import { createWiersectMcpServer, WiersectMcpServer, type WiersectMcpServerOptions } from '../Mcp'
import {
	type AlbumItemInput,
	sendAlbumMessage,
	type SendAlbumOptions,
	sendStatusMentionMessage,
	sendStickerMessage,
	type StatusMentionOptions,
	type StickerConversionOptions
} from '../Media'
import {
	createDurableOutbox,
	createInboundDedupGuard,
	type DurableOutboxOptions,
	type EnqueueDurableOptions,
	type InboundDedupOptions,
	WiersectDedupGuard,
	WiersectDurableOutbox
} from '../Outbox'
import {
	type CustomPairingCodeOptions,
	type CustomPairingResult,
	normalizeCustomPairingCode,
	normalizePhoneNumber,
	requestCustomPairingCode
} from '../Pairing'
import type { PluginTeardown, WiersectPlugin } from '../Plugins'
import { type WiersectQueueOptions, WiersectSendQueue } from '../Queue'
import { createWiersectRedisStore } from '../Redis'
import { createWiersectRouter, WiersectRouter, type WiersectRouterOptions } from '../Router'
import type { WiersectStage } from '../Scenes'
import { type BroadcastOptions, createWiersectScheduler, type WiersectScheduler } from '../Scheduler'
import {
	createSentinelXClient,
	registerSentinelXMcpTools,
	type SentinelXClientOptions,
	WiersectSentinelXClient
} from '../SentinelX'
import {
	resolveMessageSenderPn,
	type SerializedMessage,
	serializeMessage,
	type SerializerSocketContext
} from '../Serializer'
import { useWiersectAuthState, type WiersectAuthHandle, type WiersectSessionTarget } from '../Session'
import { makeCommunitiesSocket } from '../Socket/communities'
import {
	createWiersectSqliteStore,
	createWiersectStore,
	WiersectMemoryStore,
	WiersectSqliteStore,
	type WiersectStoreContract,
	type WiersectStoreOptions
} from '../Store'
import { createWiersectTelemetry, WiersectTelemetry } from '../Telemetry'
import type {
	AnyMessageContent,
	AuthenticationState,
	BaileysEventMap,
	GroupMetadata,
	MessageRelayOptions,
	MiscMessageGenerationOptions,
	ParticipantAction,
	PollMessageOptions,
	SocketStatus,
	UserFacingSocketConfig,
	WAMediaUploadFunction,
	WAMessage,
	WAMessageKey,
	WAPresence
} from '../Types'
import { delay, fetchLatestWiersectVersion } from '../Utils/generics'
import { isJidNewsletter, isJidStatusBroadcast } from '../WABinary'

export type OfflineTransportOverrides = {
	sendMessage?: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	rejectCall?: (callId: string, callFrom: string) => Promise<void>
	readMessages?: (keys: WAMessageKey[]) => Promise<void>
	groupParticipantsUpdate?: (
		jid: string,
		participants: string[],
		action: ParticipantAction
	) => Promise<{ status: string; jid: string; content?: unknown }[]>
	groupMetadata?: (jid: string) => Promise<GroupMetadata>
	sendPresenceUpdate?: (type: WAPresence, toJid?: string) => Promise<void>
	relayMessage?: (jid: string, message: proto.IMessage, options: MessageRelayOptions) => Promise<string>
	waUploadToServer?: WAMediaUploadFunction
}

export type WiersectClientConfig = UserFacingSocketConfig & {
	/** Print the `@wiersect/wacore` startup banner to stdout when creating the client */
	showBanner?: boolean
	/** Customize the startup banner when `showBanner` is enabled */
	bannerOptions?: WiersectBannerOptions
	/**
	 * Built-in bounded memory/file store, `WiersectSqliteStore`, or `WiersectRedisStore`:
	 * Automatically binds `sock.ev` and wires `getMessage` + `cachedGroupMetadata`.
	 */
	store?: WiersectStoreContract | WiersectMemoryStore | WiersectSqliteStore | boolean | WiersectStoreOptions
	/**
	 * Built-in priority anti-spam send queue & rate limiter:
	 * - `true`: enable with defaults (`minDelayMs: 350`, `jitterMs: 250`, `maxConcurrent: 1`)
	 * - options object: customize pacing, jitter, per-chat cooldown, retries, and optional typing simulation
	 */
	antiSpam?: boolean | WiersectQueueOptions
	/**
	 * Built-in smart auto-reconnect policy:
	 * - `true` or options object: uses non-destructive reconnect with exponential backoff + instant 515 retry
	 */
	autoReconnect?: boolean | SmartReconnectOptions
	/**
	 * Built-in command, button action, regex, media & middleware router:
	 * - `false`: create an unbound router instance
	 * - `true` / `undefined`: auto-bind a default `WiersectRouter` (O(1) no-op until routes are added)
	 * - options object or `WiersectRouter` instance: attach & auto-bind
	 */
	router?: WiersectRouter | boolean | WiersectRouterOptions
	/** Optional conversational Wizard `WiersectStage` auto-mounted onto `client.router` */
	stage?: WiersectStage
	/** Built-in live metrics & Prometheus exporter (default: `true`) */
	telemetry?: boolean | WiersectTelemetry
	/** Optional plugins to auto-register on startup */
	plugins?: WiersectPlugin[]
	/** Optional HMAC-SHA256 signed outbound webhook dispatcher */
	webhook?: WiersectWebhookOptions | WiersectWebhookDispatcher
	/** Optional embedded `node:http` REST & observability bridge (call `await client.bridge.start()`) */
	bridge?: WiersectBridgeOptions
	/** Optional blackbox flight recorder & outbound/inbound policy firewall */
	inspector?: boolean | WiersectInspector | WiersectInspectorOptions
	/** Optional crash-safe durable transactional outbox & circuit breaker */
	outbox?: boolean | WiersectDurableOutbox | DurableOutboxOptions
	/** Optional bounded LRU + TTL inbound message deduplicator */
	dedup?: boolean | WiersectDedupGuard | InboundDedupOptions
	/** Optional embedded zero-dep MCP JSON-RPC 2.0 server (stdio, HTTP, or unified bridge `/mcp`) */
	mcp?: boolean | WiersectMcpServer | WiersectMcpServerOptions
	/** Optional opt-in SentinelX Tools (https://tools.sentinelx.me) SDK client — disabled/undefined unless configured */
	sentinelx?: WiersectSentinelXClient | SentinelXClientOptions | false
	/** Optional offline transport interceptors used by `@wiersect/wacore/testing` */
	offlineTransport?: OfflineTransportOverrides
}

export type WiersectAutoPairingConfig = CustomPairingCodeOptions & {
	phoneNumber: string
	customCode?: string
	/** Delay in ms after the first `pair-device` QR token before requesting pairing code (default: `1500`) */
	delayMs?: number
	/** Callback invoked whenever a pairing code is requested or refreshed on reconnect */
	onCode?: (result: CustomPairingResult) => void | Promise<void>
}

export type WiersectConnectConfig = Omit<WiersectClientConfig, 'auth' | 'store'> & {
	/**
	 * Unified session target (`':memory:'`, `'redis://...'`, `'./session.db'` SQLite,
	 * `{ type: 'vault', filePath, passphrase }`, `'./session'` folder, or explicit object).
	 */
	session?: WiersectSessionTarget
	/** Optional pre-initialized `AuthenticationState` (overrides `session`) */
	auth?: AuthenticationState
	/**
	 * Store configuration: accepts anything from `WiersectClientConfig['store']`,
	 * `'redis://...'` / `'rediss://...'` (auto-opens `WiersectRedisStore`),
	 * `'./store.db'` (auto-opens `WiersectSqliteStore`), or `{ sqlitePath }`.
	 */
	store?: WiersectClientConfig['store'] | string | (WiersectStoreOptions & { sqlitePath?: string })
	/**
	 * Automatically fetch the latest WhatsApp Web client revision with a short timeout
	 * and safe fallback to the bundled version when `version` is not manually provided.
	 */
	autoFetchVersion?: boolean | { timeoutMs?: number; sourceUrl?: string }
	/**
	 * First-class phone-number pairing configuration: validates phone/Crockford code upfront,
	 * waits for `pair-device` + `delayMs`, and auto-requests a fresh code if disconnected before login.
	 */
	pairing?: WiersectAutoPairingConfig
}

export type OnMessageOptions = {
	/** Include outgoing messages sent by the bot (`fromMe: true`). Default: `false` */
	includeSelf?: boolean
	/** Include `status@broadcast` updates. Default: `false` */
	includeStatus?: boolean
	/** Only fire for live `notify` upserts (ignore history `append`). Default: `true` */
	notifyOnly?: boolean
}

const SQLITE_EXTS = new Set(['.db', '.sqlite', '.sqlite3'])

const isStoreContract = (value: unknown): value is WiersectStoreContract => {
	return (
		typeof value === 'object' &&
		value !== null &&
		'bind' in value &&
		typeof value.bind === 'function' &&
		'getMessage' in value &&
		typeof value.getMessage === 'function'
	)
}

const resolveStore = (option: WiersectClientConfig['store']): WiersectStoreContract | undefined => {
	if (!option) {
		return undefined
	}

	if (option instanceof WiersectMemoryStore || option instanceof WiersectSqliteStore || isStoreContract(option)) {
		return option
	}

	if (option === true) {
		return createWiersectStore()
	}

	return createWiersectStore(option)
}

const resolveQueue = (option: WiersectClientConfig['antiSpam']): WiersectSendQueue => {
	if (!option) {
		return new WiersectSendQueue({ enabled: false, minDelayMs: 0, jitterMs: 0 })
	}

	if (option === true) {
		return new WiersectSendQueue({ enabled: true })
	}

	return new WiersectSendQueue({ enabled: true, ...option })
}

const resolveRouter = (option: WiersectClientConfig['router']): WiersectRouter => {
	if (option instanceof WiersectRouter) {
		return option
	}

	if (typeof option === 'object' && option !== null) {
		return createWiersectRouter(option)
	}

	return createWiersectRouter()
}

const resolveTelemetry = (option: WiersectClientConfig['telemetry']): WiersectTelemetry | undefined => {
	if (option === false) {
		return undefined
	}

	if (option instanceof WiersectTelemetry) {
		return option
	}

	return createWiersectTelemetry()
}

const resolveWebhook = (option: WiersectClientConfig['webhook']): WiersectWebhookDispatcher | undefined => {
	if (!option) {
		return undefined
	}

	if (option instanceof WiersectWebhookDispatcher) {
		return option
	}

	return createWebhookDispatcher(option)
}

const resolveInspector = (option: WiersectClientConfig['inspector']): WiersectInspector | undefined => {
	if (!option) {
		return undefined
	}

	if (option instanceof WiersectInspector) {
		return option
	}

	return createWiersectInspector(option === true ? {} : option)
}

const resolveDedup = (option: WiersectClientConfig['dedup']): WiersectDedupGuard | undefined => {
	if (!option) {
		return undefined
	}

	if (option instanceof WiersectDedupGuard) {
		return option
	}

	return createInboundDedupGuard(option === true ? {} : option)
}

const resolveSentinelX = (option: WiersectClientConfig['sentinelx']): WiersectSentinelXClient | undefined => {
	if (!option) {
		return undefined
	}

	if (option instanceof WiersectSentinelXClient) {
		return option
	}

	return createSentinelXClient(option)
}

const extractTargetKey = (msgOrKey: WAMessage | WAMessageKey): { key: WAMessageKey; jid: string } => {
	const key = 'key' in msgOrKey ? msgOrKey.key : msgOrKey
	const jid = key.remoteJid
	if (!jid) {
		throw new Boom('Message key must include a remoteJid', { statusCode: 400 })
	}

	return { key, jid }
}

/**
 * Creates a full-featured `@wiersect/wacore` v2.1 WhatsApp Multi-Device client with
 * Domain Coordinators, Interactive UI & Fluent Builders, Album, Sticker EXIF & Status Mention,
 * Custom 8-Char Pairing, Priority Anti-Spam Queue, Memory/SQLite/Redis Store, Smart Reconnect,
 * Message Serializer, Command/Middleware Router, Wizard Scenes, Cron Scheduler, Plugins,
 * Telemetry, Signed Webhooks & Embedded HTTP Bridge.
 */
export const createWiersectClient = (config: WiersectClientConfig) => {
	const {
		showBanner,
		bannerOptions,
		store: storeOption,
		antiSpam,
		autoReconnect,
		router: routerOption,
		stage,
		telemetry: telemetryOption,
		plugins: initialPlugins,
		webhook: webhookOption,
		bridge: bridgeOption,
		inspector: inspectorOption,
		outbox: outboxOption,
		dedup: dedupOption,
		mcp: mcpOption,
		sentinelx: sentinelxOption,
		offlineTransport,
		...baseSocketConfig
	} = config

	if (showBanner) {
		printWiersectBanner(bannerOptions)
	}

	const store = resolveStore(storeOption)
	const sendQueue = resolveQueue(antiSpam)
	const router = resolveRouter(routerOption)
	const telemetry = resolveTelemetry(telemetryOption)
	const webhook = resolveWebhook(webhookOption)
	const inspector = resolveInspector(inspectorOption)
	const dedup = resolveDedup(dedupOption)
	const sentinelx = resolveSentinelX(sentinelxOption)

	if (stage) {
		router.use(stage.middleware())
	}

	const shouldUseSmartReconnect = Boolean(autoReconnect)
	const hasManagedReconnect = shouldUseSmartReconnect || Boolean(baseSocketConfig.reconnect)
	const reconnectPolicy = shouldUseSmartReconnect
		? createSmartReconnectPolicy(typeof autoReconnect === 'object' ? autoReconnect : {})
		: baseSocketConfig.reconnect

	const resolvedConfig = {
		...DEFAULT_CONNECTION_CONFIG,
		...baseSocketConfig,
		...(store
			? {
					getMessage: baseSocketConfig.getMessage ?? store.getMessage,
					cachedGroupMetadata: baseSocketConfig.cachedGroupMetadata ?? store.cachedGroupMetadata
				}
			: {}),
		...(hasManagedReconnect
			? {
					autoConnect: false,
					reconnect: reconnectPolicy
				}
			: {})
	}

	const sock = makeCommunitiesSocket(resolvedConfig)
	const unbindStore = store?.bind(sock.ev)
	const unbindTelemetry = telemetry?.bind(sock.ev)
	const unbindInspector = inspector?.bind(sock.ev)

	const effectiveSendMessage = offlineTransport?.sendMessage ?? sock.sendMessage
	const effectiveRejectCall = offlineTransport?.rejectCall ?? sock.rejectCall
	const effectiveReadMessages = offlineTransport?.readMessages ?? sock.readMessages
	const effectiveGroupParticipantsUpdate = (offlineTransport?.groupParticipantsUpdate ??
		sock.groupParticipantsUpdate) as typeof sock.groupParticipantsUpdate
	const effectiveGroupMetadata = offlineTransport?.groupMetadata ?? sock.groupMetadata
	const effectiveSendPresenceUpdate = offlineTransport?.sendPresenceUpdate ?? sock.sendPresenceUpdate
	const effectiveRelayMessage = offlineTransport?.relayMessage ?? sock.relayMessage
	const effectiveWaUploadToServer = offlineTransport?.waUploadToServer ?? sock.waUploadToServer

	const queuedSendMessage = async (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	): Promise<WAMessage | undefined> => {
		if (inspector) {
			await inspector.evaluateOutbound({ jid, content })
		}

		const shouldSimulateTyping =
			sendQueue.enabled && sendQueue.simulateTypingMs > 0 && !isJidStatusBroadcast(jid) && !isJidNewsletter(jid)

		return sendQueue
			.enqueue(() => effectiveSendMessage(jid, content, options), {
				jid,
				priority: options?.priority,
				onBeforeRun: shouldSimulateTyping
					? async () => {
							await effectiveSendPresenceUpdate('composing', jid).catch(() => {})
							await delay(sendQueue.simulateTypingMs)
							await effectiveSendPresenceUpdate('paused', jid).catch(() => {})
						}
					: undefined
			})
			.then(res => {
				telemetry?.recordOutgoing(1)
				return res
			})
	}

	const outbox: WiersectDurableOutbox | undefined = !outboxOption
		? undefined
		: outboxOption instanceof WiersectDurableOutbox
			? outboxOption
			: createDurableOutbox(queuedSendMessage, outboxOption === true ? {} : outboxOption)

	const sendDurable = (jid: string, content: AnyMessageContent, opts?: EnqueueDurableOptions) => {
		if (!outbox) {
			throw new Boom('Durable outbox is not enabled on this client (pass `outbox: true` in config)', {
				statusCode: 400
			})
		}

		return outbox.enqueue(jid, content, opts)
	}

	const serializerContext: SerializerSocketContext = {
		authState: sock.authState,
		signalRepository: sock.signalRepository,
		sendMessage: queuedSendMessage,
		readMessages: effectiveReadMessages,
		updateMediaMessage: sock.updateMediaMessage,
		logger: resolvedConfig.logger,
		onRouterError: () => telemetry?.recordError()
	}

	const scheduler: WiersectScheduler = createWiersectScheduler(
		{ sendMessage: queuedSendMessage },
		{
			onError: (jobId, err) => {
				telemetry?.recordError()
				resolvedConfig.logger.error({ err, jobId }, 'Unhandled error in WiersectScheduler job')
			}
		}
	)

	let closed = false

	const unbindWebhookEvents = (() => {
		if (!webhook) {
			return undefined
		}

		const onConnection = (update: BaileysEventMap['connection.update']) => {
			void webhook
				.emitEvent('connection.update', {
					connection: update.connection,
					isNewLogin: update.isNewLogin,
					hasQr: Boolean(update.qr)
				})
				.catch(() => {})
		}

		const onCall = (calls: BaileysEventMap['call']) => {
			void webhook.emitEvent('call.received', calls).catch(() => {})
		}

		sock.ev.on('connection.update', onConnection)
		sock.ev.on('call', onCall)
		return () => {
			sock.ev.off('connection.update', onConnection)
			sock.ev.off('call', onCall)
		}
	})()

	const pluginTeardowns = new Map<string, PluginTeardown>()
	const registeredPlugins = new Set<string>()

	const sendSticker = (
		jid: string,
		input: Buffer | { url: string | URL },
		metadata?: StickerConversionOptions,
		options?: MiscMessageGenerationOptions
	) => sendStickerMessage({ sendMessage: queuedSendMessage }, jid, input, metadata, options)

	const pluginHost = {
		...serializerContext,
		ev: sock.ev,
		router,
		rejectCall: effectiveRejectCall,
		groupParticipantsUpdate: effectiveGroupParticipantsUpdate,
		groupMetadata: effectiveGroupMetadata,
		sendSticker,
		store,
		sentinelx
	}

	const register = async (plugin: WiersectPlugin): Promise<void> => {
		if (closed || registeredPlugins.has(plugin.name)) {
			return
		}

		registeredPlugins.add(plugin.name)
		let teardown: PluginTeardown | void
		try {
			teardown = await plugin.setup(pluginHost)
		} catch (err) {
			registeredPlugins.delete(plugin.name)
			throw err
		}

		if (closed || !registeredPlugins.has(plugin.name)) {
			registeredPlugins.delete(plugin.name)
			if (typeof teardown === 'function') {
				await Promise.resolve(teardown()).catch(() => {})
			}

			return
		}

		if (typeof teardown === 'function') {
			pluginTeardowns.set(plugin.name, teardown)
		}
	}

	const unregister = async (pluginName: string): Promise<boolean> => {
		const existed = registeredPlugins.delete(pluginName)
		const teardown = pluginTeardowns.get(pluginName)
		pluginTeardowns.delete(pluginName)
		if (teardown) {
			await Promise.resolve(teardown())
		}

		return existed || Boolean(teardown)
	}

	if (initialPlugins?.length) {
		for (const plugin of initialPlugins) {
			void register(plugin).catch(err => {
				resolvedConfig.logger.error({ err, plugin: plugin.name }, 'Failed to register initial plugin')
			})
		}
	}

	const serialize = (msg: WAMessage): SerializedMessage => serializeMessage(serializerContext, msg)

	type RegisteredMessageListener = {
		listener: (msg: SerializedMessage) => void | Promise<void>
		includeSelf: boolean
		includeStatus: boolean
		notifyOnly: boolean
	}
	const messageListeners = new Set<RegisteredMessageListener>()

	const dispatchInboundMessage = async (raw: WAMessage, isNotify: boolean): Promise<void> => {
		if (inspector && !(await inspector.evaluateInbound(raw))) {
			return
		}

		const serialized = await resolveMessageSenderPn(serializerContext, serialize(raw))

		if (isNotify && routerOption !== false && router.hasRoutes) {
			const startedAt = Date.now()
			void router
				.dispatch(serializerContext, raw)
				.then(handled => {
					if (handled) {
						telemetry?.recordCommandLatency(Date.now() - startedAt)
					}
				})
				.catch(err => {
					telemetry?.recordError()
					resolvedConfig.logger.error({ err, messageId: serialized.id }, 'Unhandled error in WiersectRouter')
				})
		}

		if (isNotify && webhook && !raw.key.fromMe) {
			const summary = {
				id: serialized.id,
				chat: serialized.chat,
				sender: serialized.sender,
				senderPn: serialized.senderPn,
				pushName: serialized.pushName,
				isGroup: serialized.isGroup,
				type: serialized.type,
				text: serialized.text,
				button: serialized.button,
				timestamp: serialized.timestamp
			}
			void webhook.emitEvent(serialized.button ? 'button.clicked' : 'message.received', summary).catch(() => {})
		}

		for (const entry of [...messageListeners]) {
			if (entry.notifyOnly && !isNotify) {
				continue
			}

			if (!entry.includeSelf && raw.key.fromMe) {
				continue
			}

			if (!entry.includeStatus && serialized.isStatus) {
				continue
			}

			void Promise.resolve()
				.then(() => entry.listener(serialized))
				.catch(err => {
					telemetry?.recordError()
					resolvedConfig.logger.error({ err, messageId: serialized.id }, 'Unhandled error in onMessage listener')
				})
		}
	}

	const onInboundMessages = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
		const isNotify = type === 'notify'
		const hasRouterWork = isNotify && routerOption !== false && router.hasRoutes
		const hasWebhookWork = isNotify && Boolean(webhook)
		const hasListenerWork = Array.from(messageListeners).some(l => !l.notifyOnly || isNotify)
		if (!hasRouterWork && !hasWebhookWork && !hasListenerWork) {
			return
		}

		for (const raw of messages) {
			if (!raw.message) {
				continue
			}

			if (dedup && raw.key.id) {
				const dedupKey = `${raw.key.remoteJid ?? ''}:${raw.key.fromMe ? 1 : 0}:${raw.key.id}`
				if (!dedup.checkAndMark(dedupKey)) {
					continue
				}
			}

			void dispatchInboundMessage(raw, isNotify).catch(err => {
				telemetry?.recordError()
				resolvedConfig.logger.error({ err, messageId: raw.key.id }, 'Unhandled error in inbound message dispatcher')
			})
		}
	}

	sock.ev.on('messages.upsert', onInboundMessages)

	const onMessage = (
		listener: (msg: SerializedMessage) => void | Promise<void>,
		opts: OnMessageOptions = {}
	): (() => void) => {
		const entry: RegisteredMessageListener = {
			listener,
			includeSelf: opts.includeSelf ?? false,
			includeStatus: opts.includeStatus ?? false,
			notifyOnly: opts.notifyOnly ?? true
		}

		messageListeners.add(entry)
		return () => {
			messageListeners.delete(entry)
		}
	}

	const sendAlbum = (jid: string, items: AlbumItemInput[], options?: SendAlbumOptions) =>
		sendAlbumMessage({ sendMessage: queuedSendMessage }, jid, items, options)

	const sendStatusMention = (targetJids: string[], content: AnyMessageContent, options?: StatusMentionOptions) =>
		sendStatusMentionMessage(
			{
				authState: sock.authState,
				groupMetadata: effectiveGroupMetadata,
				signalRepository: sock.signalRepository,
				sendMessage: queuedSendMessage,
				relayMessage: sock.relayMessage
			},
			targetJids,
			content,
			options
		)

	const sendPoll = (
		jid: string,
		name: string,
		values: string[],
		opts?: Omit<PollMessageOptions, 'name' | 'values'> & MiscMessageGenerationOptions
	) => {
		const {
			selectableCount,
			contentType,
			optionImageHashes,
			messageSecret,
			toAnnouncementGroup,
			...generationOptions
		} = opts ?? {}
		return queuedSendMessage(
			jid,
			{
				poll: {
					name,
					values,
					selectableCount: selectableCount ?? 1,
					...(contentType ? { contentType } : {}),
					...(optionImageHashes ? { optionImageHashes } : {}),
					...(messageSecret ? { messageSecret } : {}),
					...(toAnnouncementGroup !== undefined ? { toAnnouncementGroup } : {})
				}
			},
			generationOptions
		)
	}

	const reply = (msg: WAMessage, content: string | AnyMessageContent, options?: MiscMessageGenerationOptions) =>
		serialize(msg).reply(content, options)

	const react = (msgOrKey: WAMessage | WAMessageKey, emoji: string) => {
		const { key, jid } = extractTargetKey(msgOrKey)
		return queuedSendMessage(jid, { react: { text: emoji, key } })
	}

	const editMessage = (msgOrKey: WAMessage | WAMessageKey, text: string, options?: MiscMessageGenerationOptions) => {
		const { key, jid } = extractTargetKey(msgOrKey)
		return queuedSendMessage(jid, { text, edit: key }, options)
	}

	const deleteMessage = (msgOrKey: WAMessage | WAMessageKey) => {
		const { key, jid } = extractTargetKey(msgOrKey)
		return queuedSendMessage(jid, { delete: key })
	}

	const pinMessage = (msgOrKey: WAMessage | WAMessageKey, time: 86400 | 604800 | 2592000 = 86400) => {
		const { key, jid } = extractTargetKey(msgOrKey)
		return queuedSendMessage(jid, { pin: key, type: proto.PinInChat.Type.PIN_FOR_ALL, time })
	}

	const unpinMessage = (msgOrKey: WAMessage | WAMessageKey) => {
		const { key, jid } = extractTargetKey(msgOrKey)
		return queuedSendMessage(jid, { pin: key, type: proto.PinInChat.Type.UNPIN_FOR_ALL })
	}

	const broadcast = (jids: string[], content: AnyMessageContent, options?: BroadcastOptions) =>
		scheduler.broadcast(jids, content, options)

	const customPairing = (phoneNumber: string, customCode?: string, options?: CustomPairingCodeOptions) =>
		requestCustomPairingCode(sock, phoneNumber, customCode, options)

	const activeCollectors = new Set<WiersectMessageCollector>()
	const activeWaiterAborts = new Set<() => void>()

	const withCloseSignal = <T>(
		userSignal: AbortSignal | undefined,
		run: (signal: AbortSignal) => Promise<T>
	): Promise<T> => {
		const ctrl = new AbortController()
		const abortNow = () => {
			if (!ctrl.signal.aborted) {
				ctrl.abort()
			}
		}

		if (closed || userSignal?.aborted) {
			abortNow()
			return run(ctrl.signal)
		}

		activeWaiterAborts.add(abortNow)
		userSignal?.addEventListener('abort', abortNow, { once: true })
		return run(ctrl.signal).finally(() => {
			activeWaiterAborts.delete(abortNow)
			userSignal?.removeEventListener('abort', abortNow)
		})
	}

	const createCollector = (jid: string, options?: MessageCollectorOptions) => {
		const collector = createMessageCollector(sock.ev, jid, options)
		if (closed) {
			collector.stop('client_closed')
			return collector
		}

		activeCollectors.add(collector)
		collector.once('end', () => {
			activeCollectors.delete(collector)
		})
		return collector
	}

	const waitNextMessage = (jid: string, options?: AwaitMessageOptions) =>
		withCloseSignal(options?.signal, signal => awaitMessage(sock.ev, jid, { ...options, signal }))

	const waitNextButton = (jid: string, options?: AwaitButtonOptions) =>
		withCloseSignal(options?.signal, signal => awaitButton(sock.ev, jid, { ...options, signal }))

	const waitNextPollVote = (pollKeyOrMsg: WAMessageKey | WAMessage, options?: AwaitPollVoteOptions) =>
		withCloseSignal(options?.signal, signal => awaitPollVote(sock.ev, pollKeyOrMsg, { ...options, signal }))

	const coordinators: WiersectCoordinators = createWiersectCoordinators({
		...sock,
		sendMessage: queuedSendMessage,
		rejectCall: effectiveRejectCall,
		readMessages: effectiveReadMessages,
		groupParticipantsUpdate: effectiveGroupParticipantsUpdate,
		groupMetadata: effectiveGroupMetadata,
		sendPresenceUpdate: effectiveSendPresenceUpdate,
		relayMessage: effectiveRelayMessage,
		waUploadToServer: effectiveWaUploadToServer,
		sendAlbum,
		sendSticker,
		sendStatusMention,
		sendPoll,
		reply,
		react,
		editMessage,
		deleteMessage,
		pinMessage,
		unpinMessage,
		broadcast
	})

	const { creds } = sock.authState

	const mcp: WiersectMcpServer | undefined = !mcpOption
		? undefined
		: mcpOption instanceof WiersectMcpServer
			? mcpOption
			: createWiersectMcpServer(
					{
						get status() {
							return sock.getStatus()
						},
						get user() {
							return creds.me
						},
						telemetry,
						inspector,
						sendQueue,
						store: store as {
							searchMessages?: (
								query: string,
								opts?: { chatJid?: string; limit?: number }
							) => WAMessage[] | Promise<WAMessage[]>
							getChatHistory?: (jid: string, limit?: number) => WAMessage[] | Promise<WAMessage[]>
						},
						sendMessage: queuedSendMessage,
						sendPoll,
						react,
						groupParticipantsUpdate: effectiveGroupParticipantsUpdate
					},
					mcpOption === true ? {} : mcpOption
				)

	if (mcp && sentinelx?.exposeMcpTools) {
		registerSentinelXMcpTools(mcp, sentinelx, queuedSendMessage)
	}

	const bridge: WiersectHttpBridge | undefined = bridgeOption
		? createWiersectBridge(
				{
					...serializerContext,
					ev: sock.ev,
					telemetry,
					inspector,
					mcp,
					outbox,
					sendQueue,
					get status() {
						return sock.getStatus()
					},
					get user() {
						return creds.me
					}
				},
				bridgeOption
			)
		: undefined

	sock.registerSocketEndHandler(async () => {
		closed = true
		sock.ev.off('messages.upsert', onInboundMessages)
		messageListeners.clear()
		unbindStore?.()
		unbindTelemetry?.()
		unbindInspector?.()
		unbindWebhookEvents?.()
		store?.stopAutoSave?.()
		scheduler.stopAll()
		sendQueue.clear('Client closed')

		for (const collector of [...activeCollectors]) {
			collector.stop('client_closed')
		}

		activeCollectors.clear()

		for (const abortWaiter of [...activeWaiterAborts]) {
			abortWaiter()
		}

		activeWaiterAborts.clear()

		const teardowns = Array.from(pluginTeardowns.values())
		pluginTeardowns.clear()
		registeredPlugins.clear()

		await Promise.allSettled([
			Promise.resolve().then(() => store?.close?.()),
			Promise.resolve().then(() => outbox?.close()),
			Promise.resolve().then(() => mcp?.stopHttp()),
			Promise.resolve().then(() => bridge?.stop()),
			...teardowns.map(teardown => Promise.resolve().then(() => teardown()))
		])
	})

	const client = Object.defineProperties(
		{
			...sock,
			sendMessage: queuedSendMessage,
			rejectCall: effectiveRejectCall,
			readMessages: effectiveReadMessages,
			groupParticipantsUpdate: effectiveGroupParticipantsUpdate,
			groupMetadata: effectiveGroupMetadata,
			sendPresenceUpdate: effectiveSendPresenceUpdate,
			relayMessage: effectiveRelayMessage,
			waUploadToServer: effectiveWaUploadToServer,
			store,
			sendQueue,
			router,
			stage,
			telemetry,
			scheduler,
			webhook,
			bridge,
			inspector,
			outbox,
			dedup,
			mcp,
			sentinelx,
			coordinators,
			messages: coordinators.messages,
			groups: coordinators.groups,
			newsletters: coordinators.newsletters,
			communities: coordinators.communities,
			profile: coordinators.profile,
			privacy: coordinators.privacy,
			presence: coordinators.presence,
			statusCoordinator: coordinators.status,
			business: coordinators.business,
			register,
			unregister,
			sendDurable,
			broadcast,
			serialize,
			onMessage,
			sendAlbum,
			sendSticker,
			sendStatusMention,
			sendPoll,
			reply,
			react,
			editMessage,
			deleteMessage,
			pinMessage,
			unpinMessage,
			requestCustomPairingCode: customPairing,
			createCollector,
			awaitMessage: waitNextMessage,
			awaitButton: waitNextButton,
			awaitPollVote: waitNextPollVote
		},
		{
			user: {
				get: () => creds.me,
				enumerable: true,
				configurable: true
			},
			status: {
				get: sock.getStatus,
				enumerable: true,
				configurable: true
			}
		}
	) as typeof sock & {
		readonly status: SocketStatus
		readonly store: WiersectStoreContract | undefined
		readonly sendQueue: WiersectSendQueue
		readonly router: WiersectRouter
		readonly stage: WiersectStage | undefined
		readonly telemetry: WiersectTelemetry | undefined
		readonly scheduler: WiersectScheduler
		readonly webhook: WiersectWebhookDispatcher | undefined
		readonly bridge: WiersectHttpBridge | undefined
		readonly inspector: WiersectInspector | undefined
		readonly outbox: WiersectDurableOutbox | undefined
		readonly dedup: WiersectDedupGuard | undefined
		readonly mcp: WiersectMcpServer | undefined
		readonly sentinelx: WiersectSentinelXClient | undefined
		readonly coordinators: WiersectCoordinators
		readonly messages: WiersectCoordinators['messages']
		readonly groups: WiersectCoordinators['groups']
		readonly newsletters: WiersectCoordinators['newsletters']
		readonly communities: WiersectCoordinators['communities']
		readonly profile: WiersectCoordinators['profile']
		readonly privacy: WiersectCoordinators['privacy']
		readonly presence: WiersectCoordinators['presence']
		readonly statusCoordinator: WiersectCoordinators['status']
		readonly business: WiersectCoordinators['business']
		register: typeof register
		unregister: typeof unregister
		sendDurable: typeof sendDurable
		broadcast: typeof broadcast
		serialize: typeof serialize
		onMessage: typeof onMessage
		sendAlbum: typeof sendAlbum
		sendSticker: typeof sendSticker
		sendStatusMention: typeof sendStatusMention
		sendPoll: typeof sendPoll
		reply: typeof reply
		react: typeof react
		editMessage: typeof editMessage
		deleteMessage: typeof deleteMessage
		pinMessage: typeof pinMessage
		unpinMessage: typeof unpinMessage
		requestCustomPairingCode: typeof customPairing
		createCollector: typeof createCollector
		awaitMessage: typeof waitNextMessage
		awaitButton: typeof waitNextButton
		awaitPollVote: typeof waitNextPollVote
	}

	if (hasManagedReconnect && baseSocketConfig.autoConnect !== false) {
		void client.connect().catch(err => {
			resolvedConfig.logger.debug({ err }, 'autoReconnect initial connect ended')
		})
	}

	return client
}

export type WiersectClient = ReturnType<typeof createWiersectClient>

export type ConnectedWiersectClient = WiersectClient & {
	/** Closes any managed session handle (e.g. SQLite WAL database, Redis socket, or encrypted Vault flush) */
	closeSession: () => Promise<void>
	/** Active session backend metadata if managed by `connectWiersect` */
	readonly sessionBackend: WiersectAuthHandle['backend'] | 'custom'
}

const fetchAutoVersionSafe = async (
	option: boolean | { timeoutMs?: number; sourceUrl?: string },
	logger?: WiersectClientConfig['logger']
) => {
	const timeoutMs = typeof option === 'object' ? (option.timeoutMs ?? 4_000) : 4_000
	const sourceUrl = typeof option === 'object' ? option.sourceUrl : undefined
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), timeoutMs)
	timer.unref?.()
	try {
		const res = await fetchLatestWiersectVersion({ signal: controller.signal, sourceUrl })
		return res.version
	} catch (err) {
		logger?.debug({ err }, 'autoFetchVersion failed; falling back to bundled WA Web version')
		return undefined
	} finally {
		clearTimeout(timer)
	}
}

const attachAutoPairing = (
	client: WiersectClient,
	pairing: WiersectAutoPairingConfig,
	logger?: WiersectClientConfig['logger']
): (() => void) => {
	let requestedForCycle = false
	let active = true
	let delayTimer: NodeJS.Timeout | undefined

	const clearTimer = () => {
		if (delayTimer) {
			clearTimeout(delayTimer)
			delayTimer = undefined
		}
	}

	const isRegistered = () =>
		Boolean(client.authState.creds.me?.id && (client.authState.creds.registered || client.authState.creds.account))

	const detach = () => {
		if (!active) {
			return
		}

		active = false
		clearTimer()
		client.ev.off('connection.update', onConnectionUpdate)
	}

	const onConnectionUpdate = (update: BaileysEventMap['connection.update']) => {
		if (!active) {
			return
		}

		if (update.connection === 'open' || isRegistered()) {
			detach()
			return
		}

		if (update.connection === 'connecting' || update.connection === 'close') {
			requestedForCycle = false
			clearTimer()
			return
		}

		if (!update.qr || requestedForCycle) {
			return
		}

		requestedForCycle = true
		const waitMs = Math.max(0, pairing.delayMs ?? 1500)
		clearTimer()
		delayTimer = setTimeout(() => {
			delayTimer = undefined
			if (!active || isRegistered()) {
				return
			}

			void client
				.requestCustomPairingCode(pairing.phoneNumber, pairing.customCode, {
					padRandom: pairing.padRandom,
					printBanner: pairing.printBanner ?? true,
					useColor: pairing.useColor
				})
				.then(async result => {
					if (active && pairing.onCode) {
						await pairing.onCode(result)
					}
				})
				.catch(err => {
					requestedForCycle = false
					logger?.warn({ err }, 'Automatic pairing code request failed')
				})
		}, waitMs)
		delayTimer.unref?.()
	}

	client.ev.on('connection.update', onConnectionUpdate)
	return detach
}

/**
 * High-level async one-liner to initialize auth state (`:memory:`, `redis://`, AES-256-GCM `.vault`,
 * single-file SQLite `.db`, or multi-file folder), optionally open a `WiersectSqliteStore` or
 * `WiersectRedisStore`, auto-wire `creds.update -> saveCreds`, and launch a `WiersectClient`.
 */
export const connectWiersect = async (config: WiersectConnectConfig = {}): Promise<ConnectedWiersectClient> => {
	const { session, auth: directAuth, store: storeOption, autoFetchVersion, pairing, ...clientOptions } = config

	if (pairing) {
		normalizePhoneNumber(pairing.phoneNumber)
		if (pairing.customCode !== undefined) {
			normalizeCustomPairingCode(pairing.customCode, { padRandom: pairing.padRandom })
		}
	}

	let authHandle: WiersectAuthHandle | undefined
	let createdStore: WiersectStoreContract | undefined
	try {
		let authState: AuthenticationState
		let sessionBackend: ConnectedWiersectClient['sessionBackend'] = 'custom'

		if (directAuth) {
			authState = directAuth
		} else {
			authHandle = await useWiersectAuthState(session ?? './wiersect-session')
			authState = authHandle.state
			sessionBackend = authHandle.backend
		}

		// Clean up dirty half-paired credentials (e.g. disconnected after requestPairingCode before pair-success)
		if (authState.creds.me && !authState.creds.registered && !authState.creds.account) {
			clientOptions.logger?.warn(
				{ staleMe: authState.creds.me.id },
				'Detected incomplete half-paired session credentials; resetting pre-registration state to prevent 401 loggedOut'
			)
			authState.creds.me = undefined
			authState.creds.pairingCode = undefined
			await authHandle?.saveCreds()
		}

		const resolvedVersion =
			!clientOptions.version && autoFetchVersion
				? await fetchAutoVersionSafe(autoFetchVersion, clientOptions.logger)
				: clientOptions.version

		let resolvedStoreOption: WiersectClientConfig['store']
		if (typeof storeOption === 'string') {
			if (/^rediss?:\/\//i.test(storeOption)) {
				createdStore = createWiersectRedisStore({ url: storeOption })
				resolvedStoreOption = createdStore
			} else if (SQLITE_EXTS.has(extname(storeOption).toLowerCase())) {
				createdStore = await createWiersectSqliteStore({ dbPath: storeOption })
				resolvedStoreOption = createdStore
			} else {
				createdStore = createWiersectStore({ filePath: storeOption })
				resolvedStoreOption = createdStore
			}
		} else if (
			typeof storeOption === 'object' &&
			storeOption !== null &&
			'sqlitePath' in storeOption &&
			typeof storeOption.sqlitePath === 'string'
		) {
			createdStore = await createWiersectSqliteStore({
				dbPath: storeOption.sqlitePath,
				maxMessagesPerChat: storeOption.maxMessagesPerChat
			})
			resolvedStoreOption = createdStore
		} else {
			resolvedStoreOption = storeOption
		}

		const effectiveAutoReconnect =
			config.autoConnect !== false && !config.reconnect && config.autoReconnect === undefined
				? true
				: clientOptions.autoReconnect

		const client = createWiersectClient({
			...clientOptions,
			...(resolvedVersion ? { version: resolvedVersion } : {}),
			...(effectiveAutoReconnect !== undefined ? { autoReconnect: effectiveAutoReconnect } : {}),
			auth: authState,
			store: resolvedStoreOption
		})

		const managedAuth = authHandle
		let saveChain: Promise<void> = Promise.resolve()
		let closeSessionPromise: Promise<void> | undefined

		const onCredsUpdate = managedAuth
			? () => {
					if (closeSessionPromise) {
						return
					}

					saveChain = saveChain
						.then(() => {
							if (closeSessionPromise) {
								return
							}

							return managedAuth.saveCreds()
						})
						.catch(err => {
							clientOptions.logger?.warn({ err }, 'Failed to persist updated creds')
						})
				}
			: undefined

		const detachAutoPairing =
			pairing && !(authState.creds.me?.id && (authState.creds.registered || authState.creds.account))
				? attachAutoPairing(client, pairing, clientOptions.logger)
				: undefined

		const closeSession = (): Promise<void> => {
			if (!closeSessionPromise) {
				closeSessionPromise = (async () => {
					detachAutoPairing?.()
					if (onCredsUpdate) {
						client.ev.off('creds.update', onCredsUpdate)
					}

					await saveChain
					await managedAuth?.close()
				})()
			}

			return closeSessionPromise
		}

		if (onCredsUpdate) {
			client.ev.on('creds.update', onCredsUpdate)
		}

		client.registerSocketEndHandler(async () => {
			detachAutoPairing?.()
			await closeSession().catch(() => {})
		})

		return Object.assign(client, {
			closeSession,
			sessionBackend
		})
	} catch (error) {
		await Promise.allSettled([
			Promise.resolve().then(() => createdStore?.close?.()),
			Promise.resolve().then(() => authHandle?.close())
		])
		throw error
	}
}

export const createWiersectSocket = createWiersectClient

export default createWiersectClient
