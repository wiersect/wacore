import { Boom } from '@hapi/boom'
import { randomBytes } from 'crypto'
import { proto } from 'protococktail'
import type {
	AnyMessageContent,
	GroupMetadata,
	MessageRelayOptions,
	MiscMessageGenerationOptions,
	WAMessage
} from '../Types'
import { delay } from '../Utils/generics'
import { generateWAMessageFromContent } from '../Utils/messages'
import { isJidGroup, isLidUser, isPnUser, jidNormalizedUser, STORIES_JID } from '../WABinary'

export type StatusMentionOptions = {
	backgroundColor?: string
	font?: number
	/** Extra recipient JIDs allowed to view the posted status */
	statusJidList?: string[]
	/** Delay in milliseconds between individual mention notifications (default: 400ms) */
	delayMs?: number
}

export type StatusMentionResult = {
	statusMessage: WAMessage
	mentionedJids: string[]
	statusJidList: string[]
}

export type StatusMentionCapableSocket = {
	authState: { creds: { me?: { id?: string } } }
	groupMetadata: (jid: string) => Promise<GroupMetadata>
	signalRepository?: {
		lidMapping?: {
			getPNForLID?: (lid: string) => Promise<string | null>
		}
	}
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	relayMessage: (jid: string, message: proto.IMessage, options: MessageRelayOptions) => Promise<string>
}

/**
 * Publishes a WhatsApp Status to `status@broadcast` and notifies each mentioned
 * private contact or group via `statusMentionMessage` / `groupStatusMentionMessage`.
 */
export const sendStatusMentionMessage = async (
	sock: StatusMentionCapableSocket,
	targetJids: string[],
	content: AnyMessageContent,
	options: StatusMentionOptions = {}
): Promise<StatusMentionResult> => {
	if (!Array.isArray(targetJids) || targetJids.length === 0) {
		throw new Boom('sendStatusMention requires at least 1 target JID', { statusCode: 400 })
	}

	const userJid = sock.authState.creds.me?.id
	if (!userJid) {
		throw new Boom('Socket is not authenticated (missing creds.me.id)', { statusCode: 401 })
	}

	const normalizedTargets = [...new Set(targetJids.map(jid => jidNormalizedUser(jid)).filter(Boolean))]
	if (normalizedTargets.length === 0) {
		throw new Boom('sendStatusMention requires at least 1 valid target JID', { statusCode: 400 })
	}

	const recipientSet = new Set<string>()
	const addRecipient = (jid: string | undefined) => {
		const normalized = jidNormalizedUser(jid)
		if (normalized) {
			recipientSet.add(normalized)
		}
	}

	const addResolvedRecipient = async (jid: string | undefined, explicitPn?: string | undefined) => {
		if (explicitPn && isPnUser(explicitPn)) {
			addRecipient(explicitPn)
			return
		}

		if (jid && isLidUser(jid) && sock.signalRepository?.lidMapping?.getPNForLID) {
			const mappedPn = await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => null)
			if (mappedPn) {
				addRecipient(mappedPn)
				return
			}
		}

		addRecipient(jid)
	}

	addRecipient(userJid)
	for (const extra of options.statusJidList || []) {
		await addResolvedRecipient(extra)
	}

	for (const target of normalizedTargets) {
		if (!isJidGroup(target)) {
			await addResolvedRecipient(target)
			continue
		}

		try {
			const meta = await sock.groupMetadata(target)
			for (const participant of meta.participants) {
				await addResolvedRecipient(participant.id, participant.phoneNumber)
			}
		} catch {
			// Continue even if group metadata could not be fetched
		}
	}

	const statusJidList = [...recipientSet]

	const statusMessage = await sock.sendMessage(STORIES_JID, content, {
		backgroundColor: options.backgroundColor,
		font: options.font,
		statusJidList,
		broadcast: true,
		additionalNodes: [
			{
				tag: 'meta',
				attrs: {},
				content: [
					{
						tag: 'mentioned_users',
						attrs: {},
						content: normalizedTargets.map(jid => ({
							tag: 'to',
							attrs: { jid }
						}))
					}
				]
			}
		]
	})

	if (!statusMessage) {
		throw new Boom('Failed to publish status broadcast message', { statusCode: 500 })
	}

	const delayMs = options.delayMs ?? 400
	for (let i = 0; i < normalizedTargets.length; i++) {
		const target = normalizedTargets[i]!
		if (delayMs > 0 && i > 0) {
			await delay(delayMs)
		}

		const isGroup = isJidGroup(target)
		const innerProtocol: proto.IMessage = {
			protocolMessage: {
				key: statusMessage.key,
				type: proto.Message.ProtocolMessage.Type.STATUS_MENTION_MESSAGE
			}
		}

		const mentionContent: proto.IMessage = isGroup
			? {
					groupStatusMentionMessage: { message: innerProtocol },
					messageContextInfo: { messageSecret: randomBytes(32) }
				}
			: {
					statusMentionMessage: { message: innerProtocol },
					messageContextInfo: { messageSecret: randomBytes(32) }
				}

		const mentionMsg = generateWAMessageFromContent(target, mentionContent, { userJid })
		await sock.relayMessage(target, mentionMsg.message!, {
			messageId: mentionMsg.key.id!,
			additionalNodes: [
				{
					tag: 'meta',
					attrs: isGroup ? { is_group_status_mention: 'true' } : { is_status_mention: 'true' }
				}
			]
		})
	}

	return {
		statusMessage,
		mentionedJids: normalizedTargets,
		statusJidList
	}
}
