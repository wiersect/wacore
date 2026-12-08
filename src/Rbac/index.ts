import { Boom } from '@hapi/boom'
import type { RouterContext, RouterMiddleware } from '../Router'
import { openSqliteSnapshotTable, type SqliteDatabaseTarget, type SqliteSnapshotHandle } from '../Store/sqlite-kv'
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

export type QuotaStatus = {
	used: number
	remaining: number
	limit: number
}

export type RbacUserRecord = {
	jid: string
	role: RbacRole
	baseRole?: RbacRole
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

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key)

const normJid = (jid: string): string => {
	const trimmed = jid.trim()
	if (/^\+?\d{7,15}$/.test(trimmed)) {
		return `${trimmed.replace(/\D/g, '')}@s.whatsapp.net`
	}

	return jidNormalizedUser(trimmed) || trimmed
}

const utcDayKey = (now: number): string => new Date(now).toISOString().slice(0, 10)

const matchesPermission = (granted: string, required: string): boolean => {
	if (granted === '*' || granted === required) {
		return true
	}

	if (granted.endsWith('.*')) {
		const prefix = granted.slice(0, -1)
		if (required.startsWith(prefix)) {
			return true
		}
	}

	if (!granted.includes('*')) {
		return false
	}

	const grantedParts = granted.split('.')
	const requiredParts = required.split('.')
	for (let i = 0; i < grantedParts.length; i++) {
		const g = grantedParts[i]
		if (g === '*' && i === grantedParts.length - 1) {
			return requiredParts.length >= grantedParts.length
		}

		const r = requiredParts[i]
		if (r === undefined) {
			return false
		}

		if (g !== '*' && g !== r) {
			return false
		}
	}

	return grantedParts.length === requiredParts.length
}

/**
 * Role-Based Access Control (RBAC), wildcard permission engine, expiring VIP subscriptions,
 * credit wallets, and UTC-daily usage quota guards for `@wiersect/wacore`.
 */
export class WiersectRbac {
	private readonly users = new Map<string, RbacUserRecord>()
	private readonly rolePermissions: Record<RbacRole, string[]>
	private readonly dailyQuotas: Record<string, QuotaTierLimits>
	private readonly initialOwners: string[]
	private sqliteHandle?: SqliteSnapshotHandle

	constructor(options: RbacOptions = {}) {
		this.rolePermissions = { ...DEFAULT_ROLE_PERMS, ...(options.rolePermissions ?? {}) }
		this.dailyQuotas = { ...(options.dailyQuotas ?? {}) }
		this.initialOwners = [...(options.owners ?? [])]

		for (const ownerJid of this.initialOwners) {
			this.setRole(ownerJid, 'owner')
		}
	}

	private persistState(): void {
		this.sqliteHandle?.save(this.exportSnapshot())
	}

	async bindSqlite(dbPathOrHandle: SqliteDatabaseTarget, namespace = 'rbac'): Promise<this> {
		this.close()
		this.sqliteHandle = await openSqliteSnapshotTable(dbPathOrHandle, namespace)
		const saved = this.sqliteHandle.load<RbacUserRecord[]>()
		if (Array.isArray(saved) && saved.length > 0) {
			this.users.clear()
			for (const rec of saved) {
				const normalized = normJid(rec.jid)
				this.users.set(normalized, {
					...rec,
					jid: normalized,
					permissions: [...rec.permissions],
					quotaUsed: { ...rec.quotaUsed }
				})
			}

			for (const ownerJid of this.initialOwners) {
				const rec = this.getOrCreate(ownerJid)
				rec.role = 'owner'
				rec.baseRole = 'owner'
			}
		} else {
			this.persistState()
		}

		return this
	}

