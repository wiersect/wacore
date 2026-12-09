import { afterEach, describe, expect, it } from '@jest/globals'
import { renderQrPng } from '../../Qr'
import {
	createSentinelXClient,
	extractDownloaderMedia,
	extractGameQuestion,
	formatDownloaderCaption,
	type SentinelXGameName,
	type SentinelXGameQuestion,
	sentinelxPlugin
} from '../../SentinelX'
import { createWiersectTestHarness } from '../../Testing'

const jsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' }
	})

describe('@wiersect/wacore v4.2.4 SentinelX updated docs synchronization', () => {
	const cleanups: Array<() => Promise<void> | void> = []

	afterEach(async () => {
		for (const fn of cleanups.splice(0, cleanups.length).reverse()) {
			await fn()
		}
	})

	it('parses top-level cost & quotaLeft, downloader engagement metadata, and result[].type MIME without extensions', async () => {
		const mockFetch: typeof fetch = async input => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/downloader/tiktok') {
				return jsonResponse({
					status: true,
					code: 200,
					cost: 2,
					quota_left: 98,
					data: {
						url: 'https://tools.sentinelx.me/file/dl_abc123?uid=1&e=9999&s=sig',
						mime: 'video/mp4',
						title: 'Contoh Video Viral',
						thumbnail: 'https://cdn.example/thumb.jpg',
						duration: '00:45',
						ext: 'mp4',
						size: '4.2 MB',
						author: 'Nama Kreator',
						username: '@namakreator',
						upload_date: '2026-12-01',
						views: 125400,
						likes: 18200,
						comments: 0,
						shares: null,
						description: 'Caption video...'
					}
				})
			}

			if (parsed.pathname === '/api/v1/downloader/instagram') {
				return jsonResponse({
					status: true,
					code: 200,
					cost: 2,
					quota_left: 96,
					data: {
						title: 'Carousel Post',
						author: 'Wiersect Studio',
						username: '@wiersect',
						upload_date: '2026-12-09',
						views: null,
						likes: 3120,
						comments: 148,
						shares: null,
						result: [
							{ url: 'https://cdn.ig.example/media/1001?sig=a', quality: 'hd', type: 'jpg' },
							{ url: 'https://cdn.ig.example/media/1002?sig=b', quality: '720p', type: 'mp4' }
						]
					}
				})
			}

			return jsonResponse({ status: true, data: { ok: true } })
		}

		const sx = createSentinelXClient({ apiKey: 'sx_docs_v424', fetchImpl: mockFetch })

		const tt = await sx.downloader.tiktok('https://tiktok.com/@a/video/1')
		expect(tt.cost).toBe(2)
		expect(tt.quotaLeft).toBe(98)
		expect(tt.url).toBe('https://tools.sentinelx.me/file/dl_abc123?uid=1&e=9999&s=sig')
		expect(tt.mime).toBe('video/mp4')

		const ttExtracted = extractDownloaderMedia(tt)
		expect(ttExtracted.metadata.views).toBe(125400)
		expect(ttExtracted.metadata.comments).toBe(0)
		expect(ttExtracted.metadata.shares).toBeNull()
		expect(ttExtracted.items).toHaveLength(1)

		// Caption preserves genuine 0 comments while skipping null shares
		const ttCaption = formatDownloaderCaption(tt)
		expect(ttCaption).toContain('*Contoh Video Viral*')
		expect(ttCaption).toContain('Nama Kreator (@namakreator)')
		expect(ttCaption).toContain('125.4K')
		expect(ttCaption).toContain('18.2K')
		expect(ttCaption).toContain('💬 0')
		expect(ttCaption).not.toContain('🔁')

		// Multi-item result[] with type: 'jpg' and type: 'mp4' (no file extension in URL)
		const ig = await sx.downloader.instagram('https://instagram.com/p/xyz')
		expect(ig.cost).toBe(2)
		expect(ig.quotaLeft).toBe(96)
		expect(ig.mime).toBe('image/jpeg')

		const igExtracted = extractDownloaderMedia(ig)
		expect(igExtracted.items).toEqual([
			{
				url: 'https://cdn.ig.example/media/1001?sig=a',
				mime: 'image/jpeg',
				type: 'jpg',
				ext: undefined,
				quality: 'hd',
				size: undefined,
				thumbnail: undefined
			},
			{
				url: 'https://cdn.ig.example/media/1002?sig=b',
				mime: 'video/mp4',
				type: 'mp4',
				ext: undefined,
				quality: '720p',
				size: undefined,
				thumbnail: undefined
			}
		])

		// Absence of cost/quota_left omits those keys cleanly
		const plain = await sx.info.autoGempa()
		expect('cost' in plain).toBe(false)
		expect('quotaLeft' in plain).toBe(false)
	})

	it('handles #games-format data.data unwrapping, new game endpoints, link_song audio, and plugin game hooks', async () => {
		const samplePng = renderQrPng('game-puzzle', { scale: 2, margin: 1 })
		const mockFetch: typeof fetch = async input => {
			const parsed = new URL(String(input))

			if (parsed.pathname === '/api/v1/game/tebakgambar') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						data: {
							index: 0,
							img: 'https://tools.sentinelx.me/file/puzzle-1.png',
							gambar: 'https://tools.sentinelx.me/file/puzzle-1.png',
							jawaban: 'TANTANGAN SERU',
							deskripsi: 'Gambar tang dicoret G + tangan + tanda seru'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebakbendera') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						data: {
							img: 'https://tools.sentinelx.me/file/flag-id.png',
							gambar: 'https://tools.sentinelx.me/file/flag-id.png',
							jawaban: 'Indonesia',
							name: 'Indonesia'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebakgame' || parsed.pathname === '/api/v1/game/tebakkabupaten') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						data: {
							img: 'https://cdn.game.example/q.jpg',
							gambar: 'https://cdn.game.example/q.jpg',
							jawaban: 'BANDUNG'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/tebaklagu') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						data: {
							soal: 'Tebak lagu ini',
							link_song: 'https://cdn.audio.example/clip1',
							jawaban: 'Laskar Pelangi',
							judul: 'Laskar Pelangi',
							artis: 'Nidji'
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/family100') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						data: {
							soal: 'Sesuatu yang ada di kamar tidur?',
							jawaban: ['kasur', 'bantal', 'guling']
						}
					}
				})
			}

			if (parsed.pathname === '/api/v1/game/caklontong') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						data: {
							soal: 'Matahari tenggelam di sebelah...',
							jawaban: 'Gawat',
							deskripsi: 'Kalau tenggelam di sebelah kamu ya gawat.'
						}
					}
				})
			}

			if (parsed.pathname.startsWith('/file/')) {
				return new Response(new Uint8Array(samplePng), {
					status: 200,
					headers: { 'Content-Type': 'image/png' }
				})
			}

			return jsonResponse({ status: false, message: `Unhandled ${parsed.pathname}` }, 404)
		}

		const sx = createSentinelXClient({ apiKey: 'sx_games_v424', fetchImpl: mockFetch })

		const tg = await sx.games.play('tebakgambar')
		expect(tg.data.jawaban).toBe('TANTANGAN SERU')
		expect(tg.url).toBe('https://tools.sentinelx.me/file/puzzle-1.png')

		const tb = await sx.games.play('tebakbendera')
		expect(tb.data.name).toBe('Indonesia')
		expect(tb.url).toBe('https://tools.sentinelx.me/file/flag-id.png')

		const tgame = await sx.games.play('tebakgame')
		expect(tgame.data.jawaban).toBe('BANDUNG')
		const tkab = await sx.games.play('tebakkabupaten')
		expect(tkab.data.jawaban).toBe('BANDUNG')

		const tlagu = await sx.games.play('tebaklagu')
		expect(tlagu.url).toBe('https://cdn.audio.example/clip1')
		expect(tlagu.mime).toBe('audio/mpeg')
		const qLagu = extractGameQuestion(tlagu)
		expect(qLagu.audio).toBe('https://cdn.audio.example/clip1')
		expect(qLagu.link_song).toBe('https://cdn.audio.example/clip1')

		const fam = await sx.games.play('family100')
		expect(extractGameQuestion(fam).jawaban).toEqual(['kasur', 'bantal', 'guling'])

		// Plugin games pack: formats clean question without leaking answer & fires onGameQuestion hook
		const captured: Array<{ game: SentinelXGameName; q: SentinelXGameQuestion }> = []
		const harness = createWiersectTestHarness({
			sentinelx: { apiKey: 'sx_games_v424', fetchImpl: mockFetch }
		})
		cleanups.push(() => harness.close())

		await harness.client.register(
			sentinelxPlugin({
				categories: ['games'],
				onGameQuestion: (_ctx, game, q) => {
					captured.push({ game, q })
				}
			})
		)

		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!caklontong')
		const clText = (harness.lastSent()?.content as { text?: string })?.text ?? ''
		expect(clText).toContain('Matahari tenggelam')
		expect(clText).not.toContain('Gawat')
		expect(captured[0]?.game).toBe('caklontong')
		expect(captured[0]?.q.jawaban).toBe('Gawat')

		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!tebakgambar')
		const tgMsg = await harness.waitForOutbox(entry => 'image' in entry.content)
		const tgContent = tgMsg.content as { image?: unknown; caption?: string }
		expect(Buffer.isBuffer(tgContent.image)).toBe(true)
		expect(tgContent.caption).toContain('*Tebak Gambar*')
		expect(tgContent.caption).not.toContain('TANTANGAN SERU')
		expect(captured[1]?.game).toBe('tebakgambar')
		expect(captured[1]?.q.jawaban).toBe('TANTANGAN SERU')

		// Unregister removes all game commands cleanly
		expect(await harness.client.unregister('wiersect:sentinelx')).toBe(true)
		expect(harness.client.router.getCommands().some(c => c.name === 'tebakgambar' || c.name === 'tebakbendera')).toBe(
			false
		)
	})

	it('sends mixed photo+video Instagram carousel items with engagement caption in sentinelxPlugin !ig', async () => {
		const samplePng = renderQrPng('ig-slide-photo', { scale: 2, margin: 1 })
		const sampleMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
		const mockFetch: typeof fetch = async input => {
			const parsed = new URL(String(input))
			if (parsed.pathname === '/api/v1/downloader/instagram') {
				return jsonResponse({
					status: true,
					code: 200,
					data: {
						title: 'Liburan Bali',
						author: 'Traveler',
						username: '@traveler',
						likes: 4500,
						comments: 120,
						views: null,
						result: [
							{ url: 'https://cdn.ig.example/slide-1', type: 'jpg' },
							{ url: 'https://cdn.ig.example/slide-2', type: 'mp4' }
						]
					}
				})
			}

			if (parsed.pathname === '/slide-1') {
				return new Response(new Uint8Array(samplePng), { status: 200, headers: { 'Content-Type': 'image/png' } })
			}

			if (parsed.pathname === '/slide-2') {
				return new Response(new Uint8Array(sampleMp4), { status: 200, headers: { 'Content-Type': 'video/mp4' } })
			}

			return jsonResponse({ status: false }, 404)
		}

		const harness = createWiersectTestHarness({
			sentinelx: { apiKey: 'sx_ig_carousel', fetchImpl: mockFetch }
		})
		cleanups.push(() => harness.close())

		await harness.client.register(sentinelxPlugin({ categories: ['downloader'] }))
		harness.clearOutbox()
		await harness.injectText('628111@s.whatsapp.net', '!ig https://instagram.com/p/bali')
		await harness.waitForOutbox(entry => 'video' in entry.content)

		expect(harness.outbox).toHaveLength(2)
		const first = harness.outbox[0]!.content as { image?: unknown; caption?: string }
		const second = harness.outbox[1]!.content as { video?: unknown; caption?: string }
		expect(Buffer.isBuffer(first.image)).toBe(true)
		expect(first.caption).toContain('*Liburan Bali*')
		expect(first.caption).toContain('❤️ 4.5K')
		expect(Buffer.isBuffer(second.video)).toBe(true)
		expect(second.caption).toBeUndefined()
	})

	it('allows optional or empty string pp in maker.welcome() and maker.goodbye() per Bot Flow default avatar docs', async () => {
		let uploadCalled = false
		const seenBodies: Array<{ path: string; body: Record<string, unknown> }> = []

		const mockFetch: typeof fetch = async (input, init) => {
			const parsed = new URL(String(input))
			if (parsed.pathname === '/api/v1/upload') {
				uploadCalled = true
				return jsonResponse({ status: true, data: { url: 'https://tools.sentinelx.me/file/up.png' } })
			}

			const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
			seenBodies.push({ path: parsed.pathname, body })
			return jsonResponse({
				status: true,
				data: { url: 'https://tools.sentinelx.me/file/welcome-default.png', mime: 'image/png' }
			})
		}

		const sx = createSentinelXClient({ apiKey: 'sx_botflow', fetchImpl: mockFetch })

		// Simulates `const pp = await sock.profilePictureUrl(jid, 'image').catch(() => '')`
		const w1 = await sx.maker.welcome({ name: 'Budi', pp: '' })
		const g1 = await sx.maker.goodbye({ name: 'Siti' })
		const w2 = await sx.maker.welcome({ name: 'Andi', pp: null, bg: '   ' })

		expect(uploadCalled).toBe(false)
		expect(w1.url).toBe('https://tools.sentinelx.me/file/welcome-default.png')
		expect(g1.url).toBe('https://tools.sentinelx.me/file/welcome-default.png')
		expect(w2.url).toBe('https://tools.sentinelx.me/file/welcome-default.png')
		expect(seenBodies).toEqual([
			{ path: '/api/v1/maker/welcome', body: { name: 'Budi' } },
			{ path: '/api/v1/maker/goodbye', body: { name: 'Siti' } },
			{ path: '/api/v1/maker/welcome', body: { name: 'Andi' } }
		])
	})
})
