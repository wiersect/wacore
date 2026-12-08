import { proto } from 'protococktail'
import type { Readable } from 'stream'
import type { URL } from 'url'
import type { MediaType } from '../Defaults'
import type { ILogger } from '../Utils/logger'
import type { BinaryNode } from '../WABinary'
import type { GroupMetadata } from './GroupMetadata'
import type { WAMessageAssociationType } from './MessageAssociation'
import type { CacheStore } from './Socket'

// export the WAMessage Prototypes
export { proto as WAProto }
export type { WAMessageAssociationType } from './MessageAssociation'
export type WAMessage = proto.IWebMessageInfo & {
	key: WAMessageKey
	messageStubParameters?: any
	category?: string
	retryCount?: number
}
export type WAMessageContent = proto.IMessage
export type WAContactMessage = proto.Message.IContactMessage
export type WAContactsArrayMessage = proto.Message.IContactsArrayMessage
export type WAMessageKey = proto.IMessageKey & {
	remoteJidAlt?: string
	remoteJidUsername?: string
	participantAlt?: string
	participantUsername?: string
	server_id?: string
	addressingMode?: string
	isViewOnce?: boolean // TODO: remove out of the message key, place in WebMessageInfo
}
export type WATextMessage = proto.Message.IExtendedTextMessage
export type WAContextInfo = proto.IContextInfo
export type WALocationMessage = proto.Message.ILocationMessage
export type WAGenericMediaMessage =
	| proto.Message.IVideoMessage
	| proto.Message.IImageMessage
	| proto.Message.IAudioMessage
	| proto.Message.IDocumentMessage
	| proto.Message.IStickerMessage
export const WAMessageStubType = proto.WebMessageInfo.StubType
export const WAMessageStatus = proto.WebMessageInfo.Status
export type WAMediaPayloadURL = { url: URL | string }
export type WAMediaPayloadStream = { stream: Readable }
export type WAMediaUpload = Buffer | WAMediaPayloadStream | WAMediaPayloadURL
/** Set of message types that are supported by the library */
export type MessageType = keyof proto.Message

export enum WAMessageAddressingMode {
	PN = 'pn',
	LID = 'lid'
}

export type MessageWithContextInfo =
	| 'imageMessage'
	| 'contactMessage'
	| 'locationMessage'
	| 'extendedTextMessage'
	| 'documentMessage'
	| 'audioMessage'
	| 'videoMessage'
	| 'ptvMessage'
	| 'call'
	| 'contactsArrayMessage'
	| 'liveLocationMessage'
	| 'templateMessage'
	| 'stickerMessage'
	| 'groupInviteMessage'
	| 'templateButtonReplyMessage'
	| 'productMessage'
	| 'listMessage'
	| 'orderMessage'
	| 'listResponseMessage'
	| 'buttonsMessage'
	| 'buttonsResponseMessage'
	| 'interactiveMessage'
	| 'interactiveResponseMessage'
	| 'pollCreationMessage'
	| 'pollCreationMessageV2'
	| 'pollCreationMessageV3'
	| 'pollCreationMessageV5'
	| 'requestPhoneNumberMessage'
	| 'messageHistoryBundle'
	| 'eventMessage'
	| 'newsletterAdminInviteMessage'
	| 'albumMessage'
	| 'stickerPackMessage'
	| 'pollResultSnapshotMessage'
	| 'messageHistoryNotice'

export type DownloadableMessage = { mediaKey?: Uint8Array | null; directPath?: string | null; url?: string | null }

export type MessageReceiptType =
	'read' | 'read-self' | 'hist_sync' | 'peer_msg' | 'sender' | 'inactive' | 'played' | undefined

export type MediaConnInfo = {
	auth: string
	ttl: number
	hosts: { hostname: string; maxContentLengthBytes: number }[]
	fetchDate: Date
}

