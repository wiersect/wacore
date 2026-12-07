import { Boom } from '@hapi/boom'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createCarousel, createInteractive } from '../Interactive'
import type { AnyRegularMessageContent } from '../Types'

export type CommerceProduct = {
	id: string
	name: string
	price: number
	currency?: string
	description?: string
	category?: string
	imageUrl?: string
	stock?: number
}

export type CartItem = {
	product: CommerceProduct
	quantity: number
	subtotal: number
}

export type DiscountRule = {
	code: string
	type: 'percent' | 'fixed'
	value: number
	minSubtotal?: number
}

export type CartSummary = {
	customerJid: string
	currency: string
	items: CartItem[]
	subtotal: number
	discountCode?: string
	discountAmount: number
	taxRate: number
	taxAmount: number
	total: number
}

export type CommerceOrder = CartSummary & {
	orderId: string
	status: 'pending' | 'paid' | 'cancelled'
	createdAt: number
}

export type CartManagerOptions = {
	currency?: string
	/** Optional tax rate fraction (e.g. `0.11` for 11% VAT; default: `0`) */
	taxRate?: number
	/** Cart TTL expiration in ms (default: `3_600_000` = 1 hour) */
	ttlMs?: number
}

type StoredCart = {
	items: Map<string, { product: CommerceProduct; quantity: number }>
	discountCode?: string
	expiresAt: number
}

/**
 * Formats a numeric price cleanly for WhatsApp receipts and catalogs.
 */
export const formatCurrency = (amount: number, currency = 'IDR', locale = 'id-ID'): string => {
	try {
		return new Intl.NumberFormat(locale, {
			style: 'currency',
			currency,
			maximumFractionDigits: currency === 'IDR' ? 0 : 2
		}).format(amount)
	} catch {
		return `${currency} ${amount.toLocaleString('en-US')}`
	}
}

/**
 * Per-customer WhatsApp shopping cart, promo discount, tax calculation, and order checkout manager.
 */
export class WiersectCartManager {
	private readonly products = new Map<string, CommerceProduct>()
	private readonly discounts = new Map<string, DiscountRule>()
	private readonly carts = new Map<string, StoredCart>()
	private readonly orders = new Map<string, CommerceOrder>()
	private readonly currency: string
	private readonly taxRate: number
	private readonly ttlMs: number

	constructor(options: CartManagerOptions = {}) {
		this.currency = options.currency ?? 'IDR'
		this.taxRate = Math.max(0, options.taxRate ?? 0)
		this.ttlMs = Math.max(5_000, options.ttlMs ?? 3_600_000)
	}

	registerProduct(product: CommerceProduct): this {
		this.products.set(product.id, { ...product, currency: product.currency ?? this.currency })
		return this
	}

	getProduct(id: string): CommerceProduct | undefined {
		return this.products.get(id)
	}

	listProducts(category?: string): CommerceProduct[] {
		const all = Array.from(this.products.values())
		return category ? all.filter(p => p.category === category) : all
	}

	registerDiscount(rule: DiscountRule): this {
		this.discounts.set(rule.code.trim().toUpperCase(), { ...rule, code: rule.code.trim().toUpperCase() })
		return this
	}

	private getOrCreateCart(jid: string, now = Date.now()): StoredCart {
		const existing = this.carts.get(jid)
		if (existing && existing.expiresAt > now) {
			existing.expiresAt = now + this.ttlMs
			return existing
		}

		const fresh: StoredCart = { items: new Map(), expiresAt: now + this.ttlMs }
		this.carts.set(jid, fresh)
		return fresh
	}

	addItem(jid: string, productOrId: string | CommerceProduct, quantity = 1): CartSummary {
		const product = typeof productOrId === 'string' ? this.products.get(productOrId) : productOrId
		if (!product) {
			throw new Boom(`Product not found: ${String(productOrId)}`, { statusCode: 404 })
		}

		const qty = Math.max(1, Math.floor(quantity))
		const cart = this.getOrCreateCart(jid)
		const prev = cart.items.get(product.id)
		const nextQty = (prev?.quantity ?? 0) + qty

		if (product.stock !== undefined && nextQty > product.stock) {
			throw new Boom(`Insufficient stock for "${product.name}" (available: ${product.stock})`, { statusCode: 400 })
		}

		cart.items.set(product.id, { product, quantity: nextQty })
		return this.getSummary(jid)
	}

