import { proto } from 'protococktail'
import type {
	AnyMediaMessageContent,
	InteractiveHeaderInput,
	InteractiveNativeFlowOptions,
	LegacyButtonInput,
	MessageContentGenerationOptions,
	NativeFlowButtonInput,
	TemplateButtonInput
} from '../Types'

export type MediaPreparer = (
	message: AnyMediaMessageContent,
	options: MessageContentGenerationOptions
) => Promise<proto.Message>

/**
 * Converts ergonomic or raw button definitions into a WhatsApp NativeFlowMessage payload.
 */
export const prepareNativeFlowButtons = (
	buttons: NativeFlowButtonInput[],
	opts?: Pick<InteractiveNativeFlowOptions, 'messageParamsJson' | 'offer' | 'bottomSheet'>
): proto.Message.InteractiveMessage.INativeFlowMessage => {
	const mappedButtons: proto.Message.InteractiveMessage.NativeFlowMessage.INativeFlowButton[] = buttons.map(button => {
		if ('name' in button && 'buttonParamsJson' in button) {
			return {
				name: button.name,
				buttonParamsJson: button.buttonParamsJson
			}
		}

		const icon = 'icon' in button && button.icon ? button.icon.toUpperCase() : undefined
		if ('id' in button) {
			return {
				name: 'quick_reply',
				buttonParamsJson: JSON.stringify({
					display_text: button.text,
					id: button.id,
					...(icon ? { icon } : {})
				})
			}
		}

		if ('url' in button) {
			return {
				name: 'cta_url',
				buttonParamsJson: JSON.stringify({
					display_text: button.text,
					url: button.url,
					merchant_url: button.merchantUrl ?? button.url,
					...(button.webviewInteraction !== undefined ? { webview_interaction: button.webviewInteraction } : {}),
					...(icon ? { icon } : {})
				})
			}
		}

		if ('copy' in button) {
			return {
				name: 'cta_copy',
				buttonParamsJson: JSON.stringify({
					display_text: button.text,
					copy_code: button.copy,
					...(icon ? { icon } : {})
				})
			}
		}

		if ('call' in button) {
			return {
				name: 'cta_call',
				buttonParamsJson: JSON.stringify({
					display_text: button.text,
					phone_number: button.call,
					...(icon ? { icon } : {})
				})
			}
		}

		return {
			name: 'single_select',
			buttonParamsJson: JSON.stringify({
				title: button.text,
				sections: button.sections,
				...(icon ? { icon } : {})
			})
		}
	})

	let messageParamsJson = opts?.messageParamsJson
	if (!messageParamsJson && (opts?.offer || opts?.bottomSheet)) {
		const params: Record<string, unknown> = {}
		if (opts.offer) {
			params.limited_time_offer = {
				text: opts.offer.text,
				...(opts.offer.url ? { url: opts.offer.url } : {}),
				...(opts.offer.copyCode ? { copy_code: opts.offer.copyCode } : {}),
				...(opts.offer.expirationTime !== undefined ? { expiration_time: opts.offer.expirationTime } : {})
			}
		}

		if (opts.bottomSheet) {
			params.bottom_sheet = {
				in_thread_buttons_limit: opts.bottomSheet.inThreadButtonsLimit ?? 1,
				divider_indices: Array.from({ length: mappedButtons.length }, (_, index) => index),
				list_title: opts.bottomSheet.listTitle ?? 'Select Options',
				button_title: opts.bottomSheet.buttonTitle
			}
		}

		messageParamsJson = JSON.stringify(params)
	}

	return {
		buttons: mappedButtons,
		...(messageParamsJson ? { messageParamsJson } : {})
	}
}

export const prepareInteractiveHeaderMedia = async (
	input: InteractiveHeaderInput,
	options: MessageContentGenerationOptions,
	prepareMedia: MediaPreparer
): Promise<Partial<proto.IMessage>> => {
	const jpegThumbnail =
		typeof input.jpegThumbnail === 'string'
			? input.jpegThumbnail
			: input.jpegThumbnail instanceof Uint8Array
				? Buffer.from(
						input.jpegThumbnail.buffer,
						input.jpegThumbnail.byteOffset,
						input.jpegThumbnail.byteLength
					).toString('base64')
				: undefined
	if (input.image) {
		return prepareMedia(
			{
				image: input.image,
				caption: input.caption,
				jpegThumbnail
			},
			options
		)
	}

	if (input.video) {
		return prepareMedia(
			{
				video: input.video,
				caption: input.caption,
				gifPlayback: input.gifPlayback,
				jpegThumbnail
			},
			options
		)
	}

	if (input.document) {
		return prepareMedia(
			{
				document: input.document,
				mimetype: input.mimetype || 'application/pdf',
				fileName: input.fileName,
				caption: input.caption
			},
			options
		)
	}

	if (input.location) {
		return {
			locationMessage: proto.Message.LocationMessage.create(input.location)
		}
	}

	if (input.product) {
		const { imageMessage } = await prepareMedia({ image: input.product.productImage }, options)
		return {
			productMessage: proto.Message.ProductMessage.create({
				product: {
					...input.product,
					productImage: imageMessage
				},
				businessOwnerJid: input.businessOwnerJid
			})
		}
	}

	return {}
}