export interface WAUrlInfo {
	'canonical-url': string
	'matched-text': string
	title: string
	description?: string
	jpegThumbnail?: Buffer
	highQualityThumbnail?: proto.Message.IImageMessage
	originalThumbnailUrl?: string
}

// types to generate WA messages
type Mentionable = {
	/** list of jids that are mentioned in the accompanying text */
	mentions?: string[]
	/** mention all */
	mentionAll?: boolean
}
type Contextable = {
	/** add contextInfo to the message */
	contextInfo?: proto.IContextInfo
}
type ViewOnce = {
	viewOnce?: boolean
}

type Editable = {
	edit?: WAMessageKey
}
type WithDimensions = {
	width?: number
	height?: number
}

export type PollMessageOptions = {
	name: string
	selectableCount?: number
	values: string[]
	/**
	 * Poll option type. Defaults to text options.
	 * `'IMAGE'` makes an image poll: pass `optionImageHashes`, then send each option image
	 * with a `MEDIA_POLL` association to the poll.
	 */
	contentType?: 'TEXT' | 'IMAGE'
	/** Required when `contentType` is `'IMAGE'`. SHA-256 digest of each option image, in the same order as values. WhatsApp Web uses these to match the images to their options. */
	optionImageHashes?: Uint8Array[]
	/** 32 byte message secret to encrypt poll selections */
	messageSecret?: Uint8Array
	toAnnouncementGroup?: boolean
}

export type EventMessageOptions = {
	name: string
	description?: string
	startDate: Date
	endDate?: Date
	location?: WALocationMessage
	call?: 'audio' | 'video'
	isCancelled?: boolean
	isScheduleCall?: boolean
	extraGuestsAllowed?: boolean
	messageSecret?: Uint8Array
}

export type AlbumMessageOptions = {
	/** Number of images expected in the album */
	expectedImageCount?: number
	/** Number of videos expected in the album */
	expectedVideoCount?: number
}

export type AlbumMediaItem =
	| ({
			image: WAMediaUpload
			caption?: string
			jpegThumbnail?: string
	  } & Mentionable &
			Contextable)
	| ({
			video: WAMediaUpload
			caption?: string
			gifPlayback?: boolean
			jpegThumbnail?: string
	  } & Mentionable &
			Contextable)

type SharePhoneNumber = {
	sharePhoneNumber: boolean
}

type RequestPhoneNumber = {
	requestPhoneNumber: boolean
}

type AssociableMessage = {
	/** Link this message to a previously sent message by passing that message or its key. */
	association?: { type: WAMessageAssociationType; parent: WAMessageKey | WAMessage }
}

export type AnyMediaMessageContent = (
	| ({
			image: WAMediaUpload
			caption?: string
			jpegThumbnail?: string
	  } & Mentionable &
			Contextable &
			WithDimensions)
	| ({
			video: WAMediaUpload
			caption?: string
			gifPlayback?: boolean
			jpegThumbnail?: string
			/** if set to true, will send as a `video note` */
			ptv?: boolean
	  } & Mentionable &
			Contextable &
			WithDimensions)
	| ({
			audio: WAMediaUpload
			/** if set to true, will send as a `voice note` */
			ptt?: boolean
			/** optionally tell the duration of the audio */
			seconds?: number
			waveform?: Uint8Array
	  } & Contextable)
	| ({
			sticker: WAMediaUpload
			isAnimated?: boolean
	  } & WithDimensions &
			Contextable)
	| ({
			document: WAMediaUpload
			mimetype: string
			fileName?: string
			caption?: string
	  } & Mentionable &
			Contextable)
) & { mimetype?: string } & Editable &
	AssociableMessage & {
		/** @deprecated Use `association: { type: 'MEDIA_ALBUM', parent: albumParentKey }` instead. */
		albumParentKey?: WAMessageKey
	}

export type ButtonReplyInfo = {
	displayText?: string
	id?: string
	index?: number
	rowId?: string
	description?: string
	nativeFlow?: {
		name: string
		paramsJson: string
		version?: number
	}
}

