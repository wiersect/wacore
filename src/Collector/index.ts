import { Boom } from '@hapi/boom'
import { EventEmitter } from 'node:events'
import type { proto } from 'protococktail'
import { getButtonResponse } from '../Interactive/parser'
import type { BaileysEventEmitter, ParsedButtonResponse, WAMessage, WAMessageKey, WAMessageUpdate } from '../Types'
import { getKeyAuthor } from '../Utils/generics'
import { getAggregateVotesInPollMessage } from '../Utils/messages'
import { areJidsSameUser, jidNormalizedUser } from '../WABinary'

export type MessageCollectorOptions = {
	/** Optional custom predicate; return true to collect the message */
	filter?: (message: WAMessage) => boolean
	/** Maximum number of messages to collect before ending (default: Infinity) */
	max?: number
	/** Timeout in milliseconds before ending automatically */
	timeoutMs?: number
	/** Include messages sent by self (`fromMe: true`). Default: false */
	fromMe?: boolean
	/** Restrict to a specific sender participant JID (useful in groups) */
	senderJid?: string
	/** Optional AbortSignal to cancel the collector externally */
	signal?: AbortSignal
}

export type AwaitMessageOptions = Omit<MessageCollectorOptions, 'max'> & {
	/** Timeout in ms (default: 60_000) */
	timeoutMs?: number
}

export type AwaitButtonOptions = AwaitMessageOptions & {
	/** Optional whitelist of button IDs to accept */
	allowedIds?: string[]
}

export type ButtonClickEvent = {
	message: WAMessage
	button: ParsedButtonResponse
}

/**
 * Collects incoming WhatsApp messages matching a chat JID (or `'*'` for any chat) and filter.
 * Emits `'collect'` with each matching `WAMessage` and `'end'` with `(collected, reason)`.
 */
export class WiersectMessageCollector extends EventEmitter {
	readonly collected: WAMessage[] = []
	private ended = false
	private timer?: ReturnType<typeof setTimeout>
	private readonly targetJid: string
	private readonly senderJid?: string
	private readonly max: number
	private readonly fromMe: boolean
	private readonly filter?: (message: WAMessage) => boolean
	private readonly onUpsert: (payload: { messages: WAMessage[]; type: string }) => void
	private readonly onAbort?: () => void

	constructor(
		private readonly ev: Pick<BaileysEventEmitter, 'on' | 'off'>,
		jid: string,
		private readonly options: MessageCollectorOptions = {}
	) {
		super()
		this.targetJid = jid === '*' ? '*' : jidNormalizedUser(jid)
		this.senderJid = options.senderJid ? jidNormalizedUser(options.senderJid) : undefined
		this.max = options.max ?? Number.POSITIVE_INFINITY
		this.fromMe = options.fromMe ?? false
		this.filter = options.filter

		this.onUpsert = ({ messages, type }) => {
			if (this.ended || type !== 'notify') {
				return
			}

			for (const msg of messages) {
				if (this.ended) {
					break
				}

				if (!this.matches(msg)) {
					continue
				}

				this.collected.push(msg)
				this.emit('collect', msg)
				if (this.collected.length >= this.max) {
					this.stop('limit')
					break
				}
			}
		}

		this.ev.on('messages.upsert', this.onUpsert)

		if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
			this.timer = setTimeout(() => this.stop('timeout'), options.timeoutMs)
			this.timer.unref?.()
		}

