import type { proto } from 'protococktail'
import type { ParsedButtonResponse, WAMessageContent } from '../Types'

const unwrapFutureProof = (content: WAMessageContent | null | undefined): WAMessageContent | undefined => {
	if (!content) {
		return undefined
	}

	let current: WAMessageContent | null | undefined = content
	for (let i = 0; i < 5; i++) {
		if (current?.protocolMessage?.editedMessage) {
			current = current.protocolMessage.editedMessage
			continue
		}

		const inner: proto.Message.IFutureProofMessage | null | undefined =
			current?.ephemeralMessage ||
			current?.viewOnceMessage ||
			current?.documentWithCaptionMessage ||
			current?.viewOnceMessageV2 ||
			current?.viewOnceMessageV2Extension ||
			current?.editedMessage ||
			current?.associatedChildMessage ||
			current?.groupStatusMessage ||
			current?.groupStatusMessageV2
		if (!inner?.message) {
			break
		}

		current = inner.message
	}

	return current ?? undefined
}

/**
 * Extracts a normalized button click payload from any incoming WhatsApp button,
 * template, list, or native-flow interactive response message.
 */
export const getButtonResponse = (content: WAMessageContent | null | undefined): ParsedButtonResponse | undefined => {
	const msg = unwrapFutureProof(content)
	if (!msg) {
		return undefined
	}

	if (msg.buttonsResponseMessage) {
		return {
			type: 'buttons',
			id: msg.buttonsResponseMessage.selectedButtonId ?? undefined,
			text: msg.buttonsResponseMessage.selectedDisplayText ?? undefined
		}
	}

	if (msg.templateButtonReplyMessage) {
		return {
			type: 'template',
			id: msg.templateButtonReplyMessage.selectedId ?? undefined,
			text: msg.templateButtonReplyMessage.selectedDisplayText ?? undefined
		}
	}

	if (msg.listResponseMessage) {
		return {
			type: 'list',
			id: msg.listResponseMessage.singleSelectReply?.selectedRowId ?? undefined,
			text: msg.listResponseMessage.title ?? undefined,
			description: msg.listResponseMessage.description ?? undefined
		}
	}

	if (msg.interactiveResponseMessage?.nativeFlowResponseMessage) {
		const flow = msg.interactiveResponseMessage.nativeFlowResponseMessage
		let params: Record<string, unknown> | undefined
		if (flow.paramsJson) {
			try {
				const parsed: unknown = JSON.parse(flow.paramsJson)
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					params = parsed as Record<string, unknown>
				}
			} catch {
				// Leave params undefined when the client sends non-JSON flow parameters
			}
		}

		const paramId =
			typeof params?.id === 'string'
				? params.id
				: typeof params?.selected_id === 'string'
					? params.selected_id
					: typeof params?.selectedRowId === 'string'
						? params.selectedRowId
						: undefined
		const paramText = typeof params?.display_text === 'string' ? params.display_text : undefined
		const paramDescription = typeof params?.description === 'string' ? params.description : undefined

		return {
			type: 'native_flow',
			id: paramId,
			text: msg.interactiveResponseMessage.body?.text ?? paramText,
			description: paramDescription,
			name: flow.name ?? undefined,
			params
		}
	}

	return undefined
}
