import type { RouterMiddleware } from '../Router'
import { jidDecode, jidNormalizedUser } from '../WABinary'

export type PluralForms = {
	zero?: string
	one: string
	other: string
}

export type TranslationValue = string | PluralForms | { [key: string]: TranslationValue }
export type TranslationDictionary = Record<string, TranslationValue>

export type I18nOptions = {
	defaultLocale?: string
	locales: Record<string, TranslationDictionary>
}

const CALLING_PREFIX_LOCALES: Array<[string, string]> = [
	['971', 'ar'],
	['966', 'ar'],
	['62', 'id'],
	['60', 'ms'],
	['65', 'en'],
	['55', 'pt'],
	['54', 'es'],
	['52', 'es'],
	['34', 'es'],
	['81', 'ja'],
	['82', 'ko'],
	['86', 'zh'],
	['91', 'hi'],
	['49', 'de'],
	['33', 'fr'],
	['44', 'en'],
	['20', 'ar'],
	['1', 'en'],
	['7', 'ru']
]

/**
 * Infers an ISO 639-1 language code from a WhatsApp JID's ITU country dialing prefix.
 */
export const detectLocaleFromJid = (jid: string, fallback = 'en'): string => {
	const user = (jidDecode(jid)?.user ?? jid.split('@')[0] ?? '').replace(/[^\d]/g, '')
	if (!user) {
		return fallback
	}

	for (const [prefix, locale] of CALLING_PREFIX_LOCALES) {
		if (user.startsWith(prefix)) {
			return locale
		}
	}

	return fallback
}

const lookupKey = (dict: TranslationDictionary | undefined, key: string): TranslationValue | undefined => {
	if (!dict) {
		return undefined
	}

	let cur: TranslationValue | undefined = dict
	for (const seg of key.split('.')) {
		if (cur && typeof cur === 'object' && seg in cur) {
			cur = (cur as Record<string, TranslationValue>)[seg]
		} else {
			return undefined
		}
	}

	return cur
}

const isPluralForms = (val: TranslationValue | undefined): val is PluralForms => {
	return Boolean(val && typeof val === 'object' && 'one' in val && 'other' in val)
}

const interpolate = (template: string, params: Record<string, string | number>): string => {
	return template.replace(/\{(\w+)\}/g, (_m, k: string) => (k in params ? String(params[k]) : `{${k}}`))
}

/**
 * Multi-language i18n engine for `@wiersect/wacore` featuring automatic WhatsApp dialing-code
 * locale detection, nested keys, pluralization (`zero | one | other`), and router middleware.
 */
export class WiersectI18n {
	private readonly defaultLocale: string
	private readonly locales = new Map<string, TranslationDictionary>()
	private readonly userLocales = new Map<string, string>()

	constructor(options: I18nOptions) {
		this.defaultLocale = options.defaultLocale ?? 'en'
		for (const [code, dict] of Object.entries(options.locales)) {
			this.locales.set(code.toLowerCase(), dict)
		}
	}

	addLocale(code: string, dict: TranslationDictionary): this {
		this.locales.set(code.toLowerCase(), dict)
		return this
	}

	setUserLocale(jid: string, locale: string): void {
		this.userLocales.set(jidNormalizedUser(jid) || jid, locale.toLowerCase())
	}

	resolveLocale(jid: string): string {
		const norm = jidNormalizedUser(jid) || jid
		const explicit = this.userLocales.get(norm)
		if (explicit && this.locales.has(explicit)) {
			return explicit
		}

		const detected = detectLocaleFromJid(norm, this.defaultLocale)
		return this.locales.has(detected) ? detected : this.defaultLocale
	}

	t(key: string, params: Record<string, string | number> = {}, locale = this.defaultLocale): string {
		const target = locale.toLowerCase()
		const entry = lookupKey(this.locales.get(target), key) ?? lookupKey(this.locales.get(this.defaultLocale), key)
		if (!entry) {
			return key
		}

		if (typeof entry === 'string') {
			return interpolate(entry, params)
		}

		if (isPluralForms(entry)) {
			const count = Number(params.count ?? 0)
			const form = count === 0 && entry.zero !== undefined ? entry.zero : count === 1 ? entry.one : entry.other
			return interpolate(form, params)
		}

		return key
	}

	forUser(jid: string): (key: string, params?: Record<string, string | number>) => string {
		const locale = this.resolveLocale(jid)
		return (key, params = {}) => this.t(key, params, locale)
	}

	middleware(): RouterMiddleware {
		return async (ctx, next) => {
			const locale = this.resolveLocale(ctx.sender)
			ctx.state.locale = locale
			ctx.state.t = (key: string, params?: Record<string, string | number>) => this.t(key, params, locale)
			await next()
		}
	}
}

export const createI18n = (options: I18nOptions): WiersectI18n => new WiersectI18n(options)
