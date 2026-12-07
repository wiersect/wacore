import {
	antiCallPlugin,
	Browsers,
	connectWiersect,
	createCarousel,
	createInteractive,
	createSections,
	createWiersectStage,
	createWizardScene,
	Filters,
	moderationPlugin,
	WIERSECT_VERSION,
	type WizardContext
} from '../src'

async function main() {
	const phoneForPairing = process.env.PAIR_PHONE
	const customCode = process.env.PAIR_CODE || 'WIERSECT'

	const checkoutScene = createWizardScene(
		'checkout',
		async ctx => {
			await ctx.reply('Langkah 1/2: Ketik nama paket yang ingin kamu pesan (ketik `!batal` untuk membatalkan):')
			ctx.wizard.next()
		},
		async ctx => {
			ctx.wizard.state.plan = ctx.text
			await ctx.reply(`Langkah 2/2: Pesanan *${ctx.text}* dicatat! Ketik *YA* untuk konfirmasi.`)
			ctx.wizard.next()
		},
		async ctx => {
			if (ctx.text.trim().toUpperCase() === 'YA') {
				await ctx.reply(`Pesanan *${String(ctx.wizard.state.plan)}* berhasil dikonfirmasi!`)
			} else {
				await ctx.reply('Konfirmasi dibatalkan.')
			}

			ctx.scene.leave()
		}
	)

	const stage = createWiersectStage([checkoutScene], {
		ttlMs: 180_000,
		onCancel: async ctx => {
			await ctx.reply('Sesi wizard dibatalkan.')
		}
	})

	const session = process.env.VAULT_PASSPHRASE
		? {
				type: 'vault' as const,
				filePath: './wiersect.vault',
				passphrase: process.env.VAULT_PASSPHRASE
			}
		: process.env.WIERSECT_SESSION || './wiersect-session.db'

	const client = await connectWiersect({
		session,
		store: './wiersect-store.db',
		stage,
		inspector: true,
		dedup: true,
		mcp: true,
		outbox: true,
		browser: Browsers.wiersect('Chrome'),
		showBanner: true,
		antiSpam: {
			minDelayMs: 600,
			jitterMs: 300,
			perChatMinDelayMs: 800,
			simulateTypingMs: 350,
			maxRetries: 2
		},
		autoReconnect: {
			maxAttempts: 10,
			baseDelayMs: 1_500,
			maxDelayMs: 30_000
		},
		plugins: [
			antiCallPlugin({ replyMessage: 'Nomor ini adalah bot otomatis dan tidak menerima panggilan.' }),
			moderationPlugin({ antiGroupLink: true, maxMessagesInWindow: 6, windowMs: 5_000, action: 'delete' })
		],
		bridge: process.env.BRIDGE_PORT
			? {
					port: Number(process.env.BRIDGE_PORT),
					apiKey: process.env.BRIDGE_API_KEY
				}
			: undefined
	})

	if (client.bridge) {
		const info = await client.bridge.start()
		console.log(`REST & Prometheus Bridge listening at ${info.url}`)
	}

	client.ev.on('connection.update', async ({ connection, qr }) => {
		if (qr && phoneForPairing && !client.authState.creds.registered) {
			await client.requestCustomPairingCode(phoneForPairing, customCode, { printBanner: true })
		}

		if (connection === 'open') {
			console.log(`Connected as ${client.user?.id} (backend: ${client.sessionBackend})`)
		}
	})

	client.router.command(
		'ping',
		async ctx => {
			await ctx.react('⚡')
			const snap = client.telemetry?.getSnapshot({ queueSize: client.sendQueue.size })
			await ctx.reply(`Pong! Device: ${ctx.device} | Uptime: ${snap?.uptimeSec ?? 0}s`)
		},
		{ description: 'Cek latency & telemetri bot', category: 'General' }
	)

	client.router.command(
		'order',
		async ctx => {
			await (ctx as WizardContext).scene.enter('checkout')
		},
		{ description: 'Mulai wizard pemesanan interaktif', category: 'Wizard' }
	)

	client.router.command(
		['menu', 'help'],
		async ctx => {
			await client.presence.simulateTyping(ctx.chat, 300)

			const sections = createSections()
				.section(`v${WIERSECT_VERSION} Highlights`, s =>
					s
						.row('Carousel Card', 'demo_carousel', 'Kartu geser interaktif')
						.row('Daftar Command', 'demo_help', 'Auto-generated help menu')
				)
				.build()

			const menu = createInteractive()
				.title(`@wiersect/wacore v${WIERSECT_VERSION}`)
				.body('Halo! Pilih fitur dari tombol interaktif di bawah ini:')
				.footer('Powered by Wiersect Engine')
				.quickReply('Ping ⚡', 'btn_ping')
				.copy('Copy Package', '@wiersect/wacore')
				.singleSelect('Buka Menu', sections)

			await client.messages.sendInteractive(ctx.chat, menu, { quoted: ctx.raw })
		},
		{ description: 'Tampilkan menu interaktif', category: 'General' }
	)

	client.router.action('btn_ping', async ctx => {
		await ctx.reply('Tombol Ping berhasil diklik!')
	})

	client.router.action('demo_help', async ctx => {
		await ctx.reply(client.router.generateHelpText(`@wiersect/wacore v${WIERSECT_VERSION} Commands`))
	})

	client.router.action('demo_carousel', async ctx => {
		const carousel = createCarousel()
			.text(`Katalog Platform @wiersect/wacore v${WIERSECT_VERSION}`)
			.footer('Geser kartu ke samping')
			.card(c => c.title('AES-256-GCM Vault').body('Sesi terenkripsi scrypt + AAD').quickReply('Ping', 'btn_ping'))
			.card(c =>
				c
					.title('Coordinators & Redis')
					.body('Domain API + RESP2 Redis + Composite Auth')
					.copy('Salin', '@wiersect/wacore')
			)

		await client.messages.sendCarousel(ctx.chat, carousel, { quoted: ctx.raw })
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
			middlewares: [
				Filters.cooldown(3_000, async ctx => {
					await ctx.reply('Tunggu sebentar sebelum buat stiker lagi.')
				})
			]
		}
	)

	client.router.onError(async (err, ctx) => {
		client.telemetry?.recordError()
		console.error('Router error:', err)
		await ctx.reply('Terjadi kesalahan saat memproses perintah.')
	})
}

main().catch(error => {
	console.error(error)
	process.exit(1)
})