	setQuantity(jid: string, productId: string, quantity: number): CartSummary {
		const cart = this.getOrCreateCart(jid)
		const entry = cart.items.get(productId)
		if (!entry) {
			return this.getSummary(jid)
		}

		if (quantity <= 0) {
			cart.items.delete(productId)
		} else {
			entry.quantity = Math.floor(quantity)
		}

		return this.getSummary(jid)
	}

	removeItem(jid: string, productId: string): CartSummary {
		const cart = this.carts.get(jid)
		cart?.items.delete(productId)
		return this.getSummary(jid)
	}

	clearCart(jid: string): void {
		this.carts.delete(jid)
	}

	applyDiscount(jid: string, code: string): CartSummary {
		const normalized = code.trim().toUpperCase()
		const rule = this.discounts.get(normalized)
		if (!rule) {
			throw new Boom(`Invalid discount code: "${code}"`, { statusCode: 400 })
		}

		const cart = this.getOrCreateCart(jid)
		cart.discountCode = normalized
		return this.getSummary(jid)
	}

	getSummary(jid: string, now = Date.now()): CartSummary {
		const cart = this.carts.get(jid)
		if (!cart || cart.expiresAt <= now) {
			this.carts.delete(jid)
			return {
				customerJid: jid,
				currency: this.currency,
				items: [],
				subtotal: 0,
				discountAmount: 0,
				taxRate: this.taxRate,
				taxAmount: 0,
				total: 0
			}
		}

		const items: CartItem[] = []
		let subtotal = 0
		for (const { product, quantity } of cart.items.values()) {
			const lineTotal = product.price * quantity
			subtotal += lineTotal
			items.push({ product, quantity, subtotal: lineTotal })
		}

		let discountAmount = 0
		let appliedCode: string | undefined
		if (cart.discountCode) {
			const rule = this.discounts.get(cart.discountCode)
			if (rule && (!rule.minSubtotal || subtotal >= rule.minSubtotal)) {
				appliedCode = rule.code
				discountAmount =
					rule.type === 'percent'
						? Math.round((subtotal * Math.min(100, rule.value)) / 100)
						: Math.min(subtotal, rule.value)
			}
		}

		const taxable = Math.max(0, subtotal - discountAmount)
		const taxAmount = Math.round(taxable * this.taxRate)
		const total = taxable + taxAmount

		return {
			customerJid: jid,
			currency: this.currency,
			items,
			subtotal,
			...(appliedCode ? { discountCode: appliedCode } : {}),
			discountAmount,
			taxRate: this.taxRate,
			taxAmount,
			total
		}
	}

	checkout(jid: string): CommerceOrder {
		const summary = this.getSummary(jid)
		if (summary.items.length === 0) {
			throw new Boom('Cannot checkout an empty cart', { statusCode: 400 })
		}

		const orderId = `ORD-${randomBytes(4).toString('hex').toUpperCase()}`
		const order: CommerceOrder = {
			...summary,
			orderId,
			status: 'pending',
			createdAt: Date.now()
		}
		this.orders.set(orderId, order)
		this.carts.delete(jid)
		return order
	}

	getOrder(orderId: string): CommerceOrder | undefined {
		return this.orders.get(orderId)
	}

	markOrderStatus(orderId: string, status: CommerceOrder['status']): CommerceOrder | undefined {
		const order = this.orders.get(orderId)
		if (!order) {
			return undefined
		}

		order.status = status
		return order
	}
}

export const createCartManager = (options?: CartManagerOptions): WiersectCartManager => new WiersectCartManager(options)

/**
 * Formats a clean WhatsApp receipt text block for a `CommerceOrder` or `CartSummary`.
 */
