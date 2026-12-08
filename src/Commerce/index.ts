import { Boom } from '@hapi/boom'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createCarousel, createInteractive } from '../Interactive'
import { openSqliteSnapshotTable, type SqliteDatabaseTarget, type SqliteSnapshotHandle } from '../Store/sqlite-kv'
import type { AnyRegularMessageContent } from '../Types'
import { jidNormalizedUser } from '../WABinary'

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

export type CartManagerSnapshot = {
	products: CommerceProduct[]
	discounts: DiscountRule[]
	carts: Array<{
		customerJid: string
		items: Array<{ product: CommerceProduct; quantity: number }>
		discountCode?: string
		expiresAt: number
	}>
	orders: CommerceOrder[]
}

const ZERO_DECIMAL_CURRENCIES = new Set([
	'BIF',
	'CLP',
	'DJF',
	'GNF',
	'IDR',
	'JPY',
	'KMF',
	'KRW',
	'MGA',
	'PYG',
	'RWF',
	'UGX',
	'VND',
	'VUV',
	'XAF',
	'XOF',
	'XPF'
])

const normJid = (jid: string): string => jidNormalizedUser(jid) || jid

const getCurrencyFactor = (currency: string): number => (ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 1 : 100)

const roundMoney = (amount: number, currency: string): number => {
	const factor = getCurrencyFactor(currency)
	return Math.round((amount + Number.EPSILON) * factor) / factor
}

const assertNonNegativeFinite = (value: number, label: string): void => {
	if (!Number.isFinite(value) || value < 0) {
		throw new Boom(`Invalid ${label}: must be a finite non-negative number`, { statusCode: 400 })
	}
}

/**
 * Formats a numeric price cleanly for WhatsApp receipts and catalogs.
 */