export type NativeFlowButtonInput =
	| {
			name: string
			buttonParamsJson: string
	  }
	| {
			id: string
			text: string
			icon?: string
	  }
	| {
			url: string
			text: string
			merchantUrl?: string
			webviewInteraction?: boolean
			icon?: string
	  }
	| {
			copy: string
			text: string
			icon?: string
	  }
	| {
			call: string
			text: string
			icon?: string
	  }
	| {
			sections: proto.Message.ListMessage.ISection[]
			text: string
			icon?: string
	  }

export type LegacyButtonInput =
	| {
			buttonId: string
			buttonText: proto.Message.ButtonsMessage.Button.IButtonText | string
			type?: proto.Message.ButtonsMessage.Button.Type
			nativeFlowInfo?: proto.Message.ButtonsMessage.Button.INativeFlowInfo
	  }
	| {
			id: string
			text: string
			type?: proto.Message.ButtonsMessage.Button.Type
	  }
	| {
			text: string
			sections: proto.Message.ListMessage.ISection[]
	  }
	| {
			name: string
			paramsJson: string
	  }

export type TemplateButtonInput =
	| proto.IHydratedTemplateButton
	| {
			id: string
			text: string
			index?: number
	  }
	| {
			url: string
			text: string
			index?: number
	  }
	| {
			call: string
			text: string
			index?: number
	  }

export type InteractiveHeaderInput = {
	text?: string
	caption?: string
	image?: WAMediaUpload
	video?: WAMediaUpload
	gifPlayback?: boolean
	document?: WAMediaUpload
	mimetype?: string
	fileName?: string
	location?: WALocationMessage
	product?: WASendableProduct
	businessOwnerJid?: string
	jpegThumbnail?: Buffer | Uint8Array | string
}

export type InteractiveOfferOptions = {
	text: string
	url?: string
	copyCode?: string
	expirationTime?: number
}

export type InteractiveBottomSheetOptions = {
	buttonTitle: string
	listTitle?: string
	inThreadButtonsLimit?: number
}

export type InteractiveNativeFlowOptions = {
	title?: string
	subtitle?: string
	footer?: string
	messageParamsJson?: string
	offer?: InteractiveOfferOptions
	bottomSheet?: InteractiveBottomSheetOptions
	/**
	 * Wrap `interactiveMessage` inside `templateMessage.interactiveMessageTemplate`.
	 * @warning WhatsApp servers may silently drop `templateMessage` wrappers sent from
	 * personal/companion Multi-Device (non-WABA) accounts in 1-on-1 chats. Leave `false`/omitted
	 * to send direct `interactiveMessage` payloads.
	 */
	interactiveAsTemplate?: boolean
}

export type CarouselCardInput = InteractiveHeaderInput & {
	title?: string
	subtitle?: string
	body?: string
	footer?: string
	buttons?: NativeFlowButtonInput[]
	interactiveButtons?: NativeFlowButtonInput[]
	nativeFlow?: NativeFlowButtonInput[]
}

export type ParsedButtonResponse = {
	type: 'buttons' | 'template' | 'list' | 'native_flow'
	id?: string
	text?: string
	description?: string
	name?: string
	params?: Record<string, unknown>
}

export type GroupInviteInfo = {
	inviteCode: string
	inviteExpiration: number
	text: string
	jid: string
	subject: string
}

export type WASendableProduct = Omit<proto.Message.ProductMessage.IProductSnapshot, 'productImage'> & {
	productImage: WAMediaUpload
}

