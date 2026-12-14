import { proto } from 'protococktail'
import { getButtonResponse } from '../Interactive/parser'
import type {
	AnyMessageContent,
	MessageType,
	MiscMessageGenerationOptions,
	ParsedButtonResponse,
	WAMessage,
	WAMessageContent,
	WAMessageKey
} from '../Types'
import type { ILogger } from '../Utils/logger'
import { downloadMediaMessage, getContentType, getDevice } from '../Utils/messages'
import { isJidGroup, isJidNewsletter, isLidUser, isPnUser, jidNormalizedUser, STORIES_JID } from '../WABinary'

export type SerializerSocketContext = {
	authState?: {
		creds?: {
			me?: {
				id?: string
				lid?: string
				name?: string
			}
		}
	}
	signalRepository?: {
		lidMapping?: {
			getPNForLID?: (lid: string) => Promise<string | null>
			getLIDForPN?: (pn: string) => Promise<string | null>
		}
	}
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	readMessages?: (keys: WAMessageKey[]) => Promise<void>
	updateMediaMessage?: (message: WAMessage) => Promise<WAMessage>
	logger?: ILogger
	/** Optional observer invoked whenever `WiersectRouter` catches a handler/middleware error */
	onRouterError?: (error: unknown) => void
}

export type UnwrappedMessageResult = {
	content: WAMessageContent | undefined
	isViewOnce: boolean
	isEdited: boolean
}

