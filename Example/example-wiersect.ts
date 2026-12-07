import {
	Browsers,
	connectWiersect,
	createCarousel,
	createInteractive,
	createSections,
	Filters
} from '../src'

async function main() {
	const phoneForPairing = process.env.PAIR_PHONE
	const customCode = process.env.PAIR_CODE || 'WIERSECT'

	const client = await connectWiersect({
		session: process.env.WIERSECT_SESSION || './wiersect-session.db',
		browser: Browsers.wiersect('Chrome'),
		showBanner: true,
		store: {
			filePath: './wiersect-store.json',
			autoSaveMs: 30_000,
			maxMessagesPerChat: 250
		},
		antiSpam: {
			minDelayMs: 600,
			jitterMs: 300,
			simulateTypingMs: 400
		},
		autoReconnect: {
			maxAttempts: 10,
			baseDelayMs: 1_500,
			maxDelayMs: 30_000
		}
	})

	client.ev.on('connection.update', async ({ connection, qr }) => {
		if (qr && phoneForPairing && !client.authState.creds.registered) {
			await client.requestCustomPairingCode(phoneForPairing, customCode, { printBanner: true })
		}

		if (connection === 'open') {
			console.log(`Connected as ${client.user?.id} (session backend: ${client.sessionBackend})`)
		}
	})

	client.router.command(
		'ping',
		async ctx => {
			await ctx.react('⚡')
			await ctx.reply(`Pong! Device: ${ctx.device}`)
		},
		{ description: 'Cek respon bot', category: 'General' }
	)

	client.router.command(
		['menu', 'help'],
		async ctx => {
			const sections = createSections()
				.section('Demo Fitur', s =>
					s
						.row('Carousel Card', 'demo_carousel', 'Contoh kartu geser interaktif')
						.row('Daftar Command', 'demo_help', 'Auto-generated help menu')
				)
				.build()

			const menu = createInteractive()
				.title('@wiersect/wacore')
				.body('Halo! Pilih aksi dari tombol interaktif di bawah ini:')
				.footer('Powered by Wiersect Engine')
				.quickReply('Ping ⚡', 'btn_ping')
				.copy('Copy Nama Package', '@wiersect/wacore')
				.singleSelect('Buka Daftar Fitur', sections)
				.build()

			await ctx.reply(menu)
		},
		{ description: 'Tampilkan menu interaktif', category: 'General' }
	)

	client.router.action('btn_ping', async ctx => {
		await ctx.reply('Tombol Ping berhasil diklik!')
	})

	client.router.action('demo_help', async ctx => {
		await ctx.reply(client.router.generateHelpText('@wiersect/wacore Commands'))
	})

	client.router.action('demo_carousel', async ctx => {
		const carousel = createCarousel()
			.text('Katalog Fitur @wiersect/wacore')
			.footer('Geser kartu ke samping')
			.card(c => c.title('Interactive UI').body('Native Flow, List, Template & Carousel').quickReply('Ping', 'btn_ping'))
			.card(c => c.title('Zero-Dep Sticker').body('WebP EXIF packname & author bawaan').copy('Salin', '@wiersect/wacore'))
			.build()

		await ctx.reply(carousel)
	})

	client.router.command(
		'sticker',
		async ctx => {
			const target = ctx.quoted?.isMedia ? ctx.quoted : ctx.isMedia ? ctx : undefined
			if (!target) {
				await ctx.reply('Kirim atau reply gambar dengan perintah `!sticker`')
				return
			}

			const mediaBuffer = await target.download()
			await client.sendSticker(
				ctx.chat,
				mediaBuffer,
				{
					packName: 'Wiersect Stickers',
					packPublisher: '@wiersect/wacore',
					emojis: ['🔥']
				},
				{ quoted: ctx.raw }
			)
		},
		{
			description: 'Ubah gambar jadi stiker dengan EXIF Wiersect',
			category: 'Media',
			middlewares: [Filters.cooldown(3_000, ctx => ctx.reply('Tunggu sebentar sebelum buat stiker lagi.'))]
		}
	)

	client.router.onError(async (err, ctx) => {
		console.error('Router error:', err)
		await ctx.reply('Terjadi kesalahan saat memproses perintah.')
	})
}

main().catch(error => {
	console.error(error)
	process.exit(1)
})