export type AnyRegularMessageContent = (
	| ({
			text: string
			linkPreview?: WAUrlInfo | null
	  } & Mentionable &
			Contextable &
			Editable)
	| AnyMediaMessageContent
	| { event: EventMessageOptions }
	| ({
			poll: PollMessageOptions
	  } & Mentionable &
			Contextable &
			Editable)
	| ({
			album: AlbumMessageOptions | AlbumMediaItem[]
	  } & Contextable &
			Mentionable)
	| {
			contacts: {
				displayName?: string
				contacts: proto.Message.IContactMessage[]
			}
	  }
	| {
			location: WALocationMessage
	  }
	| { react: proto.Message.IReactionMessage }
	| {
			buttonReply: ButtonReplyInfo
			type: 'template' | 'plain' | 'interactive' | 'list'
	  }
	| ({
			buttons: LegacyButtonInput[]
			footer?: string
			headerType?: proto.Message.ButtonsMessage.HeaderType
	  } & InteractiveHeaderInput &
			Mentionable &
			Contextable)
	| ({
			sections: proto.Message.ListMessage.ISection[]
			buttonText: string
			text: string
			title?: string
			footer?: string
			listType?: proto.Message.ListMessage.ListType
	  } & Mentionable &
			Contextable)
	| ({
			templateButtons: TemplateButtonInput[]
			title?: string
			footer?: string
			templateId?: string
	  } & InteractiveHeaderInput &
			Mentionable &
			Contextable)
	| ({
			interactiveButtons: NativeFlowButtonInput[]
	  } & InteractiveHeaderInput &
			InteractiveNativeFlowOptions &
			Mentionable &
			Contextable)
	| ({
			nativeFlow: NativeFlowButtonInput[]
	  } & InteractiveHeaderInput &
			InteractiveNativeFlowOptions &
			Mentionable &
			Contextable)
	| ({
			cards: CarouselCardInput[]
			text?: string
			title?: string
			subtitle?: string
			footer?: string
			carouselCardType?: proto.Message.InteractiveMessage.CarouselMessage.CarouselCardType
	  } & Mentionable &
			Contextable)
	| ({
			interactiveMessage: proto.Message.IInteractiveMessage
			/**
			 * Wrap `interactiveMessage` inside `templateMessage.interactiveMessageTemplate`.
			 * @warning WhatsApp servers may silently drop `templateMessage` wrappers sent from
			 * personal/companion Multi-Device (non-WABA) accounts in 1-on-1 chats. Leave `false`/omitted
			 * to send direct `interactiveMessage` payloads.
			 */
			interactiveAsTemplate?: boolean
	  } & Mentionable &
			Contextable)
	| {
			groupInvite: GroupInviteInfo
	  }
	| {
			listReply: Omit<proto.Message.IListResponseMessage, 'contextInfo'>
	  }
	| {
			pin: WAMessageKey
			type: proto.PinInChat.Type
			/**
			 * 24 hours, 7 days, 30 days
			 */
			time?: 86400 | 604800 | 2592000
	  }
	| {
			product: WASendableProduct
			businessOwnerJid?: string
			body?: string
			footer?: string
	  }
	| SharePhoneNumber
	| RequestPhoneNumber
) &
	ViewOnce &
	AssociableMessage & {
		/** Attach the business-bot marker node and support payload on 1:1 chats */
		ai?: boolean
	}

export type AnyMessageContent =
	| AnyRegularMessageContent
	| ({
			forward: WAMessage
			force?: boolean
	  } & AssociableMessage)
	| {
			/** Delete your message or anyone's message in a group (admin required) */
			delete: WAMessageKey
	  }
	| {
			disappearingMessagesInChat: boolean | number
	  }
	| {
			limitSharing: boolean
	  }

export type GroupMetadataParticipants = Pick<GroupMetadata, 'participants'>

type MinimalRelayOptions = {
	/** override the message ID with a custom provided string */
	messageId?: string
	/** should we use group metadata cache, or fetch afresh from the server; default assumed to be "true" */
	useCachedGroupMetadata?: boolean
	/** Mark a newsletter post as subscriber-only. Omit for ordinary posts. */
	newsletterSubscriberOnly?: boolean
}

