import { jest } from '@jest/globals'
import { EventEmitter } from 'node:events'
import P from 'pino'
import { proto } from 'protococktail'
import { BIZ_BOT_SUPPORT_PAYLOAD } from '../../Defaults'
import type { MediaConnInfo, MessageContentGenerationOptions } from '../../Types'
import { type BinaryNode, getBinaryNodeChild, getBinaryNodeChildren } from '../../WABinary'

const me = '11111:1@s.whatsapp.net'
const peer = '22222@s.whatsapp.net'
const group = '33333@g.us'
const sendNode = jest.fn<(node: BinaryNode) => Promise<void>>()
const registerConnectionEndHandler = jest.fn<(handler: () => void) => void>()
const registerSocketEndHandler = jest.fn<(handler: () => void) => void>()

const mediaConn: MediaConnInfo = {
	auth: 'test-auth',
	ttl: 60,
	hosts: [{ hostname: 'upload.example.test', maxContentLengthBytes: 1024 }],
	fetchDate: new Date()
}

jest.unstable_mockModule('../../Socket/newsletter', () => ({
	makeNewsletterSocket: () => ({
		authState: {
			creds: { me: { id: me } },
			keys: {
				get: async (type: string, ids: string[]) =>
					type === 'tctoken'
						? Object.fromEntries(ids.map(id => [id, { senderTimestamp: Math.floor(Date.now() / 1000) }]))
						: {},
				set: async () => {}
			}
		},
		groupMetadata: async () => ({ addressingMode: 'pn', participants: [{ id: peer }] }),
		executeUSyncQuery: async () => ({ list: [] }),
		signalRepository: {
			lidMapping: { getLIDForPN: async () => null, getPNForLID: async () => null },
			validateSession: async () => ({ exists: true }),
			encryptMessage: async ({ data }: { data: Uint8Array }) => ({ type: 'msg', ciphertext: data }),
			encryptGroupMessage: async ({ data }: { data: Uint8Array }) => ({
				ciphertext: data,
				senderKeyDistributionMessage: new Uint8Array([1, 2, 3])
			})
		},
		serverProps: {},
		ev: new EventEmitter(),
		ws: new EventEmitter(),
		refreshMediaConn: async () => mediaConn,
		getMediaHost: () => 'upload.example.test',
		registerSocketEndHandler,
		registerConnectionEndHandler,
		sendNode
	})
}))

const { DEFAULT_CONNECTION_CONFIG } = await import('../../Defaults')
const { makeMessagesSocket } = await import('../../Socket/messages-send')
const { generateWAMessageContent, getButtonResponse } = await import('../../Utils/messages')

const mockGenOpts: MessageContentGenerationOptions = {
	upload: async () => ({
		mediaUrl: 'https://mmg.whatsapp.net/test-media',
		directPath: '/v/t62.7118-24/test-media'
	}),
	logger: P({ level: 'silent' })
}

