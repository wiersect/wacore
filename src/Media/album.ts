import { Boom } from '@hapi/boom'
import type { proto } from 'protococktail'
import type { AnyMessageContent, MiscMessageGenerationOptions, WAMediaUpload, WAMessage } from '../Types'
import { delay } from '../Utils/generics'

export type AlbumItemInput =
	| {
			image: WAMediaUpload
			caption?: string
			jpegThumbnail?: string
			mentions?: string[]
			contextInfo?: proto.IContextInfo
	  }
	| {
			video: WAMediaUpload
			caption?: string
			gifPlayback?: boolean
			jpegThumbnail?: string
			mentions?: string[]
			contextInfo?: proto.IContextInfo
	  }

export type SendAlbumOptions = MiscMessageGenerationOptions & {
	/** Delay in milliseconds between child media items (default: 300ms) */
	delayMs?: number
}

export type AlbumSendResult = {
	parent: WAMessage
	messages: WAMessage[]
}

export type AlbumCapableSocket = {
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
}

/**
 * Sends a multi-item photo/video album by first creating the parent `albumMessage`
 * and then sending each media child linked via `MEDIA_ALBUM` association.
 */
export const sendAlbumMessage = async (
	sock: AlbumCapableSocket,
	jid: string,
	items: AlbumItemInput[],
	options: SendAlbumOptions = {}
): Promise<AlbumSendResult> => {
	if (!Array.isArray(items) || items.length === 0) {
		throw new Boom('Album requires at least 1 image or video item', { statusCode: 400 })
	}

	const expectedImageCount = items.filter(item => 'image' in item).length
	const expectedVideoCount = items.filter(item => 'video' in item).length
	if (expectedImageCount + expectedVideoCount === 0) {
		throw new Boom('Album items must contain either an "image" or "video" property', { statusCode: 400 })
	}

	const { delayMs = 300, ...baseOptions } = options

	const parent = await sock.sendMessage(
		jid,
		{
			album: {
				expectedImageCount,
				expectedVideoCount
			}
		},
		baseOptions
	)

	if (!parent) {
		throw new Boom('Failed to create album parent message', { statusCode: 500 })
	}

	const sentMessages: WAMessage[] = []
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!
		if (delayMs > 0 && i > 0) {
			await delay(delayMs)
		}

		const childMsg = await sock.sendMessage(
			jid,
			{
				...item,
				association: {
					type: 'MEDIA_ALBUM',
					parent: parent.key
				}
			},
			{
				...baseOptions,
				messageId: undefined
			}
		)

		if (childMsg) {
			sentMessages.push(childMsg)
		}
	}

	return {
		parent,
		messages: sentMessages
	}
}
