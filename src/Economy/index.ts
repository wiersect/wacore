import { Boom } from '@hapi/boom'
import { openSqliteSnapshotTable, type SqliteDatabaseTarget, type SqliteSnapshotHandle } from '../Store/sqlite-kv'
import { jidNormalizedUser } from '../WABinary'

export type EconomyProfile = {
	jid: string
	coins: number
	bank: number
	xp: number
	level: number
	streak: number
	lastDailyAt: number
}

export type TriviaQuestion = {
	question: string
	answers: string[]
	rewardCoins?: number
	rewardXp?: number
	expiresAt?: number
}

export type EconomyOptions = {
	startingCoins?: number
	dailyBaseReward?: number
	dailyStreakBonus?: number
	/** Cooldown between daily claims in ms (default: 24h) */
	dailyCooldownMs?: number
	/** XP required multiplier: `level = floor(sqrt(xp / xpScale)) + 1` (default: `100`) */
	xpScale?: number
}

const norm = (jid: string): string => jidNormalizedUser(jid) || jid

const assertFiniteNumber = (value: number, label: string): void => {
	if (!Number.isFinite(value)) {
		throw new Boom(`Invalid ${label}: must be a finite number`, { statusCode: 400 })
	}
}

/**
 * Community bot gamification engine: virtual wallet & bank transfers, quadratic XP/leveling,
 * daily streak check-ins, ranked leaderboards, and interactive trivia rounds.
 */
export class WiersectEconomyEngine {
	private readonly profiles = new Map<string, EconomyProfile>()
	private readonly activeTrivia = new Map<string, TriviaQuestion>()
	private readonly startingCoins: number
	private readonly dailyBaseReward: number
	private readonly dailyStreakBonus: number
	private readonly dailyCooldownMs: number
	private readonly xpScale: number
	private sqliteHandle?: SqliteSnapshotHandle

	constructor(options: EconomyOptions = {}) {
		this.startingCoins = Math.max(0, options.startingCoins ?? 100)
		this.dailyBaseReward = Math.max(1, options.dailyBaseReward ?? 250)
		this.dailyStreakBonus = Math.max(0, options.dailyStreakBonus ?? 50)
		this.dailyCooldownMs = Math.max(1_000, options.dailyCooldownMs ?? 24 * 60 * 60 * 1_000)
		this.xpScale = Math.max(10, options.xpScale ?? 100)
	}

	private persistState(): void {
		this.sqliteHandle?.save(this.exportSnapshot())
	}

