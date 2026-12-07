import { Boom } from '@hapi/boom'
import P from 'pino'
import { createWiersectClient, type WiersectClient, type WiersectClientConfig } from '../Client'
import { useMemoryAuthState } from '../Session'
import type {
	AnyMessageContent,
	MiscMessageGenerationOptions,
	ParticipantAction,
	WAMessage,
	WAMessageKey,
	WAPresence
} from '../Types'
import { sha256 } from '../Utils/crypto'

export type HarnessOutboxEntry = {
	jid: string
	content: AnyMessageContent
	options?: MiscMessageGenerationOptions
	message: WAMessage
	timestamp: number
}

export type HarnessGroupAction = {
	jid: string
	participants: string[]
	action: ParticipantAction
}

export type HarnessPresenceUpdate = {
	type: WAPresence
	jid?: string
}

export type WiersectTestHarnessOptions = Omit<Partial<WiersectClientConfig>, 'auth' | 'offlineTransport'> & {
	/** Simulated bot account JID (default: `'628000000000:1@s.whatsapp.net'`) */
	botJid?: string
	/** Simulated bot display name (default: `'Wiersect Test Bot'`) */
	botName?: string
}

export type InjectTextOptions = {
	id?: string
	participant?: string
	pushName?: string
	fromMe?: boolean
	quotedText?: string
	quotedId?: string
	quotedSender?: string
}

export type InjectButtonKind = 'native_flow' | 'buttons' | 'list' | 'template'

const waitTick = () => new Promise<void>(resolve => setImmediate(resolve))

/**
 * In-process offline WhatsApp test harness for `@wiersect/wacore`.
 * Allows deterministic end-to-end testing of commands, wizard scenes, interactive button clicks,
 * moderation rules, anti-call guards, polls, and coordinators without touching real WhatsApp servers.
 */