	close(): void {
		this.sqliteHandle?.close()
		this.sqliteHandle = undefined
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

	private normalizeVip(rec: RbacUserRecord, now: number): void {
		if (rec.vipExpiresAt !== undefined && rec.vipExpiresAt <= now) {
			rec.vipExpiresAt = undefined
			if (rec.role === 'vip') {
				rec.role = rec.baseRole && rec.baseRole !== 'vip' ? rec.baseRole : 'user'
			}
		}
	}

	private peekEffectiveRole(rec: RbacUserRecord | undefined, now: number): { role: RbacRole; vipActive: boolean } {
		if (!rec) {
			return { role: 'user', vipActive: false }
		}

		const vipExpired = rec.vipExpiresAt !== undefined && rec.vipExpiresAt <= now
		const role: RbacRole =
			vipExpired && rec.role === 'vip' ? (rec.baseRole && rec.baseRole !== 'vip' ? rec.baseRole : 'user') : rec.role
		if (role === 'banned') {
			return { role: 'banned', vipActive: false }
		}

		const vipActive =
			ROLE_WEIGHT[role] >= ROLE_WEIGHT.vip || Boolean(rec.vipExpiresAt !== undefined && rec.vipExpiresAt > now)
		return { role, vipActive }
	}

	private resolveContextJids(
		ctx: Pick<RouterContext, 'sender' | 'senderAlt'> & { senderPn?: string; senderLid?: string }
	): string[] {
		const rawCandidates = [ctx.senderPn, ctx.sender, ctx.senderAlt, ctx.senderLid].filter((j): j is string =>
			Boolean(j)
		)
		const unique: string[] = []
		for (const candidate of rawCandidates) {
			const normalized = normJid(candidate)
			if (normalized && !unique.includes(normalized)) {
				unique.push(normalized)
			}
		}

		if (unique.length === 0) {
			return [normJid(ctx.sender)]
		}

		const registered = unique.filter(j => this.users.has(j))
		if (registered.length > 0) {
			return registered
		}

		return [unique[0]!]
	}

	setRole(jid: string, role: RbacRole): RbacUserRecord {
		const rec = this.getOrCreate(jid)
		rec.role = role
		if (role !== 'vip') {
			rec.baseRole = role
			if (role === 'banned') {
				rec.vipExpiresAt = undefined
			}
		} else if (!rec.baseRole || rec.baseRole === 'vip') {
			rec.baseRole = 'user'
		}

		this.persistState()
		return rec
	}

	getRole(jid: string, now = Date.now()): RbacRole {
		const rec = this.users.get(normJid(jid))
		if (!rec) {
			return 'user'
		}

		this.normalizeVip(rec, now)
		return rec.role
	}

	grantVip(jid: string, durationMs: number, now = Date.now()): RbacUserRecord {
		if (!Number.isFinite(durationMs) || durationMs <= 0) {
			throw new Boom('Invalid VIP duration: must be a finite positive number', { statusCode: 400 })
		}

		const rec = this.getOrCreate(jid)
		this.normalizeVip(rec, now)
		if (rec.role === 'banned') {
			return rec
		}

		const base = rec.vipExpiresAt && rec.vipExpiresAt > now ? rec.vipExpiresAt : now
		rec.vipExpiresAt = base + durationMs
		if (ROLE_WEIGHT[rec.role] < ROLE_WEIGHT.vip) {
			rec.baseRole = rec.role
			rec.role = 'vip'
		}

		this.persistState()
		return rec
	}

	isVip(jid: string, now = Date.now()): boolean {
		const role = this.getRole(jid, now)
		if (role === 'banned') {
			return false
		}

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
			this.persistState()
		}
	}

	revokePermission(jid: string, permission: string): void {
		const rec = this.users.get(normJid(jid))
		if (!rec) {
			return
		}

		rec.permissions = rec.permissions.filter(p => p !== permission)
		this.persistState()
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
		if (!Number.isFinite(amount) || amount < 0) {
			throw new Boom('Invalid credit amount: must be a finite non-negative number', { statusCode: 400 })
		}

		const rec = this.getOrCreate(jid)
		rec.credits = Math.max(0, rec.credits + amount)
		this.persistState()
		return rec.credits
	}

	deductCredits(jid: string, amount: number): boolean {
		if (!Number.isFinite(amount) || amount < 0) {
			throw new Boom('Invalid credit amount: must be a finite non-negative number', { statusCode: 400 })
		}

		const rec = this.getOrCreate(jid)
		if (rec.credits < amount) {
			return false
		}

		rec.credits -= amount
		this.persistState()
		return true
	}

	getCredits(jid: string): number {
		return this.users.get(normJid(jid))?.credits ?? 0
	}

	/**
	 * Pure read-only daily quota inspection without mutating user records or persisting SQLite state.
	 */
	getQuotaStatus(jid: string, feature: string, now = Date.now()): QuotaStatus {
		const rec = this.users.get(normJid(jid))
		const { role, vipActive } = this.peekEffectiveRole(rec, now)
		if (role === 'banned') {
			return { used: 0, remaining: 0, limit: 0 }
		}

		if (ROLE_WEIGHT[role] >= ROLE_WEIGHT.admin) {
			return { used: 0, remaining: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY }
		}

		const cfg = hasOwn(this.dailyQuotas, feature) ? this.dailyQuotas[feature] : undefined
		if (!cfg) {
			return { used: 0, remaining: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY }
		}

		const limit = vipActive ? cfg.vip : cfg.free
		const today = utcDayKey(now)
		const used = rec?.quotaDate === today && hasOwn(rec.quotaUsed, feature) ? (rec.quotaUsed[feature] ?? 0) : 0
		return { used, remaining: Math.max(0, limit - used), limit }
	}