export type MessageRelayOptions = MinimalRelayOptions & {
	/** only send to a specific participant; used when a message decryption fails for a single user */
	participant?: { jid: string; count: number }
	/** additional attributes to add to the WA binary node */
	additionalAttributes?: { [_: string]: string }
	additionalNodes?: BinaryNode[]
	/** should we use the devices cache, or fetch afresh from the server; default assumed to be "true" */
	useUserDevicesCache?: boolean
	/** jid list of participants for status@broadcast */
	statusJidList?: string[]
	/** force attaching the <biz> binary node even when not inferred from the payload */
	addBizNode?: boolean
	/** attach the <bot biz_bot="1"/> marker node on 1:1 chats */
	ai?: boolean
}

export type MiscMessageGenerationOptions = MinimalRelayOptions & {
	/** optional, if you want to manually set the timestamp of the message */
	timestamp?: Date
	/** the message you want to quote */
	quoted?: WAMessage
	/** disappearing messages settings */
	ephemeralExpiration?: number | string
	/** timeout for media upload to WA server */
	mediaUploadTimeoutMs?: number
	/** jid list of participants for status@broadcast */
	statusJidList?: string[]
	/** additional attributes to add to the outgoing stanza */
	additionalAttributes?: { [_: string]: string }
	/** additional binary nodes to attach to the outgoing stanza */
	additionalNodes?: BinaryNode[]
	/** force attaching the <biz> binary node on the outgoing stanza */
	addBizNode?: boolean
	/** attach the <bot biz_bot="1"/> marker node and supportPayload on 1:1 chats */
	ai?: boolean
	/** delay in ms between child messages when sending an album array */
	albumDelayMs?: number
	/** outgoing send queue priority lane (`'high'` overtakes queued `'normal'`/`'low'` messages) */
	priority?: 'high' | 'normal' | 'low'
	/** backgroundcolor for status */
	backgroundColor?: string
	/** font type for status */
	font?: number
	/** if it is broadcast */
	broadcast?: boolean
}
export type MessageGenerationOptionsFromContent = MiscMessageGenerationOptions & {
	userJid: string
	userLid?: string
}

export type WAMediaUploadFunction = (
	encFilePath: string,
	opts: { fileEncSha256B64: string; mediaType: MediaType; timeoutMs?: number; newsletter?: boolean }
) => Promise<{ mediaUrl: string; directPath: string; meta_hmac?: string; ts?: number; fbid?: number; handle?: string }>

export type MediaGenerationOptions = {
	logger?: ILogger
	mediaTypeOverride?: MediaType
	upload: WAMediaUploadFunction
	/** cache media so it does not have to be uploaded again */
	mediaCache?: CacheStore

	mediaUploadTimeoutMs?: number

	options?: RequestInit

	backgroundColor?: string

	font?: number
}
export type MessageContentGenerationOptions = MediaGenerationOptions & {
	getUrlInfo?: (text: string) => Promise<WAUrlInfo | undefined>
	getProfilePicUrl?: (jid: string, type: 'image' | 'preview') => Promise<string | undefined>
	getCallLink?: (type: 'audio' | 'video', event?: { startTime: number }) => Promise<string | undefined>
	jid?: string
}
export type MessageGenerationOptions = MessageContentGenerationOptions & MessageGenerationOptionsFromContent

/**
 * Type of message upsert
 * 1. notify => notify the user, this message was just received
 * 2. append => append the message to the chat history, no notification required
 */
export type MessageUpsertType = 'append' | 'notify'

export type MessageUserReceipt = proto.IUserReceipt

export type WAMessageUpdate = { update: Partial<WAMessage>; key: WAMessageKey }

export type WAMessageCursor = { before: WAMessageKey | undefined } | { after: WAMessageKey | undefined }

export type MessageUserReceiptUpdate = { key: WAMessageKey; receipt: MessageUserReceipt }

export type MediaDecryptionKeyInfo = {
	iv: Uint8Array
	cipherKey: Uint8Array
	macKey?: Uint8Array
}

export type MinimalMessage = Pick<WAMessage, 'key' | 'messageTimestamp'>
