import type { RouterContext, RouterMiddleware } from '../Router'
import { jidNormalizedUser } from '../WABinary'

export type RbacRole = 'banned' | 'guest' | 'user' | 'vip' | 'moderator' | 'admin' | 'superadmin' | 'owner'

const ROLE_WEIGHT: Record<RbacRole, number> = {
	banned: -1,
	guest: 0,
	user: 10,
	vip: 20,
	moderator: 30,
	admin: 40,
	superadmin: 50,
	owner: 100
}

export type QuotaTierLimits = {
	free: number
	vip: number
}

export type RbacUserRecord = {
	jid: string
	role: RbacRole
	permissions: string[]
	vipExpiresAt?: number
	credits: number
	quotaDate?: string
	quotaUsed: Record<string, number>
}

export type RbacOptions = {
	owners?: string[]
	rolePermissions?: Partial<Record<RbacRole, string[]>>
	dailyQuotas?: Record<string, QuotaTierLimits>
}

const DEFAULT_ROLE_PERMS: Record<RbacRole, string[]> = {
	banned: [],
	guest: ['bot.read'],
	user: ['bot.read', 'bot.use'],
	vip: ['bot.read', 'bot.use', 'vip.*'],
	moderator: ['bot.read', 'bot.use', 'vip.*', 'group.moderate'],
	admin: ['bot.read', 'bot.use', 'vip.*', 'group.*', 'admin.*'],
	superadmin: ['*'],
	owner: ['*']
}

const normJid = (jid: string): string => jidNormalizedUser(jid) || jid

const utcDayKey = (now: number): string => new Date(now).toISOString().slice(0, 10)

const matchesPermission = (granted: string, required: string): boolean => {
	if (granted === '*' || granted === required) {
		return true
	}

	if (granted.endsWith('.*')) {
		const prefix = granted.slice(0, -1)
		return required.startsWith(prefix)
	}

	return false
}

/**
 * Role-Based Access Control (RBAC), wildcard permission engine, expiring VIP subscriptions,
 * credit wallets, and UTC-daily usage quota guards for `@wiersect/wacore`.
 */
export class WiersectRbac {
	private readonly users = new Map<string, RbacUserRecord>()
	private readonly rolePermissions: Record<RbacRole, string[]>
	private readonly dailyQuotas: Record<string, QuotaTierLimits>

	constructor(options: RbacOptions = {}) {
		this.rolePermissions = { ...DEFAULT_ROLE_PERMS, ...(options.rolePermissions ?? {}) }
		this.dailyQuotas = { ...(options.dailyQuotas ?? {}) }

		for (const ownerJid of options.owners ?? []) {
			this.setRole(ownerJid, 'owner')
		}
	}

	private getOrCreate(jid: string): RbacUserRecord {
		const key = normJid(jid)
		let rec = this.users.get(key)
		if (!rec) {
			rec = { jid: key, role: 'user', permissions: [], credits: 0, quotaUsed: {} }
			this.users.set(key, rec)
		}

		return rec
	}

	setRole(jid: string, role: RbacRole): RbacUserRecord {
		const rec = this.getOrCreate(jid)
		rec.role = role
		return rec
	}

	getRole(jid: string, now = Date.now()): RbacRole {
		const rec = this.users.get(normJid(jid))
		if (!rec) {
			return 'user'
		}

		if (rec.role === 'vip' && rec.vipExpiresAt !== undefined && rec.vipExpiresAt <= now) {
			rec.role = 'user'
			rec.vipExpiresAt = undefined
		}

		return rec.role
	}

	grantVip(jid: string, durationMs: number, now = Date.now()): RbacUserRecord {
		const rec = this.getOrCreate(jid)
		const base = rec.vipExpiresAt && rec.vipExpiresAt > now ? rec.vipExpiresAt : now
		rec.vipExpiresAt = base + Math.max(1_000, durationMs)
		if (ROLE_WEIGHT[rec.role] < ROLE_WEIGHT.vip) {
			rec.role = 'vip'
		}

		return rec
	}

	isVip(jid: string, now = Date.now()): boolean {
		const role = this.getRole(jid, now)
		if (ROLE_WEIGHT[role] >= ROLE_WEIGHT.vip) {
			return true
		}

		const rec = this.users.get(normJid(jid))
		return Boolean(rec?.vipExpiresAt && rec.vipExpiresAt > now)
	}

	grantPermission(jid: string, permission: string): void {
		const rec = this.getOrCreate(jid)
		if (!rec.permissions.includes(permission)) {
			rec.permissions.push(permission)
		}
	}