	consumeQuota(
		jid: string,
		feature: string,
		cost = 1,
		now = Date.now()
	): { allowed: boolean; remaining: number; limit: number } {
		if (!Number.isFinite(cost) || cost < 0) {
			throw new Boom('Invalid quota cost: must be a finite non-negative number', { statusCode: 400 })
		}

		const role = this.getRole(jid, now)
		if (role === 'banned') {
			return { allowed: false, remaining: 0, limit: 0 }
		}

		if (ROLE_WEIGHT[role] >= ROLE_WEIGHT.admin) {
			return { allowed: true, remaining: Number.POSITIVE_INFINITY, limit: Number.POSITIVE_INFINITY }
		}

		const cfg = hasOwn(this.dailyQuotas, feature) ? this.dailyQuotas[feature] : undefined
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

		const used = hasOwn(rec.quotaUsed, feature) ? (rec.quotaUsed[feature] ?? 0) : 0
		if (used + cost > limit) {
			return { allowed: false, remaining: Math.max(0, limit - used), limit }
		}

		rec.quotaUsed[feature] = used + cost
		this.persistState()
		return { allowed: true, remaining: Math.max(0, limit - (rec.quotaUsed[feature] ?? 0)), limit }
	}

	exportSnapshot(now = Date.now()): RbacUserRecord[] {
		return Array.from(this.users.values()).map(u => {
			this.normalizeVip(u, now)
			return {
				...u,
				permissions: [...u.permissions],
				quotaUsed: { ...u.quotaUsed }
			}
		})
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

		this.persistState()
	}

	requireRole(minRole: RbacRole, onDeny?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware {
		return async (ctx, next) => {
			const jids = this.resolveContextJids(ctx)
			const isBanned = minRole !== 'banned' && jids.some(j => this.getRole(j) === 'banned')
			const allowed = !isBanned && jids.some(j => this.hasRole(j, minRole))
			if (!allowed) {
				await (onDeny ? onDeny(ctx) : ctx.reply(`Akses ditolak. Membutuhkan role minimal: *${minRole}*.`))
				return
			}

			await next()
		}
	}

	requirePermission(permission: string, onDeny?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware {
		return async (ctx, next) => {
			const jids = this.resolveContextJids(ctx)
			const isBanned = jids.some(j => this.getRole(j) === 'banned')
			const allowed = !isBanned && jids.some(j => this.can(j, permission))
			if (!allowed) {
				await (onDeny ? onDeny(ctx) : ctx.reply(`Izin diperlukan: \`${permission}\`.`))
				return
			}

			await next()
		}
	}

	requireVip(onDeny?: (ctx: RouterContext) => void | Promise<void>): RouterMiddleware {
		return async (ctx, next) => {
			const jids = this.resolveContextJids(ctx)
			const isBanned = jids.some(j => this.getRole(j) === 'banned')
			const allowed = !isBanned && jids.some(j => this.isVip(j))
			if (!allowed) {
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
			const jids = this.resolveContextJids(ctx)
			const targetJid =
				jids.find(j => this.getRole(j) === 'banned') ??
				jids.find(j => this.hasRole(j, 'admin')) ??
				jids.find(j => this.isVip(j)) ??
				jids[0] ??
				ctx.sender
			const res = this.consumeQuota(targetJid, feature, cost)
			if (!res.allowed) {
				await (onDeny ? onDeny(ctx, res.limit) : ctx.reply(`Kuota harian *${feature}* habis (${res.limit}/hari).`))
				return
			}

			await next()
		}
	}
}

export const createRbac = (options?: RbacOptions): WiersectRbac => new WiersectRbac(options)

export const createSqliteRbac = async (
	dbPathOrHandle: SqliteDatabaseTarget,
	options?: RbacOptions,
	namespace = 'rbac'
): Promise<WiersectRbac> => {
	const rbac = new WiersectRbac(options)
	return rbac.bindSqlite(dbPathOrHandle, namespace)
}
