import { jest } from '@jest/globals'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import P from 'pino'
import { proto } from 'protococktail'
import sharp from 'sharp'
import { WIERSECT_VERSION } from '../../Branding'
import { connectWiersect, createWiersectClient } from '../../Client'
import { awaitPollVote, parsePollVotes } from '../../Collector'
import { Buttons, createCarousel, createInteractive, createSections } from '../../Interactive'
import {
	buildWhatsAppExifBuffer,
	extractStickerExif,
	injectStickerExif,
	isWebpBuffer,
	parseWhatsAppExifBuffer,
	prepareStickerBuffer
} from '../../Media'
import { createWiersectRouter, Filters } from '../../Router'
import { extractMessageText, serializeMessage, unwrapMessageContent } from '../../Serializer'
import { useWiersectAuthState } from '../../Session'
import type { BaileysEventEmitter, WAMessage } from '../../Types'
import { Browsers } from '../../Utils/browser-utils'
import { getCompanionPlatformId } from '../../Utils/companion-reg-client-utils'
import { sha256 } from '../../Utils/crypto'
import { fetchLatestWiersectVersion } from '../../Utils/generics'

const buildSyntheticWebp = (chunkId: 'VP8 ' | 'VP8L' | 'VP8X', chunkData: Buffer): Buffer => {
	const header = Buffer.alloc(8)
	header.write(chunkId, 0, 4, 'ascii')
	header.writeUInt32LE(chunkData.length, 4)
	const pad = chunkData.length % 2 === 1 ? Buffer.from([0x00]) : Buffer.alloc(0)
	const bodyLen = 4 + 8 + chunkData.length + pad.length
	const riff = Buffer.alloc(12)
	riff.write('RIFF', 0, 4, 'ascii')
	riff.writeUInt32LE(bodyLen, 4)
	riff.write('WEBP', 8, 4, 'ascii')
	return Buffer.concat([riff, header, chunkData, pad])
}

