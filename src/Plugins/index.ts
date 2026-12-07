import { serializeMessage, type SerializerSocketContext } from '../Serializer'
import type { BaileysEventEmitter, BaileysEventMap, ParticipantAction, WACallEvent, WAMessageKey } from '../Types'
import { areJidsSameUser } from '../WABinary'

export type PluginHostClient = SerializerSocketContext & {
	ev: Pick<BaileysEventEmitter, 'on' | 'off'>
	rejectCall?: (callId: string, callFrom: string) => Promise<void>
	readMessages?: (keys: WAMessageKey[]) => Promise<void>
	groupParticipantsUpdate?: (jid: string, participants: string[], action: ParticipantAction) => Promise<unknown>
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
					} else if (pattern.test(text)) {
						return 'banned_pattern'
					}
				}

				if (maxMessagesInWindow > 0) {
					const now = Date.now()
					const key = `${chat}::${sender}`
					const history = (floodWindows.get(key) ?? []).filter(ts => now - ts <= windowMs)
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