describe('interactive buttons modification', () => {
	let sock: ReturnType<typeof makeMessagesSocket>

	beforeEach(async () => {
		sendNode.mockResolvedValue(undefined)
		sock = makeMessagesSocket({
			...DEFAULT_CONNECTION_CONFIG,
			emitOwnEvents: false,
			logger: P({ level: 'silent' })
		})
		await sock.userDevicesCache.set('11111', [])
		await sock.userDevicesCache.set('22222', [{ user: '22222', device: 0, server: 's.whatsapp.net' }])
	})

	afterEach(() => {
		for (const [cleanup] of registerSocketEndHandler.mock.calls) cleanup()
		jest.resetAllMocks()
	})

	describe('generateWAMessageContent builders', () => {
		it('builds interactiveButtons with ergonomic shorthands, offer, and bottomSheet', async () => {
			const msg = await generateWAMessageContent(
				{
					title: 'Main Menu',
					subtitle: 'Choose action',
					text: 'Silakan pilih layanan:',
					footer: '@wiersect/wacore',
					offer: {
						text: 'Promo 50%',
						url: 'https://example.com/promo',
						copyCode: 'HEMAT50'
					},
					bottomSheet: {
						buttonTitle: 'Buka Menu',
						listTitle: 'Daftar Aksi'
					},
					interactiveButtons: [
						{ id: 'menu_order', text: 'Order', icon: 'default' },
						{ url: 'https://example.com', text: 'Website' },
						{ copy: 'KODE123', text: 'Salin Kode' },
						{ call: '+628123456789', text: 'Hubungi CS' },
						{
							text: 'Pilih Paket',
							sections: [
								{
									title: 'Paket',
									rows: [{ title: 'Basic', rowId: 'pkg_basic', description: 'Mulai Rp10rb' }]
								}
							]
						}
					]
				},
				mockGenOpts
			)

			const flow = msg.interactiveMessage?.nativeFlowMessage
			expect(msg.interactiveMessage?.header?.title).toBe('Main Menu')
			expect(msg.interactiveMessage?.body?.text).toBe('Silakan pilih layanan:')
			expect(msg.interactiveMessage?.footer?.text).toBe('@wiersect/wacore')
			expect(msg.messageContextInfo?.deviceListMetadataVersion).toBe(2)
			expect(flow?.buttons).toHaveLength(5)
			expect(flow?.buttons?.[0]?.name).toBe('quick_reply')
			expect(JSON.parse(flow?.buttons?.[0]?.buttonParamsJson ?? '{}')).toEqual({
				display_text: 'Order',
				id: 'menu_order',
				icon: 'DEFAULT'
			})
			expect(flow?.buttons?.[1]?.name).toBe('cta_url')
			expect(flow?.buttons?.[2]?.name).toBe('cta_copy')
			expect(flow?.buttons?.[3]?.name).toBe('cta_call')
			expect(flow?.buttons?.[4]?.name).toBe('single_select')

			const msgParams = JSON.parse(flow?.messageParamsJson ?? '{}')
			expect(msgParams.limited_time_offer.copy_code).toBe('HEMAT50')
			expect(msgParams.bottom_sheet.button_title).toBe('Buka Menu')
		})

		it('builds nativeFlow with raw buttonParamsJson and image header', async () => {
			const msg = await generateWAMessageContent(
				{
					image: Buffer.from('fake-jpg'),
					caption: 'Banner Promo',
					title: 'Header Banner',
					footer: 'Footer',
					nativeFlow: [
						{
							name: 'quick_reply',
							buttonParamsJson: JSON.stringify({ display_text: 'Ambil', id: 'claim_1' })
						}
					]
				},
				mockGenOpts
			)

			expect(msg.interactiveMessage?.header?.hasMediaAttachment).toBe(true)
			expect(msg.interactiveMessage?.header?.imageMessage?.url).toBe('https://mmg.whatsapp.net/test-media')
			expect(msg.interactiveMessage?.body?.text).toBe('Banner Promo')
			expect(msg.interactiveMessage?.nativeFlowMessage?.buttons?.[0]?.name).toBe('quick_reply')
		})

		it('builds legacy and hybrid buttonsMessage with text or media header', async () => {
			const textBtn = await generateWAMessageContent(
				{
					text: 'Pilih tombol:',
					footer: 'Bot',
					buttons: [
						{ buttonId: 'btn_1', buttonText: { displayText: 'Satu' } },
						{ id: 'btn_2', text: 'Dua' },
						{
							text: 'List',
							sections: [{ title: 'Sec', rows: [{ title: 'Row 1', rowId: 'r1' }] }]
						}
					]
				},
				mockGenOpts
			)

			expect(textBtn.buttonsMessage?.contentText).toBe('Pilih tombol:')
			expect(textBtn.buttonsMessage?.headerType).toBe(proto.Message.ButtonsMessage.HeaderType.EMPTY)
			expect(textBtn.buttonsMessage?.buttons).toHaveLength(3)
			expect(textBtn.buttonsMessage?.buttons?.[0]?.buttonId).toBe('btn_1')
			expect(textBtn.buttonsMessage?.buttons?.[1]?.buttonId).toBe('btn_2')
			expect(textBtn.buttonsMessage?.buttons?.[2]?.type).toBe(proto.Message.ButtonsMessage.Button.Type.NATIVE_FLOW)

			const imgBtn = await generateWAMessageContent(
				{
					image: Buffer.from('fake-img'),
					caption: 'Dengan gambar',
					buttons: [{ id: 'ok', text: 'OK' }]
				},
				mockGenOpts
			)
			expect(imgBtn.buttonsMessage?.headerType).toBe(proto.Message.ButtonsMessage.HeaderType.IMAGE)
			expect(imgBtn.buttonsMessage?.imageMessage?.url).toBe('https://mmg.whatsapp.net/test-media')
		})

		it('builds listMessage, templateButtons, carousel cards (without top-level text), and interactiveAsTemplate', async () => {
			const listMsg = await generateWAMessageContent(
				{
					text: 'Daftar menu',
					title: 'Menu',
					footer: 'Footer',
					buttonText: 'Lihat',
					sections: [{ title: 'Utama', rows: [{ title: 'Item 1', rowId: 'i1' }] }]
				},
				mockGenOpts
			)
			expect(listMsg.listMessage?.buttonText).toBe('Lihat')
			expect(listMsg.listMessage?.sections).toHaveLength(1)

			const tplMsg = await generateWAMessageContent(
				{
					text: 'Halo',
					footer: 'Footer',
					templateButtons: [
						{ id: 'qr_1', text: 'Balas' },
						{ url: 'https://example.com', text: 'Buka' }
					]
				},
				mockGenOpts
			)
			expect(tplMsg.templateMessage?.hydratedTemplate?.hydratedButtons).toHaveLength(2)

			const carouselMsg = await generateWAMessageContent(
				{
					footer: 'Geser kartu',
					cards: [
						{
							image: Buffer.from('card-1'),
							title: 'Produk A',
							body: 'Deskripsi A',
							buttons: [{ id: 'buy_a', text: 'Beli A' }]
						},
						{
							image: Buffer.from('card-2'),
							title: 'Produk B',
							body: 'Deskripsi B',
							interactiveButtons: [{ url: 'https://example.com/b', text: 'Detail B' }]
						}
					]
				},
				mockGenOpts
			)
			expect(carouselMsg.interactiveMessage?.carouselMessage?.cards).toHaveLength(2)
			expect(carouselMsg.interactiveMessage?.carouselMessage?.cards?.[0]?.header?.hasMediaAttachment).toBe(true)

			const wrapped = await generateWAMessageContent(
				{
					text: 'Wrapped',
					interactiveAsTemplate: true,
					interactiveButtons: [{ id: 'x', text: 'X' }]
				},
				mockGenOpts
			)
			expect(wrapped.templateMessage?.interactiveMessageTemplate?.body?.text).toBe('Wrapped')
		})
	})

	describe('getButtonResponse parser', () => {
		it('parses buttons, template, list, and native_flow responses including wrapped messages', () => {
			expect(
				getButtonResponse({
					buttonsResponseMessage: { selectedButtonId: 'b1', selectedDisplayText: 'Tombol 1' }
				})
			).toEqual({ type: 'buttons', id: 'b1', text: 'Tombol 1' })

			expect(
				getButtonResponse({
					templateButtonReplyMessage: { selectedId: 't1', selectedDisplayText: 'Tpl 1' }
				})
			).toEqual({ type: 'template', id: 't1', text: 'Tpl 1' })

			expect(
				getButtonResponse({
					listResponseMessage: {
						title: 'Paket Pro',
						description: 'Bulanan',
						singleSelectReply: { selectedRowId: 'row_pro' }
					}
				})
			).toEqual({ type: 'list', id: 'row_pro', text: 'Paket Pro', description: 'Bulanan' })

			expect(
				getButtonResponse({
					ephemeralMessage: {
						message: {
							interactiveResponseMessage: {
								body: { text: 'Order Sekarang' },
								nativeFlowResponseMessage: {
									name: 'galaxy_message',
									paramsJson: JSON.stringify({ id: 'order_now', description: 'Fast' })
								}
							}
						}
					}
				})
			).toEqual({
				type: 'native_flow',
				id: 'order_now',
				text: 'Order Sekarang',
				description: 'Fast',
				name: 'galaxy_message',
				params: { id: 'order_now', description: 'Fast' }
			})
		})
	})

	describe('outgoing stanza injection via sendMessage', () => {
		it('injects <biz><interactive><native_flow name="mixed"/> and <quality_control/> for interactiveButtons', async () => {
			await sock.sendMessage(peer, {
				text: 'Halo',
				footer: 'Bot',
				interactiveButtons: [{ id: 'menu_1', text: 'Menu 1' }]
			})

			expect(sendNode).toHaveBeenCalledTimes(1)
			const stanza = sendNode.mock.calls[0]![0]
			const biz = getBinaryNodeChild(stanza, 'biz')
			expect(biz).toBeDefined()
			expect(biz?.attrs.actual_actors).toBe('2')
			expect(biz?.attrs.host_storage).toBe('2')

			const interactive = getBinaryNodeChild(biz, 'interactive')
			expect(interactive?.attrs).toEqual({ type: 'native_flow', v: '1' })
			const nativeFlow = getBinaryNodeChild(interactive, 'native_flow')
			expect(nativeFlow?.attrs).toEqual({ v: '9', name: 'mixed' })

			const qc = getBinaryNodeChild(biz, 'quality_control')
			expect(qc?.attrs.source_type).toBe('third_party')
		})

		it('injects special native_flow name for cta_catalog', async () => {
			await sock.sendMessage(peer, {
				text: 'Lihat katalog',
				interactiveButtons: [
					{
						name: 'cta_catalog',
						buttonParamsJson: JSON.stringify({ business_phone_number: '628123456789' })
					}
				]
			})

			const stanza = sendNode.mock.calls[0]![0]
			const biz = getBinaryNodeChild(stanza, 'biz')
			const interactive = getBinaryNodeChild(biz, 'interactive')
			const nativeFlow = getBinaryNodeChild(interactive, 'native_flow')
			expect(nativeFlow?.attrs).toEqual({ v: '2', name: 'cta_catalog' })
		})

		it('injects <biz><list v="2" type="product_list"/> for listMessage and <biz> for carousel cards', async () => {
			await sock.sendMessage(peer, {
				text: 'Pilih menu',
				buttonText: 'Buka',
				sections: [{ title: 'S1', rows: [{ title: 'R1', rowId: 'r1' }] }]
			})

			const listStanza = sendNode.mock.calls[0]![0]
			const listBiz = getBinaryNodeChild(listStanza, 'biz')
			expect(getBinaryNodeChild(listBiz, 'list')?.attrs).toEqual({ v: '2', type: 'product_list' })

			await sock.sendMessage(peer, {
				text: 'Katalog',
				cards: [
					{
						title: 'Card 1',
						body: 'Isi 1',
						buttons: [{ id: 'c1', text: 'Pilih 1' }]
					}
				]
			})

			const cardStanza = sendNode.mock.calls[1]![0]
			const cardBiz = getBinaryNodeChild(cardStanza, 'biz')
			expect(cardBiz).toBeDefined()
			expect(getBinaryNodeChild(getBinaryNodeChild(cardBiz, 'interactive'), 'native_flow')?.attrs).toEqual({
				v: '9',
				name: 'mixed'
			})
		})

		it('attaches <bot biz_bot="1"/> and supportPayload on 1:1 chat when ai is true, but skips <bot> on group chat', async () => {
			const sentPrivate = await sock.sendMessage(
				peer,
				{
					text: 'Halo AI',
					interactiveButtons: [{ id: 'ask', text: 'Tanya' }]
				},
				{ ai: true }
			)

			expect(sentPrivate?.message?.messageContextInfo?.supportPayload).toBe(BIZ_BOT_SUPPORT_PAYLOAD)
			const privateStanza = sendNode.mock.calls[0]![0]
			expect(getBinaryNodeChild(privateStanza, 'bot')?.attrs).toEqual({ biz_bot: '1' })

			await sock.sendMessage(
				group,
				{
					text: 'Halo Grup',
					interactiveButtons: [{ id: 'ask', text: 'Tanya' }]
				},
				{ ai: true }
			)

			const groupStanza = sendNode.mock.calls[1]![0]
			expect(getBinaryNodeChild(groupStanza, 'bot')).toBeUndefined()
			expect(getBinaryNodeChild(groupStanza, 'biz')).toBeDefined()
		})

		it('omits <bot biz_bot="1"/> on default 1:1 interactiveButtons to prevent silent-drop, and only attaches <bot> when ai:true is explicit', async () => {
			await sock.sendMessage(peer, {
				text: 'Default interactive 1:1',
				interactiveButtons: [{ id: 'go', text: 'Go' }]
			})

			const defaultPrivateStanza = sendNode.mock.calls[0]![0]
			expect(getBinaryNodeChild(defaultPrivateStanza, 'biz')).toBeDefined()
			expect(getBinaryNodeChild(defaultPrivateStanza, 'bot')).toBeUndefined()

			const explicitAiSent = await sock.sendMessage(
				peer,
				{
					text: 'Explicit AI biz_bot',
					interactiveButtons: [{ id: 'go', text: 'Go' }]
				},
				{ ai: true }
			)

			const explicitAiStanza = sendNode.mock.calls[1]![0]
			expect(getBinaryNodeChild(explicitAiStanza, 'biz')).toBeDefined()
			expect(getBinaryNodeChild(explicitAiStanza, 'bot')?.attrs).toEqual({ biz_bot: '1' })
			expect(explicitAiSent?.message?.messageContextInfo?.supportPayload).toBe(BIZ_BOT_SUPPORT_PAYLOAD)

			await sock.sendMessage(peer, { text: 'Plain text 1:1' })
			const plainStanza = sendNode.mock.calls[2]![0]
			expect(getBinaryNodeChild(plainStanza, 'biz')).toBeUndefined()
			expect(getBinaryNodeChild(plainStanza, 'bot')).toBeUndefined()

			await sock.sendMessage(group, {
				text: 'Group interactive',
				interactiveButtons: [{ id: 'go', text: 'Go' }]
			})
			const groupStanza = sendNode.mock.calls[3]![0]
			expect(getBinaryNodeChild(groupStanza, 'biz')).toBeDefined()
			expect(getBinaryNodeChild(groupStanza, 'bot')).toBeUndefined()
		})

		it('does not duplicate <biz> when caller supplies a custom <biz> node in additionalNodes', async () => {
			await sock.sendMessage(
				peer,
				{
					text: 'Custom biz',
					interactiveButtons: [{ id: 'k1', text: 'OK' }]
				},
				{
					additionalNodes: [{ tag: 'biz', attrs: { custom: '1' } }]
				}
			)

			const stanza = sendNode.mock.calls[0]![0]
			const bizNodes = getBinaryNodeChildren(stanza, 'biz')
			expect(bizNodes).toHaveLength(1)
			expect(bizNodes[0]?.attrs.custom).toBe('1')
		})
	})
})