export const createWiersectTestHarness = (options: WiersectTestHarnessOptions = {}) => {
	const { botJid = '628000000000:1@s.whatsapp.net', botName = 'Wiersect Test Bot', ...clientOverrides } = options

	const memAuth = useMemoryAuthState()
	memAuth.state.creds.registered = true
	memAuth.state.creds.me = { id: botJid, name: botName }

	const outbox: HarnessOutboxEntry[] = []
	const rejectedCalls: { callId: string; callFrom: string }[] = []
	const readKeys: WAMessageKey[] = []
	const groupActions: HarnessGroupAction[] = []
	const presenceUpdates: HarnessPresenceUpdate[] = []
	const outboxWaiters: Array<(entry: HarnessOutboxEntry) => void> = []
	let seq = 0

	const client: WiersectClient = createWiersectClient({
		autoConnect: false,
		antiSpam: false,
		logger: P({ level: 'silent' }),
		...clientOverrides,
		auth: memAuth.state,
		offlineTransport: {
			sendMessage: async (jid, content, sendOptions) => {
				const id = sendOptions?.messageId ?? `MOCK-OUT-${++seq}`
				const message: WAMessage = {
					key: { remoteJid: jid, id, fromMe: true },
					messageTimestamp: Math.floor(Date.now() / 1000),
					message: 'text' in content && typeof content.text === 'string' ? { conversation: content.text } : undefined
				}
				const entry: HarnessOutboxEntry = {
					jid,
					content,
					options: sendOptions,
					message,
					timestamp: Date.now()
				}
				outbox.push(entry)
				for (const waiter of [...outboxWaiters]) {
					waiter(entry)
				}

				return message
			},
			rejectCall: async (callId, callFrom) => {
				rejectedCalls.push({ callId, callFrom })
			},
			readMessages: async keys => {
				readKeys.push(...keys)
			},
			groupParticipantsUpdate: async (jid, participants, action) => {
				groupActions.push({ jid, participants, action })
				return participants.map(p => ({ status: '200', jid: p, content: undefined }))
			},
			sendPresenceUpdate: async (type, jid) => {
				presenceUpdates.push({ type, jid })
			}
		}
	})

	const injectRaw = async (raw: WAMessage): Promise<WAMessage> => {
		client.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [raw]
		})
		await waitTick()
		await waitTick()
		return raw
	}

	const injectText = async (fromJid: string, text: string, opts: InjectTextOptions = {}): Promise<WAMessage> => {
		const id = opts.id ?? `MOCK-IN-${++seq}`
		const raw: WAMessage = {
			key: {
				remoteJid: fromJid,
				id,
				fromMe: opts.fromMe ?? false,
				...(opts.participant ? { participant: opts.participant } : {})
			},
			pushName: opts.pushName ?? 'Test User',
			messageTimestamp: Math.floor(Date.now() / 1000),
			message: opts.quotedText
				? {
						extendedTextMessage: {
							text,
							contextInfo: {
								stanzaId: opts.quotedId ?? `QUOTED-${seq}`,
								participant: opts.quotedSender ?? botJid,
								quotedMessage: { conversation: opts.quotedText }
							}
						}
					}
				: { conversation: text }
		}
		return injectRaw(raw)
	}

	const injectButtonClick = async (
		fromJid: string,
		buttonId: string,
		displayText = buttonId,
		kind: InjectButtonKind = 'native_flow',
		opts: { participant?: string; pushName?: string } = {}
	): Promise<WAMessage> => {
		const id = `MOCK-BTN-${++seq}`
		const message =
			kind === 'buttons'
				? { buttonsResponseMessage: { selectedButtonId: buttonId, selectedDisplayText: displayText } }
				: kind === 'list'
					? {
							listResponseMessage: {
								title: displayText,
								singleSelectReply: { selectedRowId: buttonId }
							}
						}
					: kind === 'template'
						? { templateButtonReplyMessage: { selectedId: buttonId, selectedDisplayText: displayText } }
						: {
								interactiveResponseMessage: {
									body: { text: displayText },
									nativeFlowResponseMessage: {
										name: 'quick_reply',
										paramsJson: JSON.stringify({ id: buttonId, display_text: displayText })
									}
								}
							}

		return injectRaw({
			key: {
				remoteJid: fromJid,
				id,
				fromMe: false,
				...(opts.participant ? { participant: opts.participant } : {})
			},
			pushName: opts.pushName ?? 'Test User',
			messageTimestamp: Math.floor(Date.now() / 1000),
			message
		})
	}

	const injectCall = async (fromJid: string, opts: { id?: string; isVideo?: boolean } = {}): Promise<void> => {
		client.ev.emit('call', [
			{
				id: opts.id ?? `MOCK-CALL-${++seq}`,
				chatId: fromJid,
				from: fromJid,
				date: new Date(),
				status: 'offer',
				isVideo: opts.isVideo ?? false,
				offline: false
			}
		])
		await waitTick()
		await waitTick()
	}

	const injectPollVote = async (pollKey: WAMessageKey, voterJid: string, selectedOptions: string[]): Promise<void> => {
		client.ev.emit('messages.update', [
			{
				key: pollKey,
				update: {
					pollUpdates: [
						{
							pollUpdateMessageKey: {
								remoteJid: pollKey.remoteJid,
								participant: voterJid,
								id: `MOCK-VOTE-${++seq}`,
								fromMe: false
							},
							vote: {
								selectedOptions: selectedOptions.map(opt => sha256(Buffer.from(opt)))
							}
						}
					]
				}
			}
		])
		await waitTick()
	}

	const waitForOutbox = (
		predicate: (entry: HarnessOutboxEntry) => boolean,
		timeoutMs = 2_000
	): Promise<HarnessOutboxEntry> => {
		const existing = outbox.find(predicate)
		if (existing) {
			return Promise.resolve(existing)
		}

		return new Promise<HarnessOutboxEntry>((resolve, reject) => {
			const timer = setTimeout(() => {
				cleanup()
				reject(new Boom('Timed out waiting for matching harness outbox message', { statusCode: 408 }))
			}, timeoutMs)
			timer.unref?.()

			const listener = (entry: HarnessOutboxEntry) => {
				if (predicate(entry)) {
					cleanup()
					resolve(entry)
				}
			}

			const cleanup = () => {
				clearTimeout(timer)
				const idx = outboxWaiters.indexOf(listener)
				if (idx >= 0) {
					outboxWaiters.splice(idx, 1)
				}
			}

			outboxWaiters.push(listener)
		})
	}

	return {
		client,
		outbox,
		rejectedCalls,
		readKeys,
		groupActions,
		presenceUpdates,
		injectRaw,
		injectText,
		injectButtonClick,
		injectCall,
		injectPollVote,
		lastSent: () => outbox[outbox.length - 1],
		clearOutbox: () => {
			outbox.splice(0, outbox.length)
		},
		waitForOutbox,
		close: async () => {
			await client.end(undefined)
			await memAuth.close()
		}
	}
}