		if (options.signal) {
			if (options.signal.aborted) {
				this.stop('aborted')
			} else {
				this.onAbort = () => this.stop('aborted')
				options.signal.addEventListener('abort', this.onAbort, { once: true })
			}
		}
	}

	get isEnded(): boolean {
		return this.ended
	}

	stop(reason = 'manual'): void {
		if (this.ended) {
			return
		}

		this.ended = true
		if (this.timer) {
			clearTimeout(this.timer)
			this.timer = undefined
		}

		this.ev.off('messages.upsert', this.onUpsert)
		if (this.options.signal && this.onAbort) {
			this.options.signal.removeEventListener('abort', this.onAbort)
		}

		this.emit('end', this.collected, reason)
	}

	private matches(msg: WAMessage): boolean {
		if (!msg.message) {
			return false
		}

		if (!this.fromMe && msg.key.fromMe) {
			return false
		}

		if (this.targetJid !== '*') {
			const remoteJid = msg.key.remoteJid ? jidNormalizedUser(msg.key.remoteJid) : undefined
			const remoteJidAlt = msg.key.remoteJidAlt ? jidNormalizedUser(msg.key.remoteJidAlt) : undefined
			if (remoteJid !== this.targetJid && remoteJidAlt !== this.targetJid) {
				return false
			}
		}

		if (this.senderJid) {
			const rawSender = msg.key.participant || msg.participant || msg.key.remoteJid
			const sender = rawSender ? jidNormalizedUser(rawSender) : undefined
			const rawSenderAlt =
				msg.key.participantAlt || (!msg.key.participant && !msg.participant ? msg.key.remoteJidAlt : undefined)
			const senderAlt = rawSenderAlt ? jidNormalizedUser(rawSenderAlt) : undefined
			if (sender !== this.senderJid && senderAlt !== this.senderJid) {
				return false
			}
		}

		if (this.filter && !this.filter(msg)) {
			return false
		}

		return true
	}
}

export const createMessageCollector = (
	ev: Pick<BaileysEventEmitter, 'on' | 'off'>,
	jid: string,
	options?: MessageCollectorOptions
): WiersectMessageCollector => new WiersectMessageCollector(ev, jid, options)

/**
 * Waits for the next incoming message matching the target JID and optional filter.
 * Rejects with `Boom` (408) if the timeout expires or the signal aborts.
 */
export const awaitMessage = (
	ev: Pick<BaileysEventEmitter, 'on' | 'off'>,
	jid: string,
	options: AwaitMessageOptions = {}
): Promise<WAMessage> => {
	const timeoutMs = options.timeoutMs ?? 60_000
	return new Promise<WAMessage>((resolve, reject) => {
		const collector = createMessageCollector(ev, jid, {
			...options,
			max: 1,
			timeoutMs
		})

		collector.once('collect', (msg: WAMessage) => {
			resolve(msg)
		})

		collector.once('end', (collected: WAMessage[], reason: string) => {
			if (collected.length === 0) {
				reject(
					new Boom(`Timed out waiting for message (${reason})`, {
						statusCode: 408
					})
				)
			}
		})
	})
}

/**
 * Waits for the next incoming button, list, template, or native-flow click in a chat.
 */
export const awaitButton = async (
	ev: Pick<BaileysEventEmitter, 'on' | 'off'>,
	jid: string,
	options: AwaitButtonOptions = {}
): Promise<ButtonClickEvent> => {
	const allowed = options.allowedIds ? new Set(options.allowedIds) : undefined
	const userFilter = options.filter
	let matchedButton: ParsedButtonResponse | undefined

	const message = await awaitMessage(ev, jid, {
		...options,
		filter: msg => {
			const parsed = getButtonResponse(msg.message)
			if (!parsed) {
				return false
			}

			if (allowed && (!parsed.id || !allowed.has(parsed.id))) {
				return false
			}

			if (userFilter && !userFilter(msg)) {
				return false
			}

			matchedButton = parsed
			return true
		}
	})

	return {
		message,
		button: matchedButton ?? getButtonResponse(message.message)!
	}
}

export type ParsedPollOption = {
	name: string
	voters: string[]
	count: number
}

export type ParsedPollSummary = {
	options: ParsedPollOption[]
	totalVotes: number
	leadingOption: string | undefined
}

export type AwaitPollVoteOptions = {
	/** Optional voter JID filter (matches via user number / LID normalization) */
	voterJid?: string
	/** Timeout in ms (default: 60_000) */
	timeoutMs?: number
	/** Optional AbortSignal to cancel waiting externally */
	signal?: AbortSignal
}

export type PollVoteEvent = {
	key: WAMessageKey
	pollUpdates: proto.IPollUpdate[]
	voterJid: string
	selectedOptions: Uint8Array[]
}

/**
 * Aggregates votes from a poll message with total vote counts and the current leading option.
 */
