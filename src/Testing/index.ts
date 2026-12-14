import { Boom } from '@hapi/boom'
import type { AddressInfo } from 'node:net'
import P from 'pino'
import type { proto } from 'protococktail'
import { type WebSocket, WebSocketServer } from 'ws'
import { createWiersectClient, type WiersectClient, type WiersectClientConfig } from '../Client'
import { useMemoryAuthState } from '../Session'
import type {
	AnyMessageContent,
	MessageRelayOptions,
	MiscMessageGenerationOptions,
	ParticipantAction,
	WAMessage,
	WAMessageKey,
	WAPresence
} from '../Types'
import { sha256 } from '../Utils/crypto'
import { delay } from '../Utils/generics'

export type HarnessOutboxEntry = {
	jid: string
	content: AnyMessageContent
	options?: MiscMessageGenerationOptions
	message: WAMessage
	timestamp: number
}

export type HarnessRelayedEntry = {
	jid: string
	message: proto.IMessage
	options: MessageRelayOptions
	messageId: string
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

export type HarnessChaosOptions = {
	/** Probabilistic outbound send failure rate (`0..1`, default: `0`) */
	failureRate?: number
	/** Deterministic count of upcoming outbound sends that should fail before recovering */
	failNextCount?: number
	/** Artificial outbound send latency in ms */
	latencyMs?: number
	/** Number of duplicate copies emitted for each injected incoming message */
	duplicateIncoming?: number
	/** Custom HTTP status code for chaos failures (default: `503`) */
	errorStatusCode?: number
}

export type WiersectTestHarnessOptions = Omit<Partial<WiersectClientConfig>, 'auth' | 'offlineTransport'> & {
	/** Simulated bot account JID (default: `'628000000000:1@s.whatsapp.net'`) */
	botJid?: string
	/** Simulated bot display name (default: `'Wiersect Test Bot'`) */
	botName?: string
	/** Optional chaos fault injection configuration */
	chaos?: HarnessChaosOptions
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
 * In-process offline WhatsApp test harness for `@wiersect/wacore` with built-in chaos fault injection.
 * Allows deterministic end-to-end testing of commands, wizard scenes, interactive button clicks,
 * durable outbox recovery, circuit breakers, dedup guards, moderation rules, anti-call, and polls.
 */
export const createWiersectTestHarness = (options: WiersectTestHarnessOptions = {}) => {
	const {
		botJid = '628000000000:1@s.whatsapp.net',
		botName = 'Wiersect Test Bot',
		chaos: initialChaos,
		...clientOverrides
	} = options

	const memAuth = useMemoryAuthState()
	memAuth.state.creds.registered = true
	memAuth.state.creds.me = { id: botJid, name: botName }

	const outbox: HarnessOutboxEntry[] = []
	const relayed: HarnessRelayedEntry[] = []
	const rejectedCalls: { callId: string; callFrom: string }[] = []
	const readKeys: WAMessageKey[] = []
	const groupActions: HarnessGroupAction[] = []
	const presenceUpdates: HarnessPresenceUpdate[] = []
	type OutboxWaiter = {
		onEntry: (entry: HarnessOutboxEntry) => void
		cancel: (reason: Error) => void
	}
	const outboxWaiters = new Set<OutboxWaiter>()
	let chaos: HarnessChaosOptions = { ...(initialChaos ?? {}) }
	let seq = 0

	const setChaos = (next: HarnessChaosOptions): void => {
		chaos = { ...next }
	}

	const client: WiersectClient = createWiersectClient({
		antiSpam: false,
		logger: P({ level: 'silent' }),
		...clientOverrides,
		autoConnect: false,
		auth: memAuth.state,
		offlineTransport: {
			sendMessage: async (jid, content, sendOptions) => {
				if (chaos.latencyMs && chaos.latencyMs > 0) {
					await delay(chaos.latencyMs)
				}

				if (chaos.failNextCount && chaos.failNextCount > 0) {
					chaos.failNextCount--
					throw new Boom('Simulated chaos transport failure', { statusCode: chaos.errorStatusCode ?? 503 })
				}

				if (chaos.failureRate && chaos.failureRate > 0 && Math.random() < chaos.failureRate) {
					throw new Boom('Simulated probabilistic chaos failure', { statusCode: chaos.errorStatusCode ?? 503 })
				}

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
					waiter.onEntry(entry)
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
			groupMetadata: async id => ({
				id,
				subject: 'Test Group',
				creation: Math.floor(Date.now() / 1000),
				owner: botJid,
				participants: []
			}),
			sendPresenceUpdate: async (type, jid) => {
				presenceUpdates.push({ type, jid })
			},
			relayMessage: async (jid, message, relayOpts) => {
				const messageId = relayOpts.messageId ?? `MOCK-RELAY-${++seq}`
				relayed.push({
					jid,
					message,
					options: relayOpts,
					messageId,
					timestamp: Date.now()
				})
				return messageId
			},
			waUploadToServer: async (_filePath, opts) => {
				const id = ++seq
				const directPath = `/v/t62.7119-24/mock-${opts.mediaType}-${id}.enc`
				return {
					mediaUrl: `https://mmg.whatsapp.net${directPath}`,
					directPath,
					meta_hmac: undefined,
					ts: Math.floor(Date.now() / 1000)
				}
			}
		}
	})

	const injectRaw = async (raw: WAMessage): Promise<WAMessage> => {
		const deliveries = 1 + Math.max(0, Math.floor(chaos.duplicateIncoming ?? 0))
		for (let i = 0; i < deliveries; i++) {
			client.ev.emit('messages.upsert', {
				type: 'notify',
				messages: [raw]
			})
		}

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
		try {
			const existing = outbox.find(predicate)
			if (existing) {
				return Promise.resolve(existing)
			}
		} catch (error) {
			return Promise.reject(error)
		}

		return new Promise<HarnessOutboxEntry>((resolve, reject) => {
			const cleanup = () => {
				clearTimeout(timer)
				outboxWaiters.delete(waiter)
			}

			const waiter: OutboxWaiter = {
				onEntry: entry => {
					try {
						if (predicate(entry)) {
							cleanup()
							resolve(entry)
						}
					} catch (error) {
						cleanup()
						reject(error)
					}
				},
				cancel: reason => {
					cleanup()
					reject(reason)
				}
			}

			const timer = setTimeout(() => {
				cleanup()
				reject(new Boom('Timed out waiting for matching harness outbox message', { statusCode: 408 }))
			}, timeoutMs)
			timer.unref?.()

			outboxWaiters.add(waiter)
		})
	}

	return {
		client,
		outbox,
		relayed,
		rejectedCalls,
		readKeys,
		groupActions,
		presenceUpdates,
		setChaos,
		injectRaw,
		injectText,
		injectButtonClick,
		injectCall,
		injectPollVote,
		lastSent: () => outbox[outbox.length - 1],
		lastRelayed: () => relayed[relayed.length - 1],
		clearOutbox: () => {
			outbox.splice(0, outbox.length)
		},
		clearRelayed: () => {
			relayed.splice(0, relayed.length)
		},
		waitForOutbox,
		close: async () => {
			const closeErr = new Boom('Test harness closed', { statusCode: 499 })
			for (const waiter of [...outboxWaiters]) {
				waiter.cancel(closeErr)
			}

			outboxWaiters.clear()
			await client.end(undefined)
			await memAuth.close()
		}
	}
}

export type WiersectMockWsServer = {
	readonly url: string
	readonly port: number
	readonly receivedFrames: Buffer[]
	readonly connectionCount: () => number
	broadcastBinary: (frame: Buffer | Uint8Array) => void
	disconnectAll: (code?: number, reason?: string) => void
	close: () => Promise<void>
}

/**
 * Local loopback binary `WebSocketServer` on `127.0.0.1:0` for testing raw WebSocket framing,
 * binary protocol handshakes, and disconnect/reconnect resilience over real TCP sockets.
 */
export const createWiersectMockWsServer = async (opts?: {
	onFrame?: (frame: Buffer, socket: WebSocket) => void
}): Promise<WiersectMockWsServer> => {
	const clients = new Set<WebSocket>()
	const receivedFrames: Buffer[] = []

	const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
	await new Promise<void>((resolve, reject) => {
		const onListening = () => {
			wss.off('error', onStartupError)
			resolve()
		}

		const onStartupError = (err: Error) => {
			wss.off('listening', onListening)
			reject(err)
		}

		wss.once('listening', onListening)
		wss.once('error', onStartupError)
	})

	wss.on('error', () => {
		// prevent unhandled WebSocketServer errors during chaos/teardown tests
	})

	wss.on('connection', socket => {
		clients.add(socket)
		socket.on('error', () => {
			clients.delete(socket)
		})
		socket.on('close', () => clients.delete(socket))
		socket.on('message', data => {
			const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
			receivedFrames.push(buf)
			opts?.onFrame?.(buf, socket)
		})
	})

	const addr = wss.address() as AddressInfo
	return {
		url: `ws://127.0.0.1:${addr.port}`,
		port: addr.port,
		receivedFrames,
		connectionCount: () => clients.size,
		broadcastBinary: frame => {
			const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame)
			for (const sock of clients) {
				if (sock.readyState === sock.OPEN) {
					sock.send(buf)
				}
			}
		},
		disconnectAll: (code = 1012, reason = 'Simulated stream restart') => {
			for (const sock of clients) {
				sock.close(code, reason)
			}
		},
		close: async () => {
			for (const sock of clients) {
				sock.terminate()
			}

			clients.clear()
			await new Promise<void>(resolve => {
				wss.close(() => resolve())
			})
		}
	}
}