export const formatReceiptText = (
	order: CartSummary | CommerceOrder,
	opts: { storeName?: string; footer?: string; locale?: string } = {}
): string => {
	const storeName = opts.storeName ?? '@wiersect/wacore Store'
	const locale = opts.locale ?? 'id-ID'
	const lines: string[] = [`*${storeName}*`]

	if ('orderId' in order) {
		lines.push(`Order ID: \`${order.orderId}\` (${order.status.toUpperCase()})`)
	}

	lines.push('------------------------------')
	for (const item of order.items) {
		lines.push(`• ${item.product.name} x${item.quantity} — ${formatCurrency(item.subtotal, order.currency, locale)}`)
	}

	lines.push('------------------------------')
	lines.push(`Subtotal: ${formatCurrency(order.subtotal, order.currency, locale)}`)
	if (order.discountAmount > 0) {
		lines.push(
			`Diskon${order.discountCode ? ` (${order.discountCode})` : ''}: -${formatCurrency(order.discountAmount, order.currency, locale)}`
		)
	}

	if (order.taxAmount > 0) {
		lines.push(`Pajak: ${formatCurrency(order.taxAmount, order.currency, locale)}`)
	}

	lines.push(`*Total: ${formatCurrency(order.total, order.currency, locale)}*`)
	if (opts.footer) {
		lines.push('', opts.footer)
	}

	return lines.join('\n')
}

/**
 * Builds a ready-to-send interactive WhatsApp Product Carousel from a list of `CommerceProduct` items.
 */
export const buildCatalogCarousel = (
	products: CommerceProduct[],
	opts: { headerText?: string; footer?: string; buttonPrefix?: string; locale?: string } = {}
): AnyRegularMessageContent => {
	const prefix = opts.buttonPrefix ?? 'cart_add:'
	const locale = opts.locale ?? 'id-ID'
	const carousel = createCarousel()
		.text(opts.headerText ?? 'Katalog Produk')
		.footer(opts.footer ?? 'Geser untuk melihat produk lainnya')

	for (const prod of products) {
		carousel.card(card => {
			card.title(prod.name)
			const priceLabel = formatCurrency(prod.price, prod.currency ?? 'IDR', locale)
			card.body(prod.description ? `${priceLabel}\n${prod.description}` : priceLabel)
			if (prod.imageUrl) {
				card.image({ url: prod.imageUrl })
			}

			card.quickReply('Tambah ke Keranjang', `${prefix}${prod.id}`)
		})
	}

	return carousel.build()
}

/**
 * Builds a ready-to-send NativeFlow Interactive Checkout Card with copyable payment code
 * (Virtual Account / QRIS reference) and Confirm/Cancel quick replies.
 */
export const buildCheckoutInteractive = (
	order: CartSummary | CommerceOrder,
	opts: {
		title?: string
		footer?: string
		paymentCode?: string
		paymentLabel?: string
		confirmButtonId?: string
		cancelButtonId?: string
		locale?: string
	} = {}
): AnyRegularMessageContent => {
	const orderTag = 'orderId' in order ? order.orderId : 'cart'
	const builder = createInteractive()
		.title(opts.title ?? 'Ringkasan Checkout')
		.body(formatReceiptText(order, { storeName: opts.title ?? 'Checkout', locale: opts.locale }))
		.footer(opts.footer ?? 'Powered by @wiersect/wacore')

	if (opts.paymentCode) {
		builder.copy(opts.paymentLabel ?? 'Salin Kode Bayar', opts.paymentCode)
	}

	builder.quickReply('Konfirmasi Bayar', opts.confirmButtonId ?? `order_confirm:${orderTag}`)
	builder.quickReply('Batalkan', opts.cancelButtonId ?? `order_cancel:${orderTag}`)
	return builder.build()
}

/**
 * Constant-time HMAC payment webhook verifier compatible with SHA-256 / SHA-512
 * payment gateways (hex or base64 signatures, optional `sha256=` prefix).
 */
export const verifyPaymentSignature = (opts: {
	payload: string | Buffer
	signature: string
	secret: string
	algorithm?: 'sha256' | 'sha512'
	encoding?: 'hex' | 'base64'
}): boolean => {
	const algo = opts.algorithm ?? 'sha256'
	const enc = opts.encoding ?? 'hex'
	const expected = createHmac(algo, opts.secret).update(opts.payload).digest(enc)
	const provided = opts.signature.replace(/^sha(?:256|512)=/i, '').trim()
	const bufA = Buffer.from(expected, 'utf8')
	const bufB = Buffer.from(provided, 'utf8')
	if (bufA.length !== bufB.length) {
		return false
	}

	return timingSafeEqual(bufA, bufB)
}
