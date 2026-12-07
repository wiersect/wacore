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
	type MessageCollectorOptions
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
import { type CustomPairingCodeOptions, requestCustomPairingCode } from '../Pairing'
import type { PluginTeardown, WiersectPlugin } from '../Plugins'
import { type WiersectQueueOptions, WiersectSendQueue } from '../Queue'
import { createWiersectRedisStore } from '../Redis'
import { createWiersectRouter, WiersectRouter, type WiersectRouterOptions } from '../Router'
import type { WiersectStage } from '../Scenes'
import { type BroadcastOptions, createWiersectScheduler, type WiersectScheduler } from '../Scheduler'
import { type SerializedMessage, serializeMessage, type SerializerSocketContext } from '../Serializer'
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
	MiscMessageGenerationOptions,
	ParticipantAction,
	PollMessageOptions,
	SocketStatus,
	UserFacingSocketConfig,
	WAMessage,
	WAMessageKey,
	WAPresence
} from '../Types'
import { delay } from '../Utils/generics'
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
	sendPresenceUpdate?: (type: WAPresence, toJid?: string) => Promise<void>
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
	/** Optional offline transport interceptors used by `@wiersect/wacore/testing` */
	offlineTransport?: OfflineTransportOverrides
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

	if (stage) {
		router.use(stage.middleware())
	}

	const shouldUseSmartReconnect = Boolean(autoReconnect)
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
		...(shouldUseSmartReconnect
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
	const effectiveSendPresenceUpdate = offlineTransport?.sendPresenceUpdate ?? sock.sendPresenceUpdate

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
		sendMessage: queuedSendMessage,
		readMessages: effectiveReadMessages,
		updateMediaMessage: sock.updateMediaMessage,
		logger: resolvedConfig.logger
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

	const unbindRouter =
		routerOption !== false
			? router.bind({
					...serializerContext,
					ev: sock.ev
				})
			: undefined

	const unbindWebhook = webhook?.bind({
		...serializerContext,
		ev: sock.ev
	})

	const pluginTeardowns: PluginTeardown[] = []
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
		rejectCall: effectiveRejectCall,
		groupParticipantsUpdate: effectiveGroupParticipantsUpdate,
		groupMetadata: sock.groupMetadata,
		sendSticker,
		store
	}

	const register = async (plugin: WiersectPlugin): Promise<void> => {
		if (registeredPlugins.has(plugin.name)) {
			return
		}

		registeredPlugins.add(plugin.name)
		const teardown = await plugin.setup(pluginHost)
		if (typeof teardown === 'function') {
			pluginTeardowns.push(teardown)
		}
	}

	if (initialPlugins?.length) {
		for (const plugin of initialPlugins) {
			void register(plugin).catch(err => {
				resolvedConfig.logger.error({ err, plugin: plugin.name }, 'Failed to register initial plugin')
			})
		}
	}

	const serialize = (msg: WAMessage): SerializedMessage => serializeMessage(serializerContext, msg)

	const onMessage = (
		listener: (msg: SerializedMessage) => void | Promise<void>,
		opts: OnMessageOptions = {}
	): (() => void) => {
		const includeSelf = opts.includeSelf ?? false
		const includeStatus = opts.includeStatus ?? false
		const notifyOnly = opts.notifyOnly ?? true

		const handler = ({ messages, type }: { messages: WAMessage[]; type: string }) => {
			if (notifyOnly && type !== 'notify') {
				return
			}

			for (const raw of messages) {
				if (!raw.message) {
					continue
				}

				if (!includeSelf && raw.key.fromMe) {
					continue
				}

				if (dedup && raw.key.id && !dedup.checkAndMark(raw.key.id)) {
					continue
				}

				const serialized = serialize(raw)
				if (!includeStatus && serialized.isStatus) {
					continue
				}

				void (async () => {
					if (inspector && !(await inspector.evaluateInbound(raw))) {
						return
					}

					await listener(serialized)
				})().catch(err => {
					telemetry?.recordError()
					resolvedConfig.logger.error({ err, messageId: serialized.id }, 'Unhandled error in onMessage listener')
				})
			}
		}

		sock.ev.on('messages.upsert', handler)
		return () => {
			sock.ev.off('messages.upsert', handler)
		}
	}

	const sendAlbum = (jid: string, items: AlbumItemInput[], options?: SendAlbumOptions) =>
		sendAlbumMessage({ sendMessage: queuedSendMessage }, jid, items, options)

	const sendStatusMention = (targetJids: string[], content: AnyMessageContent, options?: StatusMentionOptions) =>
		sendStatusMentionMessage(
			{
				authState: sock.authState,
				groupMetadata: sock.groupMetadata,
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

	const createCollector = (jid: string, options?: MessageCollectorOptions) =>
		createMessageCollector(sock.ev, jid, options)

	const waitNextMessage = (jid: string, options?: AwaitMessageOptions) => awaitMessage(sock.ev, jid, options)

	const waitNextButton = (jid: string, options?: AwaitButtonOptions) => awaitButton(sock.ev, jid, options)

	const waitNextPollVote = (pollKeyOrMsg: WAMessageKey | WAMessage, options?: AwaitPollVoteOptions) =>
		awaitPollVote(sock.ev, pollKeyOrMsg, options)

	const coordinators: WiersectCoordinators = createWiersectCoordinators({
		...sock,
		sendMessage: queuedSendMessage,
		rejectCall: effectiveRejectCall,
		readMessages: effectiveReadMessages,
		groupParticipantsUpdate: effectiveGroupParticipantsUpdate,
		sendPresenceUpdate: effectiveSendPresenceUpdate,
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

	sock.registerSocketEndHandler(() => {
		unbindStore?.()
		unbindTelemetry?.()
		unbindInspector?.()
		unbindRouter?.()
		unbindWebhook?.()
		store?.stopAutoSave?.()
		store?.close?.()
		scheduler.stopAll()
		sendQueue.clear('Client closed')
		void outbox?.close().catch(() => {})
		void mcp?.stopHttp().catch(() => {})
		void bridge?.stop().catch(() => {})
		for (const teardown of pluginTeardowns.splice(0, pluginTeardowns.length)) {
			void Promise.resolve(teardown()).catch(() => {})
		}
	})

	const client = Object.defineProperties(
		{
			...sock,
			sendMessage: queuedSendMessage,
			rejectCall: effectiveRejectCall,
			readMessages: effectiveReadMessages,
			groupParticipantsUpdate: effectiveGroupParticipantsUpdate,
			sendPresenceUpdate: effectiveSendPresenceUpdate,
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

	if (shouldUseSmartReconnect && baseSocketConfig.autoConnect !== false) {
		queueMicrotask(() => {
			void client.connect().catch(err => {
				resolvedConfig.logger.debug({ err }, 'autoReconnect initial connect ended')
			})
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

/**
 * High-level async one-liner to initialize auth state (`:memory:`, `redis://`, AES-256-GCM `.vault`,
 * single-file SQLite `.db`, or multi-file folder), optionally open a `WiersectSqliteStore` or
 * `WiersectRedisStore`, auto-wire `creds.update -> saveCreds`, and launch a `WiersectClient`.
 */
export const connectWiersect = async (config: WiersectConnectConfig = {}): Promise<ConnectedWiersectClient> => {
	const { session, auth: directAuth, store: storeOption, ...clientOptions } = config

	let authHandle: WiersectAuthHandle | undefined
	let authState: AuthenticationState
	let sessionBackend: ConnectedWiersectClient['sessionBackend'] = 'custom'

	if (directAuth) {
		authState = directAuth
	} else {
		authHandle = await useWiersectAuthState(session ?? './wiersect-session')
		authState = authHandle.state
		sessionBackend = authHandle.backend
	}

	let resolvedStoreOption: WiersectClientConfig['store']
	if (typeof storeOption === 'string') {
		if (/^rediss?:\/\//i.test(storeOption)) {
			resolvedStoreOption = createWiersectRedisStore({ url: storeOption })
		} else if (SQLITE_EXTS.has(extname(storeOption).toLowerCase())) {
			resolvedStoreOption = await createWiersectSqliteStore({ dbPath: storeOption })
		} else {
			resolvedStoreOption = createWiersectStore({ filePath: storeOption })
		}
	} else if (
		typeof storeOption === 'object' &&
		storeOption !== null &&
		'sqlitePath' in storeOption &&
		typeof storeOption.sqlitePath === 'string'
	) {
		resolvedStoreOption = await createWiersectSqliteStore({
			dbPath: storeOption.sqlitePath,
			maxMessagesPerChat: storeOption.maxMessagesPerChat
		})
	} else {
		resolvedStoreOption = storeOption
	}

	const client = createWiersectClient({
		...clientOptions,
		auth: authState,
		store: resolvedStoreOption
	})

	let sessionClosed = false
	const closeSession = async (): Promise<void> => {
		if (sessionClosed) {
			return
		}

		sessionClosed = true
		if (onCredsUpdate) {
			client.ev.off('creds.update', onCredsUpdate)
		}

		await authHandle?.close()
	}

	const managedAuth = authHandle
	const onCredsUpdate = managedAuth
		? () => {
				void managedAuth.saveCreds().catch(() => {})
			}
		: undefined

	if (onCredsUpdate) {
		client.ev.on('creds.update', onCredsUpdate)
	}

	client.registerSocketEndHandler(() => {
		void closeSession().catch(() => {})
	})

	return Object.assign(client, {
		closeSession,
		sessionBackend
	})
}

export const createWiersectSocket = createWiersectClient

export default createWiersectClient
