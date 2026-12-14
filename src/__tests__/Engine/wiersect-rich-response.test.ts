import { afterEach, describe, expect, it } from '@jest/globals'
import { proto } from 'protococktail'
import { gzipSync } from 'zlib'
import { WIERSECT_VERSION } from '../../Branding'
import {
	buildRichDataUri,
	createRichResponse,
	extractRichResponse,
	RICH_DEFAULT_BOT_JID,
	RICH_FORWARD_ORIGIN_META_AI,
	RICH_HTML_PRIMITIVE,
	RICH_MAX_HTML_BYTES
} from '../../Rich'
import { extractMessageText, unwrapMessageContent } from '../../Serializer'
import { createWiersectTestHarness } from '../../Testing'
import { normalizeMessageContent } from '../../Utils'

describe('@wiersect/wacore/rich — Rich Interactive HTML Apps & Meta AI Rich Responses', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('sends inline interactive HTML mini-apps via client.messages.sendRichHtml() with protobuf round-trip & size guards', async () => {
		expect(WIERSECT_VERSION).toBe('4.2.8')

		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		const jid = '628111222333@s.whatsapp.net'
		const gameHtml = `
			<div id="game"><h2>2048 Mini</h2><button onclick="spin()">Play</button></div>
			<script>function spin(){ document.getElementById('game').dataset.played = '1' }</script>
		`

		const sent = await harness.client.messages.sendRichHtml(jid, gameHtml, {
			title: 'Wiersect Arcade',
			footer: 'Ketuk untuk main langsung di chat',
			height: 460,
			scrollControls: true,
			trustedSources: ['https://cdn.example.com'],
			fallbackText: 'Buka di WhatsApp versi terbaru untuk bermain 2048.'
		})

		// Inline HTML defaults to bypassDownload: false (1 relay, preserving WhatsApp's trust prompt)
		expect(harness.relayed).toHaveLength(1)
		expect(sent.key.remoteJid).toBe(jid)

		const relayedMsg = harness.relayed[0]!.message
		// Full protobuf wire encode/decode verification
		const encoded = proto.Message.encode(proto.Message.create(relayedMsg)).finish()
		const decoded = proto.Message.decode(encoded)

		const rich = decoded.botForwardedMessage?.message?.richResponseMessage
		expect(rich).toBeDefined()
		expect(rich?.messageType).toBe(proto.AIRichResponseMessageType.AI_RICH_RESPONSE_TYPE_STANDARD)
		expect(rich?.contextInfo?.isForwarded).toBe(true)
		expect(rich?.contextInfo?.forwardOrigin).toBe(RICH_FORWARD_ORIGIN_META_AI)
		expect(rich?.contextInfo?.forwardedAiBotMessageInfo?.botJid).toBe(RICH_DEFAULT_BOT_JID)
		expect(decoded.messageContextInfo?.botMetadata?.messageDisclaimerText).toBe('Wiersect Arcade')

		// Parser extracts HTML payload, fixed-height wrapper, scroll controls, footer, and fallback text
		const parsed = extractRichResponse(decoded)
		expect(parsed).toBeDefined()
		expect(parsed?.isBotForwarded).toBe(true)
		expect(parsed?.htmlPayloads).toHaveLength(1)
		expect(parsed?.htmlPayloads[0]).toContain('height:460px')
		expect(parsed?.htmlPayloads[0]).toContain('#__wacore_wrap')
		expect(parsed?.htmlPayloads[0]).toContain('#__wacore_sc')
		expect(parsed?.htmlPayloads[0]).toContain('2048 Mini')
		expect(parsed?.sections[0]?.view_model?.primitive).toMatchObject({
			__typename: RICH_HTML_PRIMITIVE,
			trusted_sources: ['https://cdn.example.com']
		})
		expect(parsed?.sections[1]?.view_model?.primitive).toMatchObject({
			__typename: 'GenAIMetadataTextPrimitive',
			text: 'Ketuk untuk main langsung di chat'
		})
		expect(parsed?.fallbackText).toBe('Buka di WhatsApp versi terbaru untuk bermain 2048.')

		// Rejects empty HTML and oversized >1MB payloads cleanly
		await expect(harness.client.messages.sendRichHtml(jid, '   ')).rejects.toMatchObject({
			output: { statusCode: 400 }
		})
		const hugeHtml = '<div>' + 'a'.repeat(RICH_MAX_HTML_BYTES + 10) + '</div>'
		await expect(harness.client.messages.sendRichHtml(jid, hugeHtml)).rejects.toMatchObject({
			output: { statusCode: 413 }
		})
	})

	it('encrypts and uploads HTML artifacts via sendRichHtmlArtifact() with botMetadata.unifiedResponseMutation', async () => {
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		const jid = '628222333444@s.whatsapp.net'
		const result = await harness.client.messages.sendRichHtmlArtifact(
			jid,
			'<html><body><h1>Fruit Slot</h1></body></html>',
			{
				fileName: 'fruit-slot.html',
				title: 'Fruit Slot Artifact',
				fallbackText: 'Fruit Slot mini-app',
				footer: 'Encrypted HTML Artifact'
			}
		)

		expect(result.mediaId).toBeTruthy()
		expect(harness.relayed).toHaveLength(1)

		const relayedMsg = harness.relayed[0]!.message
		const mediaList = relayedMsg.messageContextInfo?.botMetadata?.unifiedResponseMutation?.mediaDetailsMetadataList
		expect(mediaList).toHaveLength(1)
		expect(mediaList?.[0]?.id).toBe(result.mediaId)
		expect(mediaList?.[0]?.previewMedia?.mimetype).toBe('text/html')
		expect(mediaList?.[0]?.previewMedia?.directPath).toContain('/v/t62.7119-24/')
		expect(mediaList?.[0]?.previewMedia?.mediaKey).toBeTruthy()
		expect(mediaList?.[0]?.previewMedia?.fileEncSha256).toBeTruthy()
		expect(mediaList?.[0]?.previewMedia?.fileSha256).toBeTruthy()

		const parsed = extractRichResponse(relayedMsg)
		expect(parsed?.sections[0]?.view_model?.primitive).toMatchObject({
			__typename: 'GenAIFilePrimitive',
			title: 'Fruit Slot Artifact',
			file_extension: 'html'
		})
		expect(parsed?.fallbackText).toBe('Fruit Slot mini-app')
	})

	it('builds Markdown, syntax-highlighted Code, Table, LaTeX, Map, Image & live edit with bypassDownload', async () => {
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		const jid = '628333444555@s.whatsapp.net'
		const sent = await harness.client.messages.sendRichResponse(jid, rich =>
			rich
				.title('System Report')
				.thinking('Menganalisis metrik server...', { inProgress: false, thoughtDurationSec: 2 })
				.markdown('**Ringkasan Layanan** berjalan normal.')
				.code('const ping = 42 // ok\nconsole.log("ready")', 'typescript')
				.table(
					[
						['Service', 'Status', 'Latency'],
						['API', 'UP', '12ms'],
						['DB', 'UP']
					],
					'Health Matrix'
				)
				.latex('E = mc^2')
				.map([{ title: 'Jakarta HQ', latitude: -6.2088, longitude: 106.8456, address: 'Sudirman' }])
				.image('https://cdn.example.com/chart.png')
				.divider()
				.spacer(2)
				.footer('Generated by @wiersect/wacore')
		)

		// Non-HTML rich response defaults to bypassDownload: true -> 2 relays (initial + MESSAGE_EDIT)
		expect(harness.relayed).toHaveLength(2)
		const initialParsed = extractRichResponse(harness.relayed[0]!.message)
		expect(initialParsed?.sections.map(s => (s.view_model.primitive as { __typename?: string })?.__typename)).toEqual([
			'GenAIBotThinkingStatusPrimitive',
			'GenAIMarkdownTextUXPrimitive',
			'GenAICodeUXPrimitive',
			'GenATableUXPrimitive',
			'GenAILatexUXPrimitive',
			'GenAIMapPrimitive',
			'GenAIImagePrimitive',
			'GenAIDividerPrimitive',
			'GenAISpacerPrimitive',
			'GenAIMetadataTextPrimitive'
		])

		// Table normalized ragged row to 3 columns
		const tableSub = initialParsed?.submessages.find(
			s => s.messageType === proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_TABLE
		)
		expect(tableSub?.tableMetadata?.rows?.[2]?.items).toEqual(['DB', 'UP', ''])

		// Code tokenizer highlighted keywords, numbers, comments, and strings
		const codeSub = initialParsed?.submessages.find(
			s => s.messageType === proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_CODE
		)
		const highlightTypes = new Set((codeSub?.codeMetadata?.codeBlocks ?? []).map(b => b.highlightType))
		expect(highlightTypes.has(1)).toBe(true) // KEYWORD (const)
		expect(highlightTypes.has(3)).toBe(true) // STR ("ready")
		expect(highlightTypes.has(4)).toBe(true) // NUMBER (42)
		expect(highlightTypes.has(5)).toBe(true) // COMMENT (// ok)

		// Second relay is the bypassDownload MESSAGE_EDIT protocolMessage
		const secondProto = harness.relayed[1]!.message.botForwardedMessage?.message?.protocolMessage
		expect(secondProto?.type).toBe(proto.Message.ProtocolMessage.Type.MESSAGE_EDIT)
		expect(secondProto?.key?.id).toBe(sent.key.id)

		// Live in-place editRichResponse() updates the target bubble
		harness.clearRelayed()
		await harness.client.messages.editRichResponse(
			jid,
			sent.key.id!,
			createRichResponse().markdown('Updated status: **All Green**')
		)
		expect(harness.relayed).toHaveLength(1)
		const editMsg = harness.relayed[0]!.message.botForwardedMessage?.message?.protocolMessage
		expect(editMsg?.key?.id).toBe(sent.key.id)
		const editedParsed = extractRichResponse(editMsg?.editedMessage)
		expect(editedParsed?.fallbackText).toBe('Updated status: **All Green**')
	})

	it('unwraps incoming botForwardedMessage in normalizeMessageContent & Serializer and decodes gzipData unifiedResponse', async () => {
		const harness = createWiersectTestHarness()
		cleanups.push(() => harness.close())

		const unifiedJson = JSON.stringify({
			response_id: 'gzip-resp-1',
			sections: [
				{
					__typename: 'GenAIUnifiedResponseSection',
					view_model: {
						__typename: 'GenAISingleLayoutViewModel',
						primitive: {
							__typename: RICH_HTML_PRIMITIVE,
							payload: '<div>Gzipped Mini App</div>',
							trusted_sources: []
						}
					}
				}
			]
		})

		const incomingContent: proto.IMessage = {
			botForwardedMessage: {
				message: {
					richResponseMessage: {
						messageType: proto.AIRichResponseMessageType.AI_RICH_RESPONSE_TYPE_STANDARD,
						submessages: [
							{
								messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_TEXT,
								messageText: 'Halo dari Rich Response'
							}
						],
						unifiedResponse: {
							gzipData: gzipSync(Buffer.from(unifiedJson, 'utf8'))
						}
					}
				}
			}
		}

		// Protocol & Serializer unwrapping
		expect(normalizeMessageContent(incomingContent)?.richResponseMessage).toBeDefined()
		expect(unwrapMessageContent(incomingContent).content?.richResponseMessage).toBeDefined()
		expect(extractMessageText(incomingContent)).toBe('Halo dari Rich Response')

		// End-to-end router delivery sees extracted fallback text & parsed gzip HTML payload
		const observed: Array<{ text: string; html: string[] }> = []
		harness.client.onMessage(ctx => {
			const rich = extractRichResponse(ctx.raw)
			observed.push({ text: ctx.text, html: rich?.htmlPayloads ?? [] })
		})

		await harness.injectRaw({
			key: { remoteJid: '628999888777@s.whatsapp.net', id: 'RICH-IN-1', fromMe: false },
			message: incomingContent
		})

		expect(observed).toEqual([{ text: 'Halo dari Rich Response', html: ['<div>Gzipped Mini App</div>'] }])

		// Inline data URI helper for self-contained HTML apps
		const uri = buildRichDataUri(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'image/png')
		expect(uri).toBe('data:image/png;base64,iVBORw==')
		expect(() => buildRichDataUri(Buffer.alloc(0), 'image/png')).toThrow()
		expect(() => buildRichDataUri(Buffer.from('ok'), 'invalid')).toThrow()
	})
})