describe('@wiersect/wacore next-gen modules', () => {
	describe('Browser & standalone version helper', () => {
		it('defaults Browsers.wiersect() to pairing-safe Chrome platform ID 1', () => {
			const tuple = Browsers.wiersect()
			expect(tuple).toEqual(['Wiersect', 'Chrome', WIERSECT_VERSION])
			expect(getCompanionPlatformId(tuple)).toBe('1')
		})

		it('fetches latest version from a custom sourceUrl JSON without touching upstream repos', async () => {
			const spy = jest
				.spyOn(globalThis, 'fetch')
				.mockResolvedValueOnce(Response.json({ version: [2, 3000, 1099999999] }))
			try {
				const result = await fetchLatestWiersectVersion({ sourceUrl: 'https://wiersect.local/version.json' })
				expect(result).toEqual({
					version: [2, 3000, 1099999999],
					isLatest: true
				})
				expect(spy).toHaveBeenCalledWith(
					'https://wiersect.local/version.json',
					expect.objectContaining({ method: 'GET' })
				)
			} finally {
				spy.mockRestore()
			}
		})
	})

	describe('Serializer (serializeMessage & unwrapMessageContent)', () => {
		it('unwraps ephemeral + viewOnce + edited wrappers and exposes bound message actions', async () => {
			const sendMessage = jest.fn(async () => undefined)
			const readMessages = jest.fn(async () => undefined)
			const mockSock = {
				authState: { creds: { me: { id: '628000000000:1@s.whatsapp.net' } } },
				sendMessage,
				readMessages
			}

			const raw: WAMessage = {
				key: {
					remoteJid: '120363000000@g.us',
					id: '3EB0SERIALIZE01',
					fromMe: false,
					participant: '628111111111:2@s.whatsapp.net'
				},
				pushName: 'Raka',
				messageTimestamp: 1700000000,
				message: {
					ephemeralMessage: {
						message: {
							viewOnceMessageV2: {
								message: {
									extendedTextMessage: {
										text: 'Halo @628000000000',
										contextInfo: {
											expiration: 86400,
											mentionedJid: ['628000000000@s.whatsapp.net'],
											stanzaId: 'QUOTED-ID-1',
											participant: '628222222222@s.whatsapp.net',
											quotedMessage: {
												conversation: 'Pesan lama'
											}
										}
									}
								}
							}
						}
					}
				}
			}

			const unwrapped = unwrapMessageContent(raw.message)
			expect(unwrapped.isViewOnce).toBe(true)
			expect(unwrapped.isEdited).toBe(false)
			expect(extractMessageText(raw.message)).toBe('Halo @628000000000')

			const m = serializeMessage(mockSock, raw)
			expect(m.chat).toBe('120363000000@g.us')
			expect(m.isGroup).toBe(true)
			expect(m.sender).toBe('628111111111@s.whatsapp.net')
			expect(m.pushName).toBe('Raka')
			expect(m.isViewOnce).toBe(true)
			expect(m.text).toBe('Halo @628000000000')
			expect(m.mentions).toEqual(['628000000000@s.whatsapp.net'])
			expect(m.expiration).toBe(86400)
			expect(m.quoted?.id).toBe('QUOTED-ID-1')
			expect(m.quoted?.text).toBe('Pesan lama')
			expect(m.quoted?.sender).toBe('628222222222@s.whatsapp.net')

			await m.reply('Siap!')
			expect(sendMessage).toHaveBeenCalledWith(
				'120363000000@g.us',
				{ text: 'Siap!' },
				expect.objectContaining({ quoted: raw, ephemeralExpiration: 86400 })
			)

			await m.react('🔥')
			expect(sendMessage).toHaveBeenCalledWith('120363000000@g.us', {
				react: { text: '🔥', key: raw.key }
			})

			await m.edit('Teks baru')
			expect(sendMessage).toHaveBeenCalledWith('120363000000@g.us', { text: 'Teks baru', edit: raw.key }, undefined)

			await m.pin(604800)
			expect(sendMessage).toHaveBeenCalledWith('120363000000@g.us', {
				pin: raw.key,
				type: proto.PinInChat.Type.PIN_FOR_ALL,
				time: 604800
			})

			await m.unpin()
			expect(sendMessage).toHaveBeenCalledWith('120363000000@g.us', {
				pin: raw.key,
				type: proto.PinInChat.Type.UNPIN_FOR_ALL
			})

			await m.delete()
			expect(sendMessage).toHaveBeenCalledWith('120363000000@g.us', { delete: raw.key })

			await m.quoted?.react('✅')
			expect(sendMessage).toHaveBeenCalledWith('120363000000@g.us', {
				react: {
					text: '✅',
					key: expect.objectContaining({ id: 'QUOTED-ID-1', remoteJid: '120363000000@g.us' })
				}
			})

			await m.markRead()
			expect(readMessages).toHaveBeenCalledWith([raw.key])
		})
	})

	describe('Interactive Fluent Builders (Buttons, Sections, Interactive, Carousel)', () => {
		it('constructs declarative interactive buttons, sections, interactive cards, and carousels', () => {
			const sections = createSections()
				.section('Paket', s => s.row('Pro', 'plan_pro', 'Unlimited').row('Team', 'plan_team', 'Multi-admin'))
				.build()

			expect(sections).toHaveLength(1)
			expect(sections[0]?.rows).toHaveLength(2)

			const interactiveMsg = createInteractive()
				.title('Wiersect Store')
				.subtitle('Checkout')
				.body('Pilih aksi di bawah:')
				.footer('@wiersect/wacore')
				.quickReply('Beli Sekarang', 'buy_now')
				.url('Website', 'https://wiersect.dev')
				.webview('Buka WebView', 'https://wiersect.dev/app', { openMode: 'tall' })
				.copy('Salin Voucher', 'WIER50')
				.call('CS', '+6281234567890')
				.singleSelect('Pilih Paket', sections)
				.button(Buttons.sendLocation('Kirim Lokasi'))
				.button(Buttons.ctaCatalog('Lihat Katalog', '6281234567890'))
				.button(Buttons.reminder('Ingatkan', 'Flash Sale', 1760000000))
				.button(Buttons.raw('custom_flow', { step: 1 }))
				.ai(true)
				.build()

			expect('interactiveButtons' in interactiveMsg).toBe(true)
			if ('interactiveButtons' in interactiveMsg) {
				expect(interactiveMsg.interactiveButtons).toHaveLength(10)
				expect(interactiveMsg.title).toBe('Wiersect Store')
				expect(interactiveMsg.ai).toBe(true)
			}

			const carouselMsg = createCarousel()
				.text('Produk Unggulan')
				.footer('Geser ke samping')
				.card(c => c.title('Item 1').body('Rp 50.000').quickReply('Pilih 1', 'item_1'))
				.card(c => c.title('Item 2').body('Rp 75.000').url('Detail', 'https://wiersect.dev/2'))
				.build()

			expect('cards' in carouselMsg).toBe(true)
			if ('cards' in carouselMsg) {
				expect(carouselMsg.cards).toHaveLength(2)
				expect(carouselMsg.cards[0]?.title).toBe('Item 1')
			}
		})
	})

	describe('Media WebP Sticker & EXIF Engine', () => {
		it('encodes & decodes WhatsApp EXIF buffers cleanly', () => {
			const exif = buildWhatsAppExifBuffer({
				packId: 'wiersect.test',
				packName: 'Wiersect Stickers',
				packPublisher: 'Wiersect Studio',
				emojis: ['🔥', '⚡']
			})
			const parsed = parseWhatsAppExifBuffer(exif)
			expect(parsed).toMatchObject({
				'sticker-pack-id': 'wiersect.test',
				'sticker-pack-name': 'Wiersect Stickers',
				'sticker-pack-publisher': 'Wiersect Studio',
				emojis: ['🔥', '⚡'],
				'is-avatar-sticker': 0
			})
		})

		it('injects, replaces, and extracts EXIF metadata on VP8, VP8L, and VP8X WebP buffers', () => {
			// Lossy VP8 bitstream header with 256x256 dimensions
			const vp8Payload = Buffer.alloc(12)
			vp8Payload[3] = 0x9d
			vp8Payload[4] = 0x01
			vp8Payload[5] = 0x2a
			vp8Payload.writeUInt16LE(256, 6)
			vp8Payload.writeUInt16LE(256, 8)
			const simpleVp8 = buildSyntheticWebp('VP8 ', vp8Payload)

			const withExif = injectStickerExif(simpleVp8, {
				packName: 'Pack VP8',
				packPublisher: 'Wiersect'
			})
			expect(isWebpBuffer(withExif)).toBe(true)
			expect(withExif.readUInt32LE(4)).toBe(withExif.length - 8)
			expect(withExif.toString('ascii', 12, 16)).toBe('VP8X')
			expect((withExif[20]! & 0x08) !== 0).toBe(true)
			expect(extractStickerExif(withExif)).toMatchObject({
				'sticker-pack-name': 'Pack VP8',
				'sticker-pack-publisher': 'Wiersect'
			})

			// Replacing EXIF on already-extended VP8X must not duplicate EXIF chunks
			const replaced = injectStickerExif(withExif, {
				packName: 'Updated Pack',
				packPublisher: 'Wiersect v2'
			})
			expect(extractStickerExif(replaced)).toMatchObject({
				'sticker-pack-name': 'Updated Pack',
				'sticker-pack-publisher': 'Wiersect v2'
			})

			// Lossless VP8L bitstream header with 128x64 dimensions
			const vp8lPayload = Buffer.alloc(8)
			vp8lPayload[0] = 0x2f
			vp8lPayload.writeUInt32LE((128 - 1) | ((64 - 1) << 14), 1)
			const simpleVp8l = buildSyntheticWebp('VP8L', vp8lPayload)
			const vp8lWithExif = injectStickerExif(simpleVp8l, { packName: 'Pack VP8L' })
			expect(extractStickerExif(vp8lWithExif)).toMatchObject({ 'sticker-pack-name': 'Pack VP8L' })
		})

		it('converts a PNG raster buffer to 512x512 WebP with injected EXIF via sharp', async () => {
			const pngBuffer = await sharp({
				create: {
					width: 64,
					height: 64,
					channels: 4,
					background: { r: 20, g: 180, b: 120, alpha: 1 }
				}
			})
				.png()
				.toBuffer()

			const stickerBuf = await prepareStickerBuffer(pngBuffer, {
				packName: 'PNG Convert Pack',
				packPublisher: '@wiersect/wacore',
				emojis: ['✨']
			})

			expect(isWebpBuffer(stickerBuf)).toBe(true)
			expect(extractStickerExif(stickerBuf)).toMatchObject({
				'sticker-pack-name': 'PNG Convert Pack',
				'sticker-pack-publisher': '@wiersect/wacore',
				emojis: ['✨']
			})
		})
	})

	describe('Session Adapter & connectWiersect', () => {
		it('supports :memory:, folder, SQLite .db, and folder->SQLite auto-migration', async () => {
			const mem = await useWiersectAuthState(':memory:')
			expect(mem.backend).toBe('memory')
			await mem.state.keys.set({ 'lid-mapping': { '628111': '10001' } })
			expect(await mem.state.keys.get('lid-mapping', ['628111'])).toEqual({ '628111': '10001' })
			await mem.close()

			const baseDir = await fs.mkdtemp(join(tmpdir(), 'wiersect-session-'))
			try {
				const folderPath = join(baseDir, 'legacy-folder')
				const folderAuth = await useWiersectAuthState(folderPath)
				expect(folderAuth.backend).toBe('folder')
				folderAuth.state.creds.registered = true
				folderAuth.state.creds.me = { id: '628999999999:1@s.whatsapp.net', name: 'Wiersect Bot' }
				await folderAuth.state.keys.set({ 'lid-mapping': { '628999': '20002' } })
				await folderAuth.saveCreds()

				const dbPath = join(baseDir, 'migrated.db')
				const sqliteAuth = await useWiersectAuthState({
					type: 'sqlite',
					dbPath,
					migrateFromFolder: folderPath
				})
				expect(sqliteAuth.backend).toBe('sqlite')
				expect(sqliteAuth.state.creds.registered).toBe(true)
				expect(sqliteAuth.state.creds.me?.id).toBe('628999999999:1@s.whatsapp.net')
				expect(await sqliteAuth.state.keys.get('lid-mapping', ['628999'])).toEqual({ '628999': '20002' })
				await sqliteAuth.close()

				const connected = await connectWiersect({
					session: join(baseDir, 'live.db'),
					autoConnect: false,
					logger: P({ level: 'silent' })
				})
				expect(connected.sessionBackend).toBe('sqlite')
				connected.ev.emit('creds.update', { me: { id: '628123:0@s.whatsapp.net', name: 'AutoSaved' } })
				await connected.end(undefined)
				await connected.closeSession()
			} finally {
				await fs.rm(baseDir, { recursive: true, force: true })
			}
		})
	})

	describe('WiersectRouter & Built-in Filters', () => {
		it('routes commands, button actions, hears, media, middleware filters, and isolates errors', async () => {
			const sendMessage = jest.fn(async () => undefined)
			const mockSock = {
				authState: { creds: { me: { id: '628000000000:1@s.whatsapp.net' } } },
				sendMessage
			}

			const router = createWiersectRouter({ prefixes: ['!', '/'] })
			const trace: string[] = []

			router.use(async (ctx, next) => {
				ctx.state.mwRan = true
				trace.push('mw')
				await next()
			})

			router.command(
				['ping', 'p'],
				async ctx => {
					trace.push(`cmd:${ctx.command}:${ctx.args.join(',')}:${String(ctx.state.mwRan)}`)
					await ctx.reply('pong!')
				},
				{ description: 'Check latency', category: 'Core' }
			)

			router.command(
				'admin',
				async () => {
					trace.push('admin-ok')
				},
				{
					category: 'Admin',
					middlewares: [
						Filters.groupOnly(async () => {
							trace.push('not-group')
						}),
						Filters.fromUsers(['628777777777@s.whatsapp.net'], async () => {
							trace.push('not-owner')
						})
					]
				}
			)

			router.command(
				'limited',
				async () => {
					trace.push('limited-run')
				},
				{
					middlewares: [
						Filters.cooldown(60_000, async () => {
							trace.push('cooldown-hit')
						})
					]
				}
			)

			router.action(/^buy_(.+)$/, async ctx => {
				trace.push(`action:${ctx.match?.[1]}`)
			})

			router.hears(/halo/i, async () => {
				trace.push('hears-halo')
			})

			router.command('boom', () => {
				throw new Error('intentional')
			})

			const errors: string[] = []
			router.onError(err => {
				errors.push((err as Error).message)
			})

			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M1', fromMe: false },
				message: { conversation: '!ping fast now' }
			})

			// Guard rejection in DM for groupOnly
			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M2', fromMe: false },
				message: { conversation: '/admin' }
			})

			// Guard pass in group for allowed owner
			await router.dispatch(mockSock, {
				key: { remoteJid: '999@g.us', id: 'M3', fromMe: false, participant: '628777777777:3@s.whatsapp.net' },
				message: { conversation: '!admin' }
			})

			// Cooldown hit on second call
			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M4', fromMe: false },
				message: { conversation: '!limited' }
			})
			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M5', fromMe: false },
				message: { conversation: '!limited' }
			})

			// Interactive native flow action click
			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M6', fromMe: false },
				message: {
					interactiveResponseMessage: {
						body: { text: 'Beli Paket Pro' },
						nativeFlowResponseMessage: {
							name: 'single_select',
							paramsJson: JSON.stringify({ id: 'buy_pro' })
						}
					}
				}
			})

			// Hears match
			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M7', fromMe: false },
				message: { conversation: 'Halo bot!' }
			})

			// Error isolation
			await router.dispatch(mockSock, {
				key: { remoteJid: '628111@s.whatsapp.net', id: 'M8', fromMe: false },
				message: { conversation: '!boom' }
			})

			expect(trace).toEqual([
				'mw',
				'cmd:ping:fast,now:true',
				'mw',
				'not-group',
				'mw',
				'admin-ok',
				'mw',
				'limited-run',
				'mw',
				'cooldown-hit',
				'mw',
				'action:pro',
				'mw',
				'hears-halo',
				'mw'
			])
			expect(errors).toEqual(['intentional'])
			expect(router.generateHelpText('Wiersect Bot')).toContain('!ping')
			expect(router.generateHelpText('Wiersect Bot')).toContain('Check latency')
		})

		it('auto-binds client.router and client.onMessage inside createWiersectClient', async () => {
			const mem = await useWiersectAuthState(':memory:')
			const client = createWiersectClient({
				auth: mem.state,
				autoConnect: false,
				logger: P({ level: 'silent' })
			})

			const seenCommands: string[] = []
			const seenOnMessage: string[] = []
			client.router.command('hello', ctx => {
				seenCommands.push(ctx.argText)
			})
			const offMessage = client.onMessage(m => {
				seenOnMessage.push(m.text)
			})

			client.ev.emit('messages.upsert', {
				type: 'notify',
				messages: [
					{
						key: { remoteJid: '628555@s.whatsapp.net', id: 'MSG-AUTO-1', fromMe: false },
						message: { conversation: '!hello world' }
					}
				]
			})

			await new Promise(resolve => setImmediate(resolve))
			expect(seenCommands).toEqual(['world'])
			expect(seenOnMessage).toEqual(['!hello world'])

			offMessage()
			await client.end(undefined)
		})
	})

	describe('Collector Poll Helpers (parsePollVotes & awaitPollVote)', () => {
		it('aggregates poll votes and resolves awaitPollVote on matching messages.update', async () => {
			const optAHash = sha256(Buffer.from('Option A'))
			const optBHash = sha256(Buffer.from('Option B'))

			const summary = parsePollVotes({
				message: {
					pollCreationMessage: {
						name: 'Favorite runtime?',
						options: [{ optionName: 'Option A' }, { optionName: 'Option B' }]
					}
				},
				pollUpdates: [
					{
						pollUpdateMessageKey: { remoteJid: '628111@s.whatsapp.net', id: 'V1', fromMe: false },
						vote: { selectedOptions: [optAHash] }
					},
					{
						pollUpdateMessageKey: { remoteJid: '628222@s.whatsapp.net', id: 'V2', fromMe: false },
						vote: { selectedOptions: [optAHash] }
					},
					{
						pollUpdateMessageKey: { remoteJid: '628333@s.whatsapp.net', id: 'V3', fromMe: false },
						vote: { selectedOptions: [optBHash] }
					}
				]
			})

			expect(summary.totalVotes).toBe(3)
			expect(summary.leadingOption).toBe('Option A')
			expect(summary.options).toEqual([
				{ name: 'Option A', voters: ['628111@s.whatsapp.net', '628222@s.whatsapp.net'], count: 2 },
				{ name: 'Option B', voters: ['628333@s.whatsapp.net'], count: 1 }
			])

			const ev = new EventEmitter() as unknown as BaileysEventEmitter
			const pollKey = { remoteJid: '12345@g.us', id: 'POLL-99', fromMe: true }
			const waitVote = awaitPollVote(ev, pollKey, { voterJid: '628777@s.whatsapp.net', timeoutMs: 2_000 })

			ev.emit('messages.update', [
				{
					key: pollKey,
					update: {
						pollUpdates: [
							{
								pollUpdateMessageKey: {
									remoteJid: '12345@g.us',
									participant: '628777:2@s.whatsapp.net',
									id: 'VOTE-1',
									fromMe: false
								},
								vote: { selectedOptions: [optBHash] }
							}
						]
					}
				}
			])

			const event = await waitVote
			expect(event.voterJid).toBe('628777@s.whatsapp.net')
			expect(event.selectedOptions).toEqual([optBHash])

			await expect(awaitPollVote(ev, pollKey, { timeoutMs: 30 })).rejects.toThrow(/Timed out waiting for poll vote/)
		})
	})
})