export type QuotedMessage = {
	id: string
	chat: string
	sender: string
	fromMe: boolean
	type: MessageType | undefined
	content: WAMessageContent | undefined
	text: string
	isMedia: boolean
	isViewOnce: boolean
	mimetype: string | undefined
	mentions: string[]
	fakeObj: WAMessage
	download: () => Promise<Buffer>
	delete: () => Promise<WAMessage | undefined>
	react: (emoji: string) => Promise<WAMessage | undefined>
	forward: (
		targetJid: string,
		force?: boolean,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
}

export type SerializedMessage = {
	raw: WAMessage
	key: WAMessageKey
	id: string
	chat: string
	isGroup: boolean
	isNewsletter: boolean
	isStatus: boolean
	fromMe: boolean
	sender: string
	senderAlt: string | undefined
	/** Resolved phone-number JID (`@s.whatsapp.net`) of the sender when available (including via LID mapping) */
	senderPn: string | undefined
	/** Resolved LID JID (`@lid`) of the sender when available */
	senderLid: string | undefined
	pushName: string | undefined
	device: ReturnType<typeof getDevice>
	type: MessageType | undefined
	content: WAMessageContent | undefined
	isViewOnce: boolean
	isEdited: boolean
	isMedia: boolean
	mimetype: string | undefined
	text: string
	button: ParsedButtonResponse | undefined
	buttonId: string | undefined
	buttonText: string | undefined
	mentions: string[]
	expiration: number | undefined
	timestamp: number
	quoted: QuotedMessage | undefined
	reply: (content: string | AnyMessageContent, options?: MiscMessageGenerationOptions) => Promise<WAMessage | undefined>
	react: (emoji: string) => Promise<WAMessage | undefined>
	edit: (newText: string, options?: MiscMessageGenerationOptions) => Promise<WAMessage | undefined>
	delete: () => Promise<WAMessage | undefined>
	forward: (
		targetJid: string,
		force?: boolean,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	pin: (time?: 86400 | 604800 | 2592000) => Promise<WAMessage | undefined>
	unpin: () => Promise<WAMessage | undefined>
	markRead: () => Promise<void>
	download: () => Promise<Buffer>
}

const MEDIA_MESSAGE_TYPES = new Set<MessageType>([
	'imageMessage',
	'videoMessage',
	'ptvMessage',
	'audioMessage',
	'documentMessage',
	'stickerMessage'
])

const toTimestampNumber = (value: unknown): number => {
	if (typeof value === 'number') {
		return value
	}

	if (typeof value === 'bigint') {
		return Number(value)
	}

	if (typeof value === 'string' && value.trim()) {
		const parsed = Number(value)
		return Number.isFinite(parsed) ? parsed : 0
	}

	if (value && typeof value === 'object' && 'toNumber' in value && typeof value.toNumber === 'function') {
		return Number((value as { toNumber: () => number }).toNumber())
	}

	return 0
}

/**
 * Unwraps nested WhatsApp future-proof container messages (`ephemeralMessage`, `viewOnceMessage*`,
 * `editedMessage`, `documentWithCaptionMessage`, `lottieStickerMessage`, `groupStatusMessageV2`,
 * `associatedChildMessage`) and reports whether the message was view-once or edited.
 */
export const unwrapMessageContent = (content: proto.IMessage | null | undefined): UnwrappedMessageResult => {
	if (!content) {
		return { content: undefined, isViewOnce: false, isEdited: false }
	}

	let current: proto.IMessage | null | undefined = content
	let isViewOnce = false
	let isEdited = false

	for (let i = 0; i < 8 && current; i++) {
		if (current.viewOnceMessage?.message) {
			isViewOnce = true
			current = current.viewOnceMessage.message
			continue
		}

		if (current.viewOnceMessageV2?.message) {
			isViewOnce = true
			current = current.viewOnceMessageV2.message
			continue
		}

		if (current.viewOnceMessageV2Extension?.message) {
			isViewOnce = true
			current = current.viewOnceMessageV2Extension.message
			continue
		}

		if (current.ephemeralMessage?.message) {
			current = current.ephemeralMessage.message
			continue
		}

		if (current.documentWithCaptionMessage?.message) {
			current = current.documentWithCaptionMessage.message
			continue
		}

		if (current.editedMessage?.message) {
			isEdited = true
			current = current.editedMessage.message
			continue
		}

		if (current.protocolMessage?.editedMessage) {
			isEdited = true
			current = current.protocolMessage.editedMessage
			continue
		}

		if (current.lottieStickerMessage?.message) {
			current = current.lottieStickerMessage.message
			continue
		}

		if (current.groupStatusMessage?.message) {
			current = current.groupStatusMessage.message
			continue
		}

		if (current.groupStatusMessageV2?.message) {
			current = current.groupStatusMessageV2.message
			continue
		}

		if (current.associatedChildMessage?.message) {
			current = current.associatedChildMessage.message
			continue
		}

		if (current.botInvokeMessage?.message) {
			current = current.botInvokeMessage.message
			continue
		}

		if (current.botForwardedMessage?.message) {
			current = current.botForwardedMessage.message
			continue
		}

		break
	}

	return {
		content: current ?? undefined,
		isViewOnce,
		isEdited
	}
}

const getContextInfoFromContent = (content: WAMessageContent | undefined): proto.IContextInfo | undefined => {
	if (!content) {
		return undefined
	}

	const type = getContentType(content)
	if (!type) {
		return undefined
	}

	const payload = content[type]
	if (payload && typeof payload === 'object' && 'contextInfo' in payload && payload.contextInfo) {
		return payload.contextInfo
	}

	return undefined
}

const getMimetypeFromContent = (content: WAMessageContent | undefined): string | undefined => {
	if (!content) {
		return undefined
	}

	const type = getContentType(content)
	if (!type) {
		return undefined
	}

	const payload = content[type]
	if (payload && typeof payload === 'object' && 'mimetype' in payload && typeof payload.mimetype === 'string') {
		return payload.mimetype
	}

	return undefined
}

/**
 * Extracts normalized display text from any WhatsApp message type (plain text, captions,
 * interactive/button/list replies, poll names, event names, and template bodies).
 */
export const extractMessageText = (content: proto.IMessage | null | undefined): string => {
	const button = getButtonResponse(content)
	if (button?.text) {
		return button.text
	}

	if (button?.id) {
		return button.id
	}

	const { content: unwrapped } = unwrapMessageContent(content)
	if (!unwrapped) {
		return ''
	}

	return (
		unwrapped.conversation ||
		unwrapped.extendedTextMessage?.text ||
		unwrapped.imageMessage?.caption ||
		unwrapped.videoMessage?.caption ||
		unwrapped.ptvMessage?.caption ||
		unwrapped.documentMessage?.caption ||
		unwrapped.interactiveMessage?.body?.text ||
		unwrapped.buttonsMessage?.contentText ||
		unwrapped.listMessage?.description ||
		unwrapped.templateMessage?.hydratedTemplate?.hydratedContentText ||
		unwrapped.templateMessage?.hydratedFourRowTemplate?.hydratedContentText ||
		unwrapped.pollCreationMessage?.name ||
		unwrapped.pollCreationMessageV2?.name ||
		unwrapped.pollCreationMessageV3?.name ||
		unwrapped.pollCreationMessageV5?.name ||
		unwrapped.eventMessage?.name ||
		unwrapped.richResponseMessage?.submessages
			?.map(sub => sub.messageText || sub.latexMetadata?.text || '')
			.filter(Boolean)
			.join('\n') ||
		''
	)
}

const normalizeJidSafe = (jid: string | null | undefined): string => {
	if (!jid) {
		return ''
	}

	return jidNormalizedUser(jid) || jid
}

/**
 * Wraps a raw `WAMessage` into an ergonomic `SerializedMessage` with unwrapped content,
 * parsed button replies, quoted message inspection, and bound action helpers.
 */
export const serializeMessage = (sock: SerializerSocketContext, raw: WAMessage): SerializedMessage => {
	const key = raw.key
	const id = key.id || ''
	const rawChat = key.remoteJid || ''
	const chat = normalizeJidSafe(rawChat)
	const isGroup = Boolean(isJidGroup(chat))
	const isNewsletter = Boolean(isJidNewsletter(chat))
	const isStatus = chat === STORIES_JID
	const fromMe = Boolean(key.fromMe)

	const meId = normalizeJidSafe(sock.authState?.creds?.me?.id)
	const meLid = normalizeJidSafe(sock.authState?.creds?.me?.lid)
	const sender = fromMe ? meId : normalizeJidSafe(isGroup || isStatus ? key.participant || rawChat : rawChat)
	const rawAlt = key.participantAlt || key.remoteJidAlt || undefined
	const senderAlt = rawAlt ? normalizeJidSafe(rawAlt) : undefined
	const senderPn = fromMe
		? isPnUser(meId)
			? meId
			: undefined
		: isPnUser(sender)
			? sender
			: senderAlt && isPnUser(senderAlt)
				? senderAlt
				: undefined
	const senderLid = fromMe
		? meLid && isLidUser(meLid)
			? meLid
			: undefined
		: isLidUser(sender)
			? sender
			: senderAlt && isLidUser(senderAlt)
				? senderAlt
				: undefined

	const { content, isViewOnce, isEdited } = unwrapMessageContent(raw.message)
	const type = getContentType(content)
	const isMedia = Boolean(type && MEDIA_MESSAGE_TYPES.has(type))
	const mimetype = getMimetypeFromContent(content)
	const button = getButtonResponse(raw.message)
	const text = extractMessageText(raw.message)

	const contextInfo = getContextInfoFromContent(content)
	const mentions = (contextInfo?.mentionedJid ?? []).filter((jid): jid is string => Boolean(jid))
	const expiration = contextInfo?.expiration ?? undefined
	const timestamp = toTimestampNumber(raw.messageTimestamp)

	const downloadContext =
		sock.updateMediaMessage && sock.logger
			? { reuploadRequest: sock.updateMediaMessage, logger: sock.logger }
			: undefined

	let quoted: QuotedMessage | undefined
	if (contextInfo?.quotedMessage) {
		const quotedUnwrapped = unwrapMessageContent(contextInfo.quotedMessage)
		const quotedType = getContentType(quotedUnwrapped.content)
		const quotedChat = normalizeJidSafe(contextInfo.remoteJid || chat)
		const quotedSender = normalizeJidSafe(contextInfo.participant || '')
		const quotedFromMe = Boolean(quotedSender && ((meId && quotedSender === meId) || (meLid && quotedSender === meLid)))
		const quotedKey: WAMessageKey = {
			remoteJid: quotedChat,
			fromMe: quotedFromMe,
			id: contextInfo.stanzaId || '',
			...((isJidGroup(quotedChat) || quotedChat === STORIES_JID) && quotedSender ? { participant: quotedSender } : {})
		}
		const fakeObj: WAMessage = {
			key: quotedKey,
			message: quotedUnwrapped.content
		}
		const quotedCtxInfo = getContextInfoFromContent(quotedUnwrapped.content)

		quoted = {
			id: contextInfo.stanzaId || '',
			chat: quotedChat,
			sender: quotedSender,
			fromMe: quotedFromMe,
			type: quotedType,
			content: quotedUnwrapped.content,
			text: extractMessageText(contextInfo.quotedMessage),
			isMedia: Boolean(quotedType && MEDIA_MESSAGE_TYPES.has(quotedType)),
			isViewOnce: quotedUnwrapped.isViewOnce,
			mimetype: getMimetypeFromContent(quotedUnwrapped.content),
			mentions: (quotedCtxInfo?.mentionedJid ?? []).filter((jid): jid is string => Boolean(jid)),
			fakeObj,
			download: () => downloadMediaMessage(fakeObj, 'buffer', {}, downloadContext),
			delete: () => sock.sendMessage(quotedChat, { delete: quotedKey }),
			react: (emoji: string) => sock.sendMessage(quotedChat, { react: { text: emoji, key: quotedKey } }),
			forward: (targetJid: string, force?: boolean, options?: MiscMessageGenerationOptions) =>
				sock.sendMessage(targetJid, { forward: fakeObj, force }, options)
		}
	}

	return {
		raw,
		key,
		id,
		chat,
		isGroup,
		isNewsletter,
		isStatus,
		fromMe,
		sender,
		senderAlt,
		senderPn,
		senderLid,
		pushName: raw.pushName || undefined,
		device: getDevice(id),
		type,
		content,
		isViewOnce,
		isEdited,
		isMedia,
		mimetype,
		text,
		button,
		buttonId: button?.id,
		buttonText: button?.text,
		mentions,
		expiration,
		timestamp,
		quoted,
		reply: (replyContent: string | AnyMessageContent, options?: MiscMessageGenerationOptions) => {
			const payload: AnyMessageContent = typeof replyContent === 'string' ? { text: replyContent } : replyContent
			return sock.sendMessage(chat, payload, {
				quoted: raw,
				priority: 'high',
				...(expiration ? { ephemeralExpiration: expiration } : {}),
				...options
			})
		},
		react: (emoji: string) => sock.sendMessage(chat, { react: { text: emoji, key } }),
		edit: (newText: string, options?: MiscMessageGenerationOptions) =>
			sock.sendMessage(chat, { text: newText, edit: key }, options),
		delete: () => sock.sendMessage(chat, { delete: key }),
		forward: (targetJid: string, force?: boolean, options?: MiscMessageGenerationOptions) =>
			sock.sendMessage(targetJid, { forward: raw, force }, options),
		pin: (time: 86400 | 604800 | 2592000 = 86400) =>
			sock.sendMessage(chat, { pin: key, type: proto.PinInChat.Type.PIN_FOR_ALL, time }),
		unpin: () => sock.sendMessage(chat, { pin: key, type: proto.PinInChat.Type.UNPIN_FOR_ALL }),
		markRead: () => (sock.readMessages ? sock.readMessages([key]) : Promise.resolve()),
		download: () =>
			downloadMediaMessage(
				content && content !== raw.message ? { ...raw, message: content } : raw,
				'buffer',
				{},
				downloadContext
			)
	}
}

/**
 * Enriches a `SerializedMessage` with `senderPn` by querying `signalRepository.lidMapping.getPNForLID()`
 * whenever the sender arrived as an `@lid` without an inline phone-number alternate JID.
 */
export const resolveMessageSenderPn = async (
	sock: SerializerSocketContext,
	msg: SerializedMessage
): Promise<SerializedMessage> => {
	if (msg.senderPn || !msg.senderLid || !sock.signalRepository?.lidMapping?.getPNForLID) {
		return msg
	}

	const mapped = await sock.signalRepository.lidMapping.getPNForLID(msg.senderLid).catch(() => null)
	if (mapped) {
		const normPn = normalizeJidSafe(mapped)
		if (normPn) {
			msg.senderPn = normPn
			if (!msg.senderAlt) {
				msg.senderAlt = normPn
			}
		}
	}

	return msg
}