export const mapLegacyButtons = (buttons: LegacyButtonInput[]): proto.Message.ButtonsMessage.IButton[] => {
	const ButtonType = proto.Message.ButtonsMessage.Button.Type
	return buttons.map(button => {
		if ('sections' in button) {
			return {
				nativeFlowInfo: {
					name: 'single_select',
					paramsJson: JSON.stringify({
						title: button.text,
						sections: button.sections
					})
				},
				type: ButtonType.NATIVE_FLOW
			}
		}

		if ('name' in button && 'paramsJson' in button) {
			return {
				nativeFlowInfo: {
					name: button.name,
					paramsJson: button.paramsJson
				},
				type: ButtonType.NATIVE_FLOW
			}
		}

		if ('buttonId' in button) {
			return {
				buttonId: button.buttonId,
				buttonText: typeof button.buttonText === 'string' ? { displayText: button.buttonText } : button.buttonText,
				type: button.type ?? (button.nativeFlowInfo ? ButtonType.NATIVE_FLOW : ButtonType.RESPONSE),
				...(button.nativeFlowInfo ? { nativeFlowInfo: button.nativeFlowInfo } : {})
			}
		}

		return {
			buttonId: button.id,
			buttonText: { displayText: button.text },
			type: button.type ?? ButtonType.RESPONSE
		}
	})
}

export const mapTemplateButtons = (buttons: TemplateButtonInput[]): proto.IHydratedTemplateButton[] => {
	return buttons.map((button, index) => {
		if ('id' in button && 'text' in button) {
			return {
				index: button.index ?? index + 1,
				quickReplyButton: {
					displayText: button.text,
					id: button.id
				}
			}
		}

		if ('url' in button && 'text' in button) {
			return {
				index: button.index ?? index + 1,
				urlButton: {
					displayText: button.text,
					url: button.url
				}
			}
		}

		if ('call' in button && 'text' in button) {
			return {
				index: button.index ?? index + 1,
				callButton: {
					displayText: button.text,
					phoneNumber: button.call
				}
			}
		}

		return {
			...button,
			index: button.index ?? index + 1
		}
	})
}

export const buildInteractiveMessagePayload = async (
	input: InteractiveHeaderInput & InteractiveNativeFlowOptions,
	buttons: NativeFlowButtonInput[],
	options: MessageContentGenerationOptions,
	prepareMedia: MediaPreparer
): Promise<proto.Message.IInteractiveMessage> => {
	const headerMedia = await prepareInteractiveHeaderMedia(input, options, prepareMedia)
	const hasMedia = Boolean(
		headerMedia.imageMessage ||
		headerMedia.videoMessage ||
		headerMedia.documentMessage ||
		headerMedia.locationMessage ||
		headerMedia.productMessage
	)
	const hasMediaAttachment = hasMedia || input.jpegThumbnail instanceof Uint8Array

	const interactiveMessage: proto.Message.IInteractiveMessage = {
		nativeFlowMessage: prepareNativeFlowButtons(buttons, {
			messageParamsJson: input.messageParamsJson,
			offer: input.offer,
			bottomSheet: input.bottomSheet
		})
	}

	const bodyText = input.text ?? input.caption
	if (bodyText !== undefined) {
		interactiveMessage.body = { text: bodyText }
	}

	if (input.title || input.subtitle || hasMediaAttachment) {
		interactiveMessage.header = {
			...(input.title !== undefined ? { title: input.title } : {}),
			...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
			hasMediaAttachment,
			...(headerMedia.imageMessage ? { imageMessage: headerMedia.imageMessage } : {}),
			...(headerMedia.videoMessage ? { videoMessage: headerMedia.videoMessage } : {}),
			...(headerMedia.documentMessage ? { documentMessage: headerMedia.documentMessage } : {}),
			...(headerMedia.locationMessage ? { locationMessage: headerMedia.locationMessage } : {}),
			...(headerMedia.productMessage ? { productMessage: headerMedia.productMessage } : {}),
			...(!hasMedia && input.jpegThumbnail instanceof Uint8Array ? { jpegThumbnail: input.jpegThumbnail } : {})
		}
	}

	if (input.footer !== undefined) {
		interactiveMessage.footer = { text: input.footer }
	}

	return interactiveMessage
}
