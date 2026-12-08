import { proto } from 'protococktail'
import type { StickerConversionOptions } from '../Media/sticker'
import type { RouterMiddleware, WiersectRouter } from '../Router'
import { extractMessageText, serializeMessage, type SerializerSocketContext } from '../Serializer'
import type {
	BaileysEventEmitter,
	BaileysEventMap,
	GroupMetadata,
	MiscMessageGenerationOptions,
	ParticipantAction,
	WACallEvent,
	WAMessage,
	WAMessageKey
} from '../Types'
import { areJidsSameUser, jidDecode, jidNormalizedUser } from '../WABinary'

export type PluginHostClient = SerializerSocketContext & {
	ev: Pick<BaileysEventEmitter, 'on' | 'off'>
	router?: WiersectRouter
	rejectCall?: (callId: string, callFrom: string) => Promise<void>
	readMessages?: (keys: WAMessageKey[]) => Promise<void>
	groupParticipantsUpdate?: (jid: string, participants: string[], action: ParticipantAction) => Promise<unknown>
	groupMetadata?: (jid: string) => Promise<GroupMetadata>
	sendSticker?: (
		jid: string,
		input: Buffer | { url: string | URL },
		metadata?: StickerConversionOptions,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	store?: {
		loadMessage?: (jid: string, id: string) => WAMessage | undefined
		getMessage?: (key: WAMessageKey) => Promise<proto.IMessage | undefined>
		cachedGroupMetadata?: (jid: string) => Promise<GroupMetadata | undefined>
	}
}

export type PluginTeardown = () => void | Promise<void>

export type WiersectPlugin<TClient extends PluginHostClient = PluginHostClient> = {
	name: string
	version?: string
	setup: (client: TClient) => PluginTeardown | void | Promise<PluginTeardown | void>
}

/**
 * Helper to define a strongly-typed, reusable `@wiersect/wacore` plugin with lifecycle teardown.
 */
export const defineWiersectPlugin = <TClient extends PluginHostClient = PluginHostClient>(
	plugin: WiersectPlugin<TClient>
): WiersectPlugin<TClient> => plugin

export type AntiCallPluginOptions = {
	/** Allow video calls while blocking audio calls (default: false -> reject all calls) */
	allowVideo?: boolean
	/** Caller JIDs exempt from automatic rejection */
	whitelist?: string[]
	/** Optional automatic polite notice sent to the caller after rejecting */
	replyMessage?: string
	/** Optional callback invoked whenever a call is automatically rejected */
	onReject?: (call: WACallEvent) => void | Promise<void>
}

/**
 * Built-in plugin that automatically rejects incoming WhatsApp calls (`status === 'offer'`)
 * with optional caller whitelist and auto-reply notice.
 */
export const antiCallPlugin = (options: AntiCallPluginOptions = {}): WiersectPlugin => {
	const whitelist = options.whitelist ?? []

	return defineWiersectPlugin({
		name: 'wiersect:anti-call',
		version: '2.0.0',
		setup: client => {
			const onCall = (calls: BaileysEventMap['call']) => {
				for (const call of calls) {
					if (call.status !== 'offer') {
						continue
					}

					if (options.allowVideo && call.isVideo) {
						continue
					}

					const isWhitelisted = whitelist.some(
						allowed =>
							areJidsSameUser(allowed, call.from) || (call.callerPn ? areJidsSameUser(allowed, call.callerPn) : false)
					)
					if (isWhitelisted) {
						continue
					}

					void (async () => {
						await client.rejectCall?.(call.id, call.from)
						if (options.replyMessage && call.from) {
							await client.sendMessage(call.from, { text: options.replyMessage })
						}

						await options.onReject?.(call)
					})().catch(err => {
						client.logger?.warn({ err, callId: call.id }, 'antiCallPlugin failed to reject call')
					})
				}
			}

			client.ev.on('call', onCall)
			return () => {
				client.ev.off('call', onCall)
			}
		}
	})
}

export type ModerationAction = 'delete' | 'warn' | 'kick'
export type ModerationReason = 'group_link' | 'banned_pattern' | 'flood'

export type ModerationPluginOptions = {
	/** Block WhatsApp group & channel invite links in groups (default: true) */
	antiGroupLink?: boolean
	/** Additional forbidden keywords or RegExp patterns */
	bannedPatterns?: (string | RegExp)[]
	/** Max messages allowed per sender within `windowMs` before triggering flood guard (default: 0 = disabled) */
	maxMessagesInWindow?: number
	/** Sliding flood detection window in ms (default: 5_000) */
	windowMs?: number
	/** Sender JIDs exempt from moderation rules */
	whitelist?: string[]
	/** Enforcement action: `'delete'`, `'warn'`, or `'kick'` (default: `'delete'`) */
	action?: ModerationAction
	/** Warning text template sent on `'warn'` or `'kick'` */
	warnMessage?: string
	/** Optional callback invoked when a violation is detected */
	onViolation?: (info: { chat: string; sender: string; reason: ModerationReason; text: string }) => void | Promise<void>
}

const WHATSAPP_INVITE_REGEX =
	/(?:https?:\/\/)?(?:chat\.whatsapp\.com\/[A-Za-z0-9]{10,}|whatsapp\.com\/channel\/[A-Za-z0-9]{10,})/i

/**
 * Built-in Group Moderation Shield plugin: anti-group-link, banned keyword/regex filtering,
 * and sliding-window anti-flood protection with configurable delete/warn/kick actions.
 */
export const moderationPlugin = (options: ModerationPluginOptions = {}): WiersectPlugin => {
	const antiGroupLink = options.antiGroupLink !== false
	const bannedPatterns = options.bannedPatterns ?? []
	const maxMessagesInWindow = Math.max(0, options.maxMessagesInWindow ?? 0)
	const windowMs = Math.max(500, options.windowMs ?? 5_000)
	const whitelist = options.whitelist ?? []
	const action: ModerationAction = options.action ?? 'delete'
	const warnMessage = options.warnMessage ?? 'Message removed by group moderation shield.'

	return defineWiersectPlugin({
		name: 'wiersect:moderation',
		version: '2.0.0',
		setup: client => {
			const floodWindows = new Map<string, number[]>()

			const detectViolation = (chat: string, sender: string, text: string): ModerationReason | undefined => {
				if (antiGroupLink && WHATSAPP_INVITE_REGEX.test(text)) {
					return 'group_link'
				}

				for (const pattern of bannedPatterns) {
					if (typeof pattern === 'string') {
						if (text.toLowerCase().includes(pattern.toLowerCase())) {
							return 'banned_pattern'
						}
					} else {
						pattern.lastIndex = 0
						if (pattern.test(text)) {
							return 'banned_pattern'
						}
					}
				}

				if (maxMessagesInWindow > 0) {
					const now = Date.now()
					for (const [k, list] of floodWindows) {
						const recent = list.filter(ts => now - ts <= windowMs)
						if (recent.length === 0) {
							floodWindows.delete(k)
						} else if (recent.length !== list.length) {
							floodWindows.set(k, recent)
						}
					}

					const key = `${chat}::${sender}`
					const history = floodWindows.get(key) ?? []
					history.push(now)
					floodWindows.set(key, history)
					if (history.length > maxMessagesInWindow) {
						return 'flood'
					}
				}

				return undefined
			}

			const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
				if (type !== 'notify') {
					return
				}

				for (const raw of messages) {
					if (!raw.message || raw.key.fromMe) {
						continue
					}

					const m = serializeMessage(client, raw)
					if (!m.isGroup) {
						continue
					}

					const isWhitelisted = whitelist.some(
						allowed =>
							areJidsSameUser(allowed, m.sender) || (m.senderAlt ? areJidsSameUser(allowed, m.senderAlt) : false)
					)
					if (isWhitelisted) {
						continue
					}

					const reason = detectViolation(m.chat, m.sender, m.text)
					if (!reason) {
						continue
					}

					void (async () => {
						await m.delete().catch(() => {})
						if (action === 'warn') {
							await client.sendMessage(m.chat, {
								text: warnMessage,
								mentions: m.sender ? [m.sender] : []
							})
						} else if (action === 'kick' && m.sender) {
							if (options.warnMessage) {
								await client.sendMessage(m.chat, { text: warnMessage, mentions: [m.sender] }).catch(() => {})
							}

							await client.groupParticipantsUpdate?.(m.chat, [m.sender], 'remove')
						}

						await options.onViolation?.({
							chat: m.chat,
							sender: m.sender,
							reason,
							text: m.text
						})
					})().catch(err => {
						client.logger?.warn({ err, chat: m.chat, reason }, 'moderationPlugin enforcement error')
					})
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
				floodWindows.clear()
			}
		}
	})
}

export type AutoReadPluginOptions = {
	ignoreGroups?: boolean
	ignorePrivate?: boolean
	ignoreStatus?: boolean
}

/**
 * Built-in plugin that automatically sends read receipts for incoming live messages.
 */
export const autoReadPlugin = (options: AutoReadPluginOptions = {}): WiersectPlugin => {
	const ignoreGroups = options.ignoreGroups ?? false
	const ignorePrivate = options.ignorePrivate ?? false
	const ignoreStatus = options.ignoreStatus ?? true

	return defineWiersectPlugin({
		name: 'wiersect:auto-read',
		version: '2.0.0',
		setup: client => {
			const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
				if (type !== 'notify' || !client.readMessages) {
					return
				}

				const keysToRead: WAMessageKey[] = []
				for (const raw of messages) {
					if (!raw.message || raw.key.fromMe) {
						continue
					}

					const m = serializeMessage(client, raw)
					if (ignoreStatus && m.isStatus) {
						continue
					}

					if (ignoreGroups && m.isGroup) {
						continue
					}

					if (ignorePrivate && !m.isGroup && !m.isStatus && !m.isNewsletter) {
						continue
					}

					keysToRead.push(raw.key)
				}

				if (keysToRead.length > 0) {
					void client.readMessages(keysToRead).catch(() => {})
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
			}
		}
	})
}

export type WelcomePluginOptions = {
	/** Template sent when a user joins (`{user}`, `{group}`, `{action}`) */
	welcomeText?: string
	/** Template sent when a user leaves/is removed */
	goodbyeText?: string
	/** Optional template when a member is promoted to admin */
	promoteText?: string
	/** Optional template when an admin is demoted */
	demoteText?: string
}

const extractParticipantJid = (participant: unknown): string | undefined => {
	if (typeof participant === 'string') {
		return participant
	}

	if (participant && typeof participant === 'object') {
		const rec = participant as { phoneNumber?: string; id?: string }
		return rec.phoneNumber || rec.id
	}

	return undefined
}

const formatMentionTag = (jid: string): string => {
	const user = jidDecode(jid)?.user ?? jid.split('@')[0] ?? jid
	return `@${user}`
}

/**
 * Built-in group participant greeter plugin handling `add`, `remove`, `promote`, and `demote`
 * with automatic `@mention` tags and group subject resolution.
 */
export const welcomePlugin = (options: WelcomePluginOptions = {}): WiersectPlugin => {
	const welcomeText = options.welcomeText ?? 'Selamat datang {user} di *{group}*!'
	const goodbyeText = options.goodbyeText ?? 'Sampai jumpa {user}!'

	return defineWiersectPlugin({
		name: 'wiersect:welcome',
		version: '3.1.0',
		setup: client => {
			const onParticipants = (event: BaileysEventMap['group-participants.update']) => {
				const template =
					event.action === 'add'
						? welcomeText
						: event.action === 'remove'
							? goodbyeText
							: event.action === 'promote'
								? options.promoteText
								: event.action === 'demote'
									? options.demoteText
									: undefined

				if (!template) {
					return
				}

				const jids = event.participants
					.map(extractParticipantJid)
					.filter((j): j is string => typeof j === 'string' && j.length > 0)
				if (jids.length === 0) {
					return
				}

				void (async () => {
					const meta =
						(await client.store?.cachedGroupMetadata?.(event.id).catch(() => undefined)) ??
						(await client.groupMetadata?.(event.id).catch(() => undefined))
					const groupName = meta?.subject ?? event.id
					const userMentions = jids.map(formatMentionTag).join(', ')
					const text = template
						.replace(/\{user\}/g, () => userMentions)
						.replace(/\{group\}/g, () => groupName)
						.replace(/\{action\}/g, () => event.action)

					await client.sendMessage(event.id, { text, mentions: jids })
				})().catch(err => {
					client.logger?.warn({ err, group: event.id }, 'welcomePlugin send error')
				})
			}

			client.ev.on('group-participants.update', onParticipants)
			return () => {
				client.ev.off('group-participants.update', onParticipants)
			}
		}
	})
}

export type AntiDeletePluginOptions = {
	/** Destination JID receiving recovered deleted messages (defaults to original chat when `replyInChat: true`) */
	reportJid?: string
	/** Also post recovery notice directly in the same chat (default: `false` when `reportJid` is set, else `true`) */
	replyInChat?: boolean
	/** Also cache messages sent by self (`fromMe: true`). Default: `false` */
	includeSelf?: boolean
	/** Maximum recent messages cached internally when no external store is attached (default: `500`) */
	maxCacheEntries?: number
	/** Custom callback invoked whenever a revoked message is recovered */
	onRecover?: (info: {
		chat: string
		sender: string
		originalText: string
		original: WAMessage
	}) => void | Promise<void>
}

/**
 * Built-in Anti-Delete plugin that caches recent messages and recovers revoked (`REVOKE`) messages
 * from `client.store` or its bounded ring cache.
 */
export const antiDeletePlugin = (options: AntiDeletePluginOptions = {}): WiersectPlugin => {
	const maxCache = Math.max(50, options.maxCacheEntries ?? 500)
	const replyInChat = options.replyInChat ?? !options.reportJid

	return defineWiersectPlugin({
		name: 'wiersect:anti-delete',
		version: '3.1.0',
		setup: client => {
			const cache = new Map<string, WAMessage>()
			const cacheKey = (jid: string, id: string) => `${jidNormalizedUser(jid) || jid}::${id}`

			const remember = (msg: WAMessage) => {
				if (msg.key?.fromMe && options.includeSelf !== true) {
					return
				}

				const jid = msg.key?.remoteJid
				const id = msg.key?.id
				if (!jid || !id || msg.message?.protocolMessage) {
					return
				}

				const key = cacheKey(jid, id)
				cache.delete(key)
				cache.set(key, msg)
				while (cache.size > maxCache) {
					const oldest = cache.keys().next().value
					if (oldest === undefined) {
						break
					}

					cache.delete(oldest)
				}
			}

			const handleRevoke = async (revokedKey: WAMessageKey, fallbackChat: string, actor: string) => {
				const chat = revokedKey.remoteJid || fallbackChat
				const id = revokedKey.id
				if (!chat || !id) {
					return
				}

				const original =
					cache.get(cacheKey(chat, id)) ??
					client.store?.loadMessage?.(chat, id) ??
					(await client.store?.getMessage?.(revokedKey).then(m => (m ? { key: revokedKey, message: m } : undefined)))

				if (!original) {
					return
				}

				const originalText = extractMessageText(original.message) || '[Media / Non-Text Message]'
				const sender = original.key?.participant || original.key?.remoteJid || actor
				const deleter = actor || sender
				const notice = `*[Anti-Delete]* Pesan dihapus oleh ${formatMentionTag(deleter)}:\n> ${originalText}`

				const targets = new Set<string>()
				if (options.reportJid) {
					targets.add(options.reportJid)
				}

				if (replyInChat) {
					targets.add(chat)
				}

				for (const target of targets) {
					await client.sendMessage(target, { text: notice, mentions: deleter ? [deleter] : [] })
				}

				await options.onRecover?.({ chat, sender, originalText, original })
			}

			const onUpsert = ({ messages }: BaileysEventMap['messages.upsert']) => {
				for (const raw of messages) {
					const protocol = raw.message?.protocolMessage
					if (protocol?.type === proto.Message.ProtocolMessage.Type.REVOKE && protocol.key) {
						if (raw.key?.fromMe) {
							continue
						}

						const chat = raw.key?.remoteJid ?? ''
						const actor = raw.key?.participant || chat
						void handleRevoke(protocol.key, chat, actor).catch(() => {})
						continue
					}

					remember(raw)
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
				cache.clear()
			}
		}
	})
}

export type AntiViewOncePluginOptions = {
	/** Destination JID where View-Once captures are reported (defaults to same chat) */
	forwardJid?: string
	/** Callback triggered on every View-Once media message */
	onViewOnce?: (info: {
		chat: string
		sender: string
		type: string | undefined
		caption: string
	}) => void | Promise<void>
}

/**
 * Built-in Anti-View-Once monitor plugin detecting unwrapped `viewOnceMessage` / `viewOnceMessageV2` media.
 */
export const antiViewOncePlugin = (options: AntiViewOncePluginOptions = {}): WiersectPlugin => {
	return defineWiersectPlugin({
		name: 'wiersect:anti-view-once',
		version: '3.1.0',
		setup: client => {
			const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
				if (type !== 'notify') {
					return
				}

				for (const raw of messages) {
					if (!raw.message || raw.key.fromMe) {
						continue
					}

					const m = serializeMessage(client, raw)
					if (!m.isViewOnce) {
						continue
					}

					const dest = options.forwardJid ?? m.chat
					const label = m.type ?? 'media'
					const body = m.text ? `\nCaption: ${m.text}` : ''
					const notice = `*[Anti-View-Once]* Media (${label}) dari ${formatMentionTag(m.sender)}${body}`
					const mentions = m.sender ? [m.sender] : []
					void (async () => {
						let forwarded = false
						const mediaMsg =
							m.type === 'imageMessage'
								? m.content?.imageMessage
								: m.type === 'videoMessage'
									? m.content?.videoMessage
									: m.type === 'audioMessage'
										? m.content?.audioMessage
										: undefined

						if (mediaMsg && (mediaMsg.url || mediaMsg.directPath)) {
							try {
								const buf = await m.download()
								if (m.type === 'imageMessage') {
									await client.sendMessage(dest, { image: buf, caption: notice, mentions })
									forwarded = true
								} else if (m.type === 'videoMessage') {
									await client.sendMessage(dest, { video: buf, caption: notice, mentions })
									forwarded = true
								} else if (m.type === 'audioMessage') {
									const audioMsg = m.content?.audioMessage
									await client.sendMessage(dest, {
										audio: buf,
										mimetype: audioMsg?.mimetype ?? undefined,
										ptt: Boolean(audioMsg?.ptt)
									})
									await client.sendMessage(dest, { text: notice, mentions })
									forwarded = true
								}
							} catch {
								// Fall back to text notice when media download or forwarding is unavailable
							}
						}

						if (!forwarded) {
							await client.sendMessage(dest, {
								text: notice,
								mentions
							})
						}

						await options.onViewOnce?.({ chat: m.chat, sender: m.sender, type: m.type, caption: m.text })
					})().catch(() => {})
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
			}
		}
	})
}

export type AfkEntry = {
	reason: string
	since: number
}

export type AfkPluginOptions = {
	/** Reply template when an AFK user is mentioned or quoted (`{user}`, `{reason}`, `{duration}`) */
	afkNoticeTemplate?: string
	/** Reply template when an AFK user returns (`{user}`, `{duration}`) */
	returnTemplate?: string
}

const formatDurationShort = (ms: number): string => {
	const sec = Math.max(1, Math.floor(ms / 1000))
	if (sec < 60) {
		return `${sec}s`
	}

	const min = Math.floor(sec / 60)
	if (min < 60) {
		return `${min}m ${sec % 60}s`
	}

	const hr = Math.floor(min / 60)
	return `${hr}h ${min % 60}m`
}

/**
 * Built-in AFK status manager & plugin. Automatically informs users who mention or quote
 * an AFK user, and clears AFK status automatically when the user speaks again.
 */
export const afkPlugin = (options: AfkPluginOptions = {}) => {
	const afkMap = new Map<string, AfkEntry>()
	const noticeTpl = options.afkNoticeTemplate ?? '{user} sedang AFK ({reason}) sejak {duration} lalu.'
	const returnTpl =
		options.returnTemplate ?? 'Selamat datang kembali {user}! Status AFK ({duration}) telah dinonaktifkan.'

	const norm = (jid: string) => jidNormalizedUser(jid) || jid

	const setAfk = (jid: string, reason = 'Sibuk'): void => {
		afkMap.set(norm(jid), { reason, since: Date.now() })
	}

	const clearAfk = (jid: string): boolean => afkMap.delete(norm(jid))

	const getAfk = (jid: string): AfkEntry | undefined => afkMap.get(norm(jid))

	const plugin = defineWiersectPlugin({
		name: 'wiersect:afk',
		version: '3.1.0',
		setup: client => {
			const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
				if (type !== 'notify') {
					return
				}

				for (const raw of messages) {
					if (!raw.message || raw.key.fromMe) {
						continue
					}

					const m = serializeMessage(client, raw)
					const senderKey = norm(m.sender)
					const ownAfk = afkMap.get(senderKey)
					if (ownAfk) {
						afkMap.delete(senderKey)
						const duration = formatDurationShort(Date.now() - ownAfk.since)
						const senderTag = formatMentionTag(m.sender)
						const text = returnTpl.replace(/\{user\}/g, () => senderTag).replace(/\{duration\}/g, () => duration)
						void client.sendMessage(m.chat, { text, mentions: [m.sender] }, { quoted: raw }).catch(() => {})
						continue
					}

					const targets = new Set<string>(m.mentions.map(norm))
					if (m.quoted?.sender) {
						targets.add(norm(m.quoted.sender))
					}

					for (const targetKey of targets) {
						const entry = afkMap.get(targetKey)
						if (!entry) {
							continue
						}

						const duration = formatDurationShort(Date.now() - entry.since)
						const targetTag = formatMentionTag(targetKey)
						const text = noticeTpl
							.replace(/\{user\}/g, () => targetTag)
							.replace(/\{reason\}/g, () => entry.reason)
							.replace(/\{duration\}/g, () => duration)
						void client.sendMessage(m.chat, { text, mentions: [targetKey] }, { quoted: raw }).catch(() => {})
					}
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
			}
		}
	})

	return { plugin, setAfk, clearAfk, getAfk }
}

export type AutoStickerPluginOptions = {
	/** Trigger caption prefix (default: `'!s'`; pass `''` with `autoInPrivate: true` to convert all private images) */
	triggerCaption?: string
	/** Auto-convert any private chat image without requiring caption (default: `false`) */
	autoInPrivate?: boolean
	/** EXIF sticker metadata */
	metadata?: StickerConversionOptions
}

/**
 * Built-in Auto-Sticker plugin converting incoming images into EXIF-tagged WebP stickers.
 */
export const autoStickerPlugin = (options: AutoStickerPluginOptions = {}): WiersectPlugin => {
	const trigger = (options.triggerCaption ?? '!s').trim().toLowerCase()
	const autoInPrivate = Boolean(options.autoInPrivate)

	return defineWiersectPlugin({
		name: 'wiersect:auto-sticker',
		version: '3.1.0',
		setup: client => {
			const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
				if (type !== 'notify' || !client.sendSticker) {
					return
				}

				for (const raw of messages) {
					if (!raw.message || raw.key.fromMe) {
						continue
					}

					const m = serializeMessage(client, raw)
					if (m.type !== 'imageMessage') {
						continue
					}

					const captionMatch = trigger.length > 0 && m.text.trim().toLowerCase().startsWith(trigger)
					const privateMatch = autoInPrivate && !m.isGroup && !m.isStatus
					if (!captionMatch && !privateMatch) {
						continue
					}

					void (async () => {
						const buf = await m.download()
						await client.sendSticker?.(m.chat, buf, options.metadata, { quoted: raw })
					})().catch(err => {
						client.logger?.warn({ err, chat: m.chat }, 'autoStickerPlugin conversion error')
					})
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
			}
		}
	})
}

export type RateLimitPluginOptions = {
	/** Maximum incoming messages allowed per sender inside `windowMs` (default: `10`) */
	maxEvents?: number
	/** Sliding window in ms (default: `10_000`) */
	windowMs?: number
	/** Temporary mute duration in ms once limit is exceeded (default: `30_000`) */
	muteDurationMs?: number
	/** Optional warning reply sent once when sender crosses the threshold */
	warnMessage?: string
	/** Exempt JIDs */
	whitelist?: string[]
	/** Callback triggered when a sender is rate-limited */
	onLimited?: (info: { chat: string; sender: string; mutedUntil: number }) => void | Promise<void>
}

/**
 * Built-in per-sender sliding-window rate-limiter plugin with temporary cooldown muting.
 */
export const rateLimitPlugin = (options: RateLimitPluginOptions = {}) => {
	const maxEvents = Math.max(1, options.maxEvents ?? 10)
	const windowMs = Math.max(500, options.windowMs ?? 10_000)
	const muteDurationMs = Math.max(1_000, options.muteDurationMs ?? 30_000)
	const whitelist = options.whitelist ?? []

	const windows = new Map<string, number[]>()
	const mutedUntil = new Map<string, number>()
	const countedIds = new Set<string>()
	const MAX_COUNTED_IDS = 1_000
	const routerGuards = new WeakMap<WiersectRouter, { active: boolean }>()

	const pruneExpired = (now: number): void => {
		for (const [k, until] of mutedUntil) {
			if (until <= now) {
				mutedUntil.delete(k)
			}
		}

		for (const [k, list] of windows) {
			const recent = list.filter(ts => now - ts <= windowMs)
			if (recent.length === 0) {
				windows.delete(k)
			} else if (recent.length !== list.length) {
				windows.set(k, recent)
			}
		}
	}

	const markCounted = (msgId: string): void => {
		countedIds.add(msgId)
		while (countedIds.size > MAX_COUNTED_IDS) {
			const oldest = countedIds.values().next().value
			if (oldest === undefined) {
				break
			}

			countedIds.delete(oldest)
		}
	}

	const isMuted = (jid: string, now = Date.now()): boolean => {
		const key = jidNormalizedUser(jid) || jid
		const until = mutedUntil.get(key)
		if (!until) {
			return false
		}

		if (until <= now) {
			mutedUntil.delete(key)
			return false
		}

		return true
	}

	const evaluateAndRecord = (
		client: SerializerSocketContext,
		raw: WAMessage,
		sender: string,
		senderAlt: string | undefined,
		chat: string,
		now: number
	): boolean => {
		pruneExpired(now)
		const exempt = whitelist.some(
			w => areJidsSameUser(w, sender) || (senderAlt ? areJidsSameUser(w, senderAlt) : false)
		)
		if (exempt) {
			return false
		}

		const key = jidNormalizedUser(sender) || sender
		if (isMuted(key, now)) {
			return true
		}

		const msgId = raw.key?.id
		if (msgId && countedIds.has(msgId)) {
			return false
		}

		if (msgId) {
			markCounted(msgId)
		}

		const timestamps = (windows.get(key) ?? []).filter(ts => now - ts <= windowMs)
		timestamps.push(now)
		windows.set(key, timestamps)

		if (timestamps.length > maxEvents) {
			const until = now + muteDurationMs
			mutedUntil.set(key, until)
			windows.delete(key)
			if (options.warnMessage) {
				void client.sendMessage(chat, { text: options.warnMessage }, { quoted: raw }).catch(() => {})
			}

			void Promise.resolve(options.onLimited?.({ chat, sender, mutedUntil: until })).catch(() => {})
			return true
		}

		return false
	}

	const middleware: RouterMiddleware = async (ctx, next) => {
		if (ctx.fromMe) {
			await next()
			return
		}

		if (evaluateAndRecord(ctx.client, ctx.raw, ctx.sender, ctx.senderAlt, ctx.chat, Date.now())) {
			return
		}

		await next()
	}

	const plugin = defineWiersectPlugin({
		name: 'wiersect:rate-limit',
		version: '3.1.0',
		setup: client => {
			let routerGuard: { active: boolean } | undefined
			if (client.router) {
				const existingGuard = routerGuards.get(client.router)
				if (existingGuard) {
					existingGuard.active = true
					routerGuard = existingGuard
				} else {
					const guard = { active: true }
					routerGuards.set(client.router, guard)
					routerGuard = guard
					client.router.use(async (ctx, next) => {
						if (!guard.active) {
							await next()
							return
						}

						await middleware(ctx, next)
					})
				}
			}

			const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
				if (type !== 'notify') {
					return
				}

				const now = Date.now()
				for (const raw of messages) {
					if (!raw.message || raw.key.fromMe) {
						continue
					}

					const m = serializeMessage(client, raw)
					evaluateAndRecord(client, raw, m.sender, m.senderAlt, m.chat, now)
				}
			}

			client.ev.on('messages.upsert', onUpsert)
			return () => {
				client.ev.off('messages.upsert', onUpsert)
				if (routerGuard) {
					routerGuard.active = false
				}

				windows.clear()
				mutedUntil.clear()
				countedIds.clear()
			}
		}
	})

	return { plugin, isMuted, middleware }
}

export { sentinelxPlugin, type SentinelXPluginOptions } from '../SentinelX'
