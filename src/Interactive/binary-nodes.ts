import { randomBytes } from 'crypto'
import type { proto } from 'protococktail'
import type { BinaryNode, BinaryNodeAttributes } from '../WABinary/types'

const SPECIAL_NATIVE_FLOWS = new Set([
	'mpm',
	'cta_catalog',
	'send_location',
	'call_permission_request',
	'wa_payment_transaction_details',
	'automated_greeting_message_view_catalog',
	'form_message',
	'payment_key_info',
	'galaxy_message'
])

const UNVERSIONED_NATIVE_FLOWS = new Set(['form_message', 'payment_key_info'])

const DECISION_SOURCE_CONTENT: BinaryNode[] = [
	{
		tag: 'decision_source',
		attrs: { value: 'df' }
	}
]

const LIST_TYPE_CONTENT: BinaryNode = {
	tag: 'list',
	attrs: { v: '2', type: 'product_list' }
}

const NATIVE_FLOW_ATTRIBUTE: BinaryNodeAttributes = { type: 'native_flow', v: '1' }

const MIXED_NATIVE_FLOW: BinaryNode = {
	tag: 'interactive',
	attrs: NATIVE_FLOW_ATTRIBUTE,
	content: [
		{
			tag: 'native_flow',
			attrs: { v: '9', name: 'mixed' }
		}
	]
}

/**
 * Returns true when the normalized message payload carries interactive/button
 * structures that require a `<biz>` binary node on the outgoing stanza.
 */
export const shouldIncludeBizBinaryNode = (message: proto.IMessage | undefined): boolean => {
	if (!message) {
		return false
	}

	return Boolean(
		message.buttonsMessage ||
		message.listMessage ||
		message.templateMessage ||
		message.interactiveMessage?.nativeFlowMessage ||
		message.interactiveMessage?.carouselMessage ||
		message.interactiveMessage?.shopStorefrontMessage ||
		message.interactiveMessage?.collectionMessage
	)
}

/**
 * Builds the `<biz>` binary node required by WhatsApp servers and clients to
 * render interactive buttons, lists, carousels, and templates.
 */
export const getBizBinaryNode = (message: proto.IMessage): BinaryNode => {
	const flowMsg =
		message.interactiveMessage?.nativeFlowMessage ??
		message.templateMessage?.interactiveMessageTemplate?.nativeFlowMessage ??
		message.interactiveMessage?.carouselMessage?.cards?.[0]?.nativeFlowMessage
	const firstButtonName = flowMsg?.buttons?.[0]?.name ?? undefined

	const qualityContent: BinaryNode = {
		tag: 'quality_control',
		attrs: {
			decision_id: randomBytes(20).toString('hex'),
			source_type: 'third_party'
		},
		content: DECISION_SOURCE_CONTENT
	}

	const bizAttributes: BinaryNodeAttributes = {
		actual_actors: '2',
		host_storage: '2',
		privacy_mode_ts: String(Math.floor(Date.now() / 1000))
	}

	if (firstButtonName === 'review_and_pay' || firstButtonName === 'payment_info') {
		bizAttributes.native_flow_name = firstButtonName === 'review_and_pay' ? 'order_details' : firstButtonName
		return {
			tag: 'biz',
			attrs: bizAttributes,
			content: [qualityContent]
		}
	}

	if (firstButtonName && SPECIAL_NATIVE_FLOWS.has(firstButtonName)) {
		return {
			tag: 'biz',
			attrs: bizAttributes,
			content: [
				{
					tag: 'interactive',
					attrs: NATIVE_FLOW_ATTRIBUTE,
					content: [
						{
							tag: 'native_flow',
							attrs: UNVERSIONED_NATIVE_FLOWS.has(firstButtonName)
								? { name: firstButtonName }
								: { v: '2', name: firstButtonName }
						}
					]
				},
				qualityContent
			]
		}
	}

	if (flowMsg || message.buttonsMessage || message.templateMessage || message.interactiveMessage?.carouselMessage) {
		return {
			tag: 'biz',
			attrs: bizAttributes,
			content: [MIXED_NATIVE_FLOW, qualityContent]
		}
	}

	if (message.listMessage) {
		return {
			tag: 'biz',
			attrs: bizAttributes,
			content: [LIST_TYPE_CONTENT, qualityContent]
		}
	}

	return {
		tag: 'biz',
		attrs: bizAttributes,
		content: [qualityContent]
	}
}

/** Returns true when a node list already carries the business-bot marker node. */
export const hasBizBotNode = (nodeContent: BinaryNode[] | undefined): boolean => {
	if (!Array.isArray(nodeContent)) {
		return false
	}

	return nodeContent.some(node => node?.tag === 'bot' && node?.attrs?.biz_bot === '1')
}