	revokePermission(jid: string, permission: string): void {
		const rec = this.users.get(normJid(jid))
		if (!rec) {
			return
		}

		rec.permissions = rec.permissions.filter(p => p !== permission)
	}

	hasRole(jid: string, minRole: RbacRole, now = Date.now()): boolean {
		return ROLE_WEIGHT[this.getRole(jid, now)] >= ROLE_WEIGHT[minRole]
	}

	can(jid: string, permission: string, now = Date.now()): boolean {
		const role = this.getRole(jid, now)
		if (role === 'banned') {
			return false
		}

		const rec = this.users.get(normJid(jid))
		const allPerms = [...(this.rolePermissions[role] ?? []), ...(rec?.permissions ?? [])]
		return allPerms.some(granted => matchesPermission(granted, permission))
	}

	addCredits(jid: string, amount: number): number {
		const rec = this.getOrCreate(jid)
		rec.credits = Math.max(0, rec.credits + amount)
		return rec.credits
	}

	deductCredits(jid: string, amount: number): boolean {
		const rec = this.getOrCreate(jid)
		if (rec.credits < amount) {
			return false
		}

		rec.credits -= amount
		return true
	}

	getCredits(jid: string): number {
		return this.users.get(normJid(jid))?.credits ?? 0
	}

	consumeQuota(
		jid: string,
		feature: string,
		cost = 1,
		now = Date.now()
	): { allowed: boolean; remaining: number; limit: number } {
		if (this.hasRole(jid, 'admin', now)) {
			return { allowed: true, remaining: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY }
		}

		const cfg = this.dailyQuotas[feature]
		if (!cfg) {
			return { allowed: true, remaining: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY }
		}

		const limit = this.isVip(jid, now) ? cfg.vip : cfg.free
		const rec = this.getOrCreate(jid)
		const today = utcDayKey(now)
		if (rec.quotaDate !== today) {
			rec.quotaDate = today
			rec.quotaUsed = {}
		}

		const used = rec.quotaUsed[feature] ?? 0
		if (used + cost > limit) {
			return { allowed: false, remaining: Math.max(0, limit - used), limit }
		}

		rec.quotaUsed[feature] = used + cost
		return { allowed: true, remaining: Math.max(0, limit - rec.quotaUsed[feature]), limit }
	}

	exportSnapshot(): RbacUserRecord[] {
		return Array.from(this.users.values()).map(u => ({
			...u,
			permissions: [...u.permissions],
			quotaUsed: { ...u.quotaUsed }
		}))
	}

	importSnapshot(records: RbacUserRecord[]): void {
		this.users.clear()
		for (const rec of records) {
			this.users.set(normJid(rec.jid), {
				...rec,
				jid: normJid(rec.jid),
				permissions: [...rec.permissions],
				quotaUsed: { ...rec.quotaUsed }
			})
		}
	}

	requireRole(minRole: RbacRole, onDeny?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware {
		return async (ctx, next) => {
			if (!this.hasRole(ctx.sender, minRole)) {
				await (onDeny ? onDeny(ctx) : ctx.reply(`Akses ditolak. Membutuhkan role minimal: *${minRole}*.`))
				return
			}

			await next()
		}
	}

	requirePermission(permission: string, onDeny?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware {
		return async (ctx, next) => {
			if (!this.can(ctx.sender, permission)) {
				await (onDeny ? onDeny(ctx) : ctx.reply(`Izin diperlukan: \`${permission}\`.`))
				return
			}

			await next()
		}
	}

	requireVip(onDeny?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware {
		return async (ctx, next) => {
			if (!this.isVip(ctx.sender)) {
				await (onDeny ? onDeny(ctx) : ctx.reply('Fitur ini khusus pengguna VIP.'))
				return
			}

			await next()
		}
	}

	requireQuota(
		feature: string,
		cost = 1,
		onDeny?: (ctx: RouterContext, limit: number) => void | Promise<void>
	): RouterMiddleware {
		return async (ctx, next) => {
			const res = this.consumeQuota(ctx.sender, feature, cost)
			if (!res.allowed) {
				await (onDeny ? onDeny(ctx, res.limit) : ctx.reply(`Kuota harian *${feature}* habis (${res.limit}/hari).`))
				return
			}

			await next()
		}
	}
}

export const createRbac = (options?: RbacOptions): WiersectRbac => new WiersectRbac(options)