	async bindSqlite(dbPathOrHandle: SqliteDatabaseTarget, namespace = 'economy'): Promise<this> {
		this.close()
		this.sqliteHandle = await openSqliteSnapshotTable(dbPathOrHandle, namespace)
		const saved = this.sqliteHandle.load<EconomyProfile[]>()
		if (Array.isArray(saved) && saved.length > 0) {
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

	exportSnapshot(): EconomyProfile[] {
		return Array.from(this.profiles.values()).map(profile => ({ ...profile }))
	}

	importSnapshot(profiles: EconomyProfile[]): void {
		this.profiles.clear()
		for (const profile of profiles) {
			const key = norm(profile.jid)
			this.profiles.set(key, { ...profile, jid: key })
		}

		this.persistState()
	}

	private computeLevel(xp: number): number {
		return Math.floor(Math.sqrt(Math.max(0, xp) / this.xpScale)) + 1
	}

	getProfile(jid: string): EconomyProfile {
		const key = norm(jid)
		let profile = this.profiles.get(key)
		if (!profile) {
			profile = { jid: key, coins: this.startingCoins, bank: 0, xp: 0, level: 1, streak: 0, lastDailyAt: 0 }
			this.profiles.set(key, profile)
		}

		return profile
	}

	addCoins(jid: string, delta: number): EconomyProfile {
		assertFiniteNumber(delta, 'delta')
		const profile = this.getProfile(jid)
		profile.coins = Math.max(0, profile.coins + Math.round(delta))
		this.persistState()
		return profile
	}

	deposit(jid: string, amount: number): EconomyProfile {
		assertFiniteNumber(amount, 'amount')
		const amt = Math.floor(amount)
		const profile = this.getProfile(jid)
		if (amt <= 0 || profile.coins < amt) {
			throw new Boom('Insufficient wallet balance for deposit', { statusCode: 400 })
		}

		profile.coins -= amt
		profile.bank += amt
		this.persistState()
		return profile
	}

	withdraw(jid: string, amount: number): EconomyProfile {
		assertFiniteNumber(amount, 'amount')
		const amt = Math.floor(amount)
		const profile = this.getProfile(jid)
		if (amt <= 0 || profile.bank < amt) {
			throw new Boom('Insufficient bank balance for withdrawal', { statusCode: 400 })
		}

		profile.bank -= amt
		profile.coins += amt
		this.persistState()
		return profile
	}

	transferCoins(
		fromJid: string,
		toJid: string,
		amount: number,
		taxRate = 0
	): { sent: number; tax: number; sender: EconomyProfile; receiver: EconomyProfile } {
		assertFiniteNumber(amount, 'amount')
		assertFiniteNumber(taxRate, 'taxRate')
		const amt = Math.floor(amount)
		const sender = this.getProfile(fromJid)
		const receiver = this.getProfile(toJid)
		if (sender.jid === receiver.jid) {
			throw new Boom('Cannot transfer coins to yourself', { statusCode: 400 })
		}

		if (amt <= 0 || sender.coins < amt) {
			throw new Boom('Insufficient coins for transfer', { statusCode: 400 })
		}

		const tax = Math.floor(amt * Math.max(0, Math.min(0.5, taxRate)))
		const net = amt - tax
		sender.coins -= amt
		receiver.coins += net
		this.persistState()
		return { sent: net, tax, sender, receiver }
	}

	awardXp(
		jid: string,
		amount: number
	): { profile: EconomyProfile; leveledUp: boolean; previousLevel: number; newLevel: number } {
		assertFiniteNumber(amount, 'amount')
		const profile = this.getProfile(jid)
		const previousLevel = profile.level
		profile.xp = Math.max(0, profile.xp + Math.max(0, Math.round(amount)))
		profile.level = this.computeLevel(profile.xp)
		this.persistState()
		return {
			profile,
			leveledUp: profile.level > previousLevel,
			previousLevel,
			newLevel: profile.level
		}
	}

	claimDaily(jid: string, now = Date.now()): { ok: boolean; reward: number; streak: number; nextClaimInMs: number } {
		assertFiniteNumber(now, 'now')
		const profile = this.getProfile(jid)
		const elapsed = now - profile.lastDailyAt
		if (profile.lastDailyAt > 0 && elapsed < this.dailyCooldownMs) {
			return { ok: false, reward: 0, streak: profile.streak, nextClaimInMs: this.dailyCooldownMs - elapsed }
		}

		const keptStreak = profile.lastDailyAt > 0 && elapsed <= this.dailyCooldownMs * 2
		profile.streak = keptStreak ? profile.streak + 1 : 1
		const reward = this.dailyBaseReward + (profile.streak - 1) * this.dailyStreakBonus
		profile.coins += reward
		profile.lastDailyAt = now
		this.persistState()
		return { ok: true, reward, streak: profile.streak, nextClaimInMs: this.dailyCooldownMs }
	}

	getLeaderboard(metric: 'wealth' | 'xp' | 'streak' = 'wealth', limit = 10): EconomyProfile[] {
		const list = Array.from(this.profiles.values())
		list.sort((a, b) => {
			if (metric === 'xp') {
				return b.xp - a.xp
			}

			if (metric === 'streak') {
				return b.streak - a.streak
			}

			return b.coins + b.bank - (a.coins + a.bank)
		})
		return list.slice(0, Math.max(1, limit))
	}

	formatLeaderboardText(metric: 'wealth' | 'xp' | 'streak' = 'wealth', limit = 10): string {
		const top = this.getLeaderboard(metric, limit)
		const title = metric === 'xp' ? 'Top XP' : metric === 'streak' ? 'Top Daily Streak' : 'Top Wealth'
		const lines = [`*Leaderboard — ${title}*`]
		top.forEach((p, idx) => {
			const label = p.jid.split('@')[0] ?? p.jid
			const val =
				metric === 'xp'
					? `Lv.${p.level} (${p.xp} XP)`
					: metric === 'streak'
						? `${p.streak}d`
						: `${p.coins + p.bank} coins`
			lines.push(`${idx + 1}. @${label} — ${val}`)
		})
		return lines.join('\n')
	}

	startTrivia(chatJid: string, q: TriviaQuestion, timeoutMs = 60_000): TriviaQuestion {
		const answers = q.answers.map(ans => ans.trim()).filter(Boolean)
		const rawCoins = q.rewardCoins ?? 150
		const rawXp = q.rewardXp ?? 50
		const rewardCoins = Number.isFinite(rawCoins) ? Math.max(0, rawCoins) : 0
		const rewardXp = Number.isFinite(rawXp) ? Math.max(0, rawXp) : 0
		const entry: TriviaQuestion = {
			...q,
			answers,
			rewardCoins,
			rewardXp,
			expiresAt: q.expiresAt ?? Date.now() + timeoutMs
		}
		this.activeTrivia.set(norm(chatJid), entry)
		return entry
	}

	submitTriviaAnswer(
		chatJid: string,
		senderJid: string,
		guess: string,
		now = Date.now()
	): { won: boolean; rewardCoins: number; rewardXp: number } {
		const chatKey = norm(chatJid)
		const active = this.activeTrivia.get(chatKey)
		if (!active) {
			return { won: false, rewardCoins: 0, rewardXp: 0 }
		}

		if (active.expiresAt !== undefined && active.expiresAt <= now) {
			this.activeTrivia.delete(chatKey)
			return { won: false, rewardCoins: 0, rewardXp: 0 }
		}

		const normalizedGuess = guess.trim().toLowerCase()
		if (!normalizedGuess) {
			return { won: false, rewardCoins: 0, rewardXp: 0 }
		}

		const matched = active.answers.some(ans => ans.trim().toLowerCase() === normalizedGuess)
		if (!matched) {
			return { won: false, rewardCoins: 0, rewardXp: 0 }
		}

		this.activeTrivia.delete(chatKey)
		const rewardCoins = Math.max(0, active.rewardCoins ?? 150)
		const rewardXp = Math.max(0, active.rewardXp ?? 50)
		this.addCoins(senderJid, rewardCoins)
		this.awardXp(senderJid, rewardXp)
		return { won: true, rewardCoins, rewardXp }
	}
}

export const createEconomyEngine = (options?: EconomyOptions): WiersectEconomyEngine =>
	new WiersectEconomyEngine(options)

export const createSqliteEconomyEngine = async (
	dbPathOrHandle: SqliteDatabaseTarget,
	options?: EconomyOptions,
	namespace = 'economy'
): Promise<WiersectEconomyEngine> => {
	const engine = new WiersectEconomyEngine(options)
	return engine.bindSqlite(dbPathOrHandle, namespace)
}