export const parsePollVotes = (
	pollMessage: Pick<WAMessage, 'message' | 'pollUpdates'>,
	meId?: string
): ParsedPollSummary => {
	const raw = getAggregateVotesInPollMessage(pollMessage, meId)
	const options: ParsedPollOption[] = raw.map(item => ({
		name: item.name,
		voters: item.voters,
		count: item.voters.length
	}))
	const totalVotes = options.reduce((sum, opt) => sum + opt.count, 0)
	let leading: ParsedPollOption | undefined
	for (const opt of options) {
		if (opt.count > 0 && (!leading || opt.count > leading.count)) {
			leading = opt
		}
	}

	return {
		options,
		totalVotes,
		leadingOption: leading?.name
	}
}

/**
 * Waits for the next poll vote update matching a poll message (or its `WAMessageKey`).
 * Rejects with `Boom` (408) if the timeout expires or the signal aborts.
 */
export const awaitPollVote = (
	ev: Pick<BaileysEventEmitter, 'on' | 'off'>,
	pollKeyOrMsg: WAMessageKey | WAMessage,
	options: AwaitPollVoteOptions = {}
): Promise<PollVoteEvent> => {
	const targetKey = 'key' in pollKeyOrMsg ? pollKeyOrMsg.key : pollKeyOrMsg
	const targetId = targetKey.id
	if (!targetId) {
		return Promise.reject(new Boom('Poll message key must include an id', { statusCode: 400 }))
	}

	const targetChat = targetKey.remoteJid ? jidNormalizedUser(targetKey.remoteJid) : undefined
	const timeoutMs = options.timeoutMs ?? 60_000

	return new Promise<PollVoteEvent>((resolve, reject) => {
		let settled = false
		let timer: ReturnType<typeof setTimeout> | undefined

		const cleanup = () => {
			if (timer) {
				clearTimeout(timer)
				timer = undefined
			}

			ev.off('messages.update', onUpdate)
			if (options.signal && onAbort) {
				options.signal.removeEventListener('abort', onAbort)
			}
		}

		const fail = (reason: string) => {
			if (settled) {
				return
			}

			settled = true
			cleanup()
			reject(new Boom(`Timed out waiting for poll vote (${reason})`, { statusCode: 408 }))
		}

		const onAbort = () => fail('aborted')

		const onUpdate = (updates: WAMessageUpdate[]) => {
			if (settled) {
				return
			}

			for (const entry of updates) {
				if (entry.key.id !== targetId) {
					continue
				}

				if (targetChat && entry.key.remoteJid) {
					const entryChat = jidNormalizedUser(entry.key.remoteJid)
					const entryChatAlt = entry.key.remoteJidAlt ? jidNormalizedUser(entry.key.remoteJidAlt) : undefined
					if (entryChat !== targetChat && entryChatAlt !== targetChat) {
						continue
					}
				}

				const pollUpdates = entry.update.pollUpdates
				if (!pollUpdates?.length) {
					continue
				}

				let matchedUpdate: proto.IPollUpdate | undefined
				let matchedVoterJid = ''
				for (let i = pollUpdates.length - 1; i >= 0; i--) {
					const candidate = pollUpdates[i]!
					const voterJid = jidNormalizedUser(getKeyAuthor(candidate.pollUpdateMessageKey))
					if (!options.voterJid || areJidsSameUser(voterJid, options.voterJid)) {
						matchedUpdate = candidate
						matchedVoterJid = voterJid
						break
					}
				}

				if (!matchedUpdate) {
					continue
				}

				settled = true
				cleanup()
				resolve({
					key: entry.key,
					pollUpdates,
					voterJid: matchedVoterJid,
					selectedOptions: matchedUpdate.vote?.selectedOptions ?? []
				})
				return
			}
		}

		if (options.signal?.aborted) {
			fail('aborted')
			return
		}

		ev.on('messages.update', onUpdate)

		if (timeoutMs > 0) {
			timer = setTimeout(() => fail('timeout'), timeoutMs)
			timer.unref?.()
		}

		if (options.signal) {
			options.signal.addEventListener('abort', onAbort, { once: true })
		}
	})
}
