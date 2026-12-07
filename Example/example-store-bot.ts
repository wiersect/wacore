import {
	buildCatalogCarousel,
	buildCheckoutInteractive,
	connectWiersect,
	createCartManager,
	formatReceiptText
} from '../src'

async function main() {
	const cart = createCartManager({ currency: 'IDR', taxRate: 0.11 })
	cart
		.registerProduct({ id: 'basic', name: 'Paket Basic', price: 25_000, description: 'Cocok untuk bot personal' })
		.registerProduct({ id: 'pro', name: 'Paket Pro', price: 75_000, description: 'Multi-fitur + antrean prioritas' })
		.registerDiscount({ code: 'WIERSECT10', type: 'percent', value: 10 })

	const client = await connectWiersect({
		session: './data/store-session.db',
		store: './data/store-messages.db',
		showBanner: true,
		inspector: true,
		dedup: true,
		outbox: true,
		bridge: { port: Number(process.env.PORT || 3000), apiKey: process.env.BRIDGE_API_KEY },
		antiSpam: true,
		autoReconnect: true
	})

	client.router.command('katalog', async ctx => {
		await ctx.reply(buildCatalogCarousel(cart.listProducts(), { headerText: 'Katalog Toko @wiersect/wacore' }))
	})

	client.router.action(/^cart_add:(.+)$/, async ctx => {
		const productId = ctx.match?.[1] ?? ''
		const summary = cart.addItem(ctx.sender, productId, 1)
		await ctx.reply(buildCheckoutInteractive(summary, { paymentCode: '88001234567890' }))
	})

	client.router.command('promo', async ctx => {
		const code = ctx.args[0] ?? ''
		const summary = cart.applyDiscount(ctx.sender, code)
		await ctx.reply(buildCheckoutInteractive(summary, { paymentCode: '88001234567890' }))
	})

	client.router.action(/^order_confirm:/, async ctx => {
		const order = cart.checkout(ctx.sender)
		await ctx.reply(formatReceiptText(order, { storeName: 'Toko @wiersect/wacore' }))
	})

	client.router.action(/^order_cancel:/, async ctx => {
		cart.clearCart(ctx.sender)
		await ctx.reply('Pesanan dibatalkan dan keranjang dikosongkan.')
	})

	client.router.onError(async (err, ctx) => {
		console.error('Store bot error:', err)
		await ctx.reply(err instanceof Error ? err.message : 'Terjadi kesalahan saat memproses pesanan.')
	})

	const info = await client.bridge!.start()
	console.log(`Store Dashboard running at ${info.url}/dashboard`)
}

void main()