export const formatCurrency = (amount: number, currency = 'IDR', locale = 'id-ID'): string => {
	try {
		return new Intl.NumberFormat(locale, {
			style: 'currency',
			currency,
			maximumFractionDigits: ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2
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
	private sqliteHandle?: SqliteSnapshotHandle

	constructor(options: CartManagerOptions = {}) {
		if (options.taxRate !== undefined) {
			assertNonNegativeFinite(options.taxRate, 'taxRate')
		}

		if (options.ttlMs !== undefined) {
			assertNonNegativeFinite(options.ttlMs, 'ttlMs')
		}

		this.currency = options.currency ?? 'IDR'
		this.taxRate = options.taxRate ?? 0
		this.ttlMs = Math.max(5_000, options.ttlMs ?? 3_600_000)
	}

	private persistState(): void {
		this.sqliteHandle?.save(this.exportSnapshot())
	}

	async bindSqlite(dbPathOrHandle: SqliteDatabaseTarget, namespace = 'cart'): Promise<this> {
		this.close()
		this.sqliteHandle = await openSqliteSnapshotTable(dbPathOrHandle, namespace)
		const saved = this.sqliteHandle.load<CartManagerSnapshot>()
		if (saved && typeof saved === 'object') {
			this.importSnapshot(saved)
		} else {
			this.persistState()
		}

		return this
	}

	close(): void {
		this.sqliteHandle?.close()
		this.sqliteHandle = undefined
	}

	exportSnapshot(): CartManagerSnapshot {
		return {
			products: Array.from(this.products.values()).map(p => ({ ...p })),
			discounts: Array.from(this.discounts.values()).map(d => ({ ...d })),
			carts: Array.from(this.carts.entries()).map(([customerJid, cart]) => ({
				customerJid,
				items: Array.from(cart.items.values()).map(entry => ({
					product: { ...entry.product },
					quantity: entry.quantity
				})),
				...(cart.discountCode ? { discountCode: cart.discountCode } : {}),
				expiresAt: cart.expiresAt
			})),
			orders: Array.from(this.orders.values()).map(order => ({
				...order,
				items: order.items.map(i => ({ ...i, product: { ...i.product } }))
			}))
		}
	}

	importSnapshot(snapshot: CartManagerSnapshot): void {
		this.products.clear()
		for (const p of snapshot.products ?? []) {
			this.products.set(p.id, { ...p })
		}

		this.discounts.clear()
		for (const d of snapshot.discounts ?? []) {
			this.discounts.set(d.code.trim().toUpperCase(), { ...d, code: d.code.trim().toUpperCase() })
		}

		this.carts.clear()
		for (const c of snapshot.carts ?? []) {
			const items = new Map<string, { product: CommerceProduct; quantity: number }>()
			for (const entry of c.items ?? []) {
				items.set(entry.product.id, { product: { ...entry.product }, quantity: entry.quantity })
			}

			this.carts.set(normJid(c.customerJid), {
				items,
				...(c.discountCode ? { discountCode: c.discountCode } : {}),
				expiresAt: c.expiresAt
			})
		}

		this.orders.clear()
		for (const o of snapshot.orders ?? []) {
			this.orders.set(o.orderId, {
				...o,
				items: o.items.map(i => ({ ...i, product: { ...i.product } }))
			})
		}

		this.persistState()
	}

	registerProduct(product: CommerceProduct): this {
		assertNonNegativeFinite(product.price, 'product price')
		if (product.stock !== undefined) {
			assertNonNegativeFinite(product.stock, 'product stock')
		}

		this.products.set(product.id, { ...product, currency: product.currency ?? this.currency })
		this.persistState()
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
		assertNonNegativeFinite(rule.value, 'discount value')
		if (rule.minSubtotal !== undefined) {
			assertNonNegativeFinite(rule.minSubtotal, 'discount minSubtotal')
		}

		this.discounts.set(rule.code.trim().toUpperCase(), { ...rule, code: rule.code.trim().toUpperCase() })
		this.persistState()
		return this
	}

	private getOrCreateCart(jid: string, now = Date.now()): StoredCart {
		const key = normJid(jid)
		const existing = this.carts.get(key)
		if (existing && existing.expiresAt > now) {
			existing.expiresAt = now + this.ttlMs
			return existing
		}

		const fresh: StoredCart = { items: new Map(), expiresAt: now + this.ttlMs }
		this.carts.set(key, fresh)
		return fresh
	}

	addItem(jid: string, productOrId: string | CommerceProduct, quantity = 1): CartSummary {
		if (!Number.isFinite(quantity) || Math.floor(quantity) < 1) {
			throw new Boom('Invalid quantity: must be a finite integer >= 1', { statusCode: 400 })
		}

		const product = typeof productOrId === 'string' ? this.products.get(productOrId) : productOrId
		if (!product) {
			throw new Boom(`Product not found: ${String(productOrId)}`, { statusCode: 404 })
		}

		assertNonNegativeFinite(product.price, 'product price')
		const liveProduct = this.products.get(product.id) ?? product
		if (liveProduct.stock !== undefined) {
			assertNonNegativeFinite(liveProduct.stock, 'product stock')
		}

		const key = normJid(jid)
		const qty = Math.floor(quantity)
		const cart = this.getOrCreateCart(key)
		const prev = cart.items.get(product.id)
		const nextQty = (prev?.quantity ?? 0) + qty

		if (liveProduct.stock !== undefined && nextQty > liveProduct.stock) {
			throw new Boom(`Insufficient stock for "${product.name}" (available: ${liveProduct.stock})`, { statusCode: 400 })
		}

		cart.items.set(product.id, { product: liveProduct, quantity: nextQty })
		this.persistState()
		return this.getSummary(key)
	}

	setQuantity(jid: string, productId: string, quantity: number): CartSummary {
		if (!Number.isFinite(quantity)) {
			throw new Boom('Invalid quantity: must be a finite number', { statusCode: 400 })
		}

		const key = normJid(jid)
		const cart = this.getOrCreateCart(key)
		const entry = cart.items.get(productId)
		if (!entry) {
			return this.getSummary(key)
		}

		const qty = Math.floor(quantity)
		if (qty <= 0) {
			cart.items.delete(productId)
		} else {
			const liveStock = this.products.get(productId)?.stock ?? entry.product.stock
			if (liveStock !== undefined && qty > liveStock) {
				throw new Boom(`Insufficient stock for "${entry.product.name}" (available: ${liveStock})`, { statusCode: 400 })
			}

			entry.quantity = qty
		}

		this.persistState()
		return this.getSummary(key)
	}

	removeItem(jid: string, productId: string): CartSummary {
		const key = normJid(jid)
		const cart = this.carts.get(key)
		cart?.items.delete(productId)
		this.persistState()
		return this.getSummary(key)
	}

	clearCart(jid: string): void {
		this.carts.delete(normJid(jid))
		this.persistState()
	}

	applyDiscount(jid: string, code: string): CartSummary {
		const normalized = code.trim().toUpperCase()
		const rule = this.discounts.get(normalized)
		if (!rule) {
			throw new Boom(`Invalid discount code: "${code}"`, { statusCode: 400 })
		}

		const key = normJid(jid)
		const cart = this.getOrCreateCart(key)
		cart.discountCode = normalized
		this.persistState()
		return this.getSummary(key)
	}

	getSummary(jid: string, now = Date.now()): CartSummary {
		const key = normJid(jid)
		const cart = this.carts.get(key)
		if (!cart || cart.expiresAt <= now) {
			this.carts.delete(key)
			return {
				customerJid: key,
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
			const lineTotal = roundMoney(product.price * quantity, this.currency)
			subtotal = roundMoney(subtotal + lineTotal, this.currency)
			items.push({ product: { ...product }, quantity, subtotal: lineTotal })
		}

		let discountAmount = 0
		let appliedCode: string | undefined
		if (cart.discountCode) {
			const rule = this.discounts.get(cart.discountCode)
			if (rule && (!rule.minSubtotal || subtotal >= rule.minSubtotal)) {
				appliedCode = rule.code
				discountAmount =
					rule.type === 'percent'
						? roundMoney((subtotal * Math.min(100, rule.value)) / 100, this.currency)
						: roundMoney(Math.min(subtotal, rule.value), this.currency)
			}
		}

		const taxable = roundMoney(Math.max(0, subtotal - discountAmount), this.currency)
		const taxAmount = roundMoney(taxable * this.taxRate, this.currency)
		const total = roundMoney(taxable + taxAmount, this.currency)

		return {
			customerJid: key,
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
		const key = normJid(jid)
		const summary = this.getSummary(key)
		if (summary.items.length === 0) {
			throw new Boom('Cannot checkout an empty cart', { statusCode: 400 })
		}

		// Phase 1: Re-validate live stock for all items before mutating inventory
		for (const item of summary.items) {
			const currentProduct = this.products.get(item.product.id)
			const available = currentProduct?.stock ?? item.product.stock
			if (available !== undefined && item.quantity > available) {
				throw new Boom(`Insufficient stock for "${item.product.name}" (available: ${available})`, {
					statusCode: 400
				})
			}
		}

		// Phase 2: Atomically deduct stock for registered products
		for (const item of summary.items) {
			const currentProduct = this.products.get(item.product.id)
			if (currentProduct?.stock !== undefined) {
				currentProduct.stock -= item.quantity
			}
		}

		let orderId: string
		do {
			orderId = `ORD-${randomBytes(4).toString('hex').toUpperCase()}`
		} while (this.orders.has(orderId))

		const order: CommerceOrder = {
			...summary,
			orderId,
			status: 'pending',
			createdAt: Date.now()
		}
		this.orders.set(orderId, order)
		this.carts.delete(key)
		this.persistState()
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

		const prevStatus = order.status
		if (status === 'cancelled' && (prevStatus === 'pending' || prevStatus === 'paid')) {
			for (const item of order.items) {
				const currentProduct = this.products.get(item.product.id)
				if (currentProduct?.stock !== undefined) {
					currentProduct.stock += item.quantity
				}
			}
		}

		order.status = status
		this.persistState()
		return order
	}
}

export const createCartManager = (options?: CartManagerOptions): WiersectCartManager => new WiersectCartManager(options)

export const createSqliteCartManager = async (
	dbPathOrHandle: SqliteDatabaseTarget,
	options?: CartManagerOptions,
	namespace = 'cart'
): Promise<WiersectCartManager> => {
	const manager = new WiersectCartManager(options)
	return manager.bindSqlite(dbPathOrHandle, namespace)
}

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
	const stripped = opts.signature.replace(/^sha(?:256|512)=/i, '').trim()
	const provided = enc === 'hex' ? stripped.toLowerCase() : stripped
	const bufA = Buffer.from(expected, 'utf8')
	const bufB = Buffer.from(provided, 'utf8')
	if (bufA.length !== bufB.length) {
		return false
	}

	return timingSafeEqual(bufA, bufB)
}
