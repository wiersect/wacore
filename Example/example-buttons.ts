import makeWASocket, { getButtonResponse, useMultiFileAuthState } from '../src'

/**
 * Contoh penggunaan fitur Interactive Buttons, List, Carousel, dan parser klik tombol
 * pada WhiskeySockets/Baileys hasil modifikasi.
 *
 * Jalankan dengan: npm run example:buttons
 */
async function startBot() {
	const { state, saveCreds } = await useMultiFileAuthState('baileys_auth_info')
	const sock = makeWASocket({ auth: state })

	sock.ev.on('creds.update', saveCreds)

	sock.ev.on('messages.upsert', async ({ messages, type }) => {
		if (type !== 'notify') return

		for (const msg of messages) {
			if (!msg.message || msg.key.fromMe) continue
			const jid = msg.key.remoteJid!

			// 1. Menangkap klik tombol (support buttons, template, list, dan nativeFlow)
			const clicked = getButtonResponse(msg.message)
			if (clicked) {
				await sock.sendMessage(jid, {
					text: `Tombol diklik!\nTipe: ${clicked.type}\nID: ${clicked.id}\nLabel: ${clicked.text}`
				})
				continue
			}

			const text = msg.message.conversation || msg.message.extendedTextMessage?.text || ''

			// 2. Interactive NativeFlow Buttons (paling direkomendasikan di WA modern)
			if (text === '!menu') {
				await sock.sendMessage(
					jid,
					{
						title: 'Menu Utama',
						text: 'Pilih layanan yang kamu butuhkan:',
						footer: 'WhiskeySockets/Baileys Mod',
						interactiveButtons: [
							{ id: 'order_now', text: 'Pesan Sekarang' },
							{ url: 'https://example.com', text: 'Buka Website' },
							{ copy: 'PROMO2026', text: 'Salin Kupon' },
							{
								text: 'Pilih Kategori',
								sections: [
									{
										title: 'Produk Digital',
										rows: [
											{ title: 'Paket Basic', rowId: 'cat_basic', description: 'Mulai Rp15.000' },
											{ title: 'Paket Pro', rowId: 'cat_pro', description: 'Mulai Rp50.000' }
										]
									}
								]
							}
						]
					},
					{ ai: true }
				)
			}

			// 3. Classic / Hybrid Buttons
			if (text === '!buttons') {
				await sock.sendMessage(jid, {
					text: 'Contoh tombol klasik:',
					footer: 'Bot WA',
					buttons: [
						{ id: 'btn_ya', text: 'Ya' },
						{ id: 'btn_tidak', text: 'Tidak' }
					]
				})
			}

			// 4. List Message
			if (text === '!list') {
				await sock.sendMessage(jid, {
					title: 'Daftar Layanan',
					text: 'Klik tombol di bawah untuk memilih:',
					footer: 'Bot WA',
					buttonText: 'Lihat Daftar',
					sections: [
						{
							title: 'Bantuan',
							rows: [
								{ title: 'Cek Status', rowId: 'cek_status' },
								{ title: 'Hubungi Admin', rowId: 'hub_admin' }
							]
						}
					]
				})
			}

			// 5. Carousel Cards
			if (text === '!cards') {
				await sock.sendMessage(jid, {
					text: 'Rekomendasi Produk:',
					footer: 'Geser ke samping',
					cards: [
						{
							image: { url: 'https://picsum.photos/600/400?1' },
							title: 'Produk A',
							body: 'Kualitas premium',
							buttons: [{ id: 'beli_a', text: 'Beli A' }]
						},
						{
							image: { url: 'https://picsum.photos/600/400?2' },
							title: 'Produk B',
							body: 'Best seller bulan ini',
							buttons: [{ url: 'https://example.com/produk-b', text: 'Lihat Detail' }]
						}
					]
				})
			}
		}
	})
}

void startBot()
