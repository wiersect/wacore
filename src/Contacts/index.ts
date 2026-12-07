import type { proto } from 'protococktail'

export type VCardPhoneType = 'CELL' | 'WORK' | 'HOME'

export type VCardPhone = {
	number: string
	type?: VCardPhoneType
	/** Explicit WhatsApp numeric ID (defaults to stripped digits of `number`) */
	waid?: string
}

export type VCardInput = {
	fullName: string
	organization?: string
	title?: string
	phones?: (string | VCardPhone)[]
	emails?: string[]
	urls?: string[]
	note?: string
	birthday?: string
}

export type ParsedVCardPhone = {
	number: string
	waid?: string
	jid?: string
	types: string[]
}

export type ParsedVCard = {
	fullName?: string
	organization?: string
	title?: string
	note?: string
	birthday?: string
	phones: ParsedVCardPhone[]
	emails: string[]
	urls: string[]
}

const escapeVCardText = (value: string): string =>
	value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,')

const unescapeVCardText = (value: string): string =>
	value.replace(/\\([\\nN,;])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch))

const stripLineBreaks = (value: string): string => value.replace(/[\r\n]+/g, '')

const digitsOnly = (value: string): string => value.replace(/[^\d]/g, '')

/**
 * Builds an RFC 2426 vCard 3.0 payload with WhatsApp `waid` parameters so contact cards
 * render the native WhatsApp "Message" button automatically.
 */
export const buildVCard = (input: VCardInput): string => {
	const fn = input.fullName.trim()
	const nameParts = fn.split(/\s+/)
	const firstName = nameParts[0] ?? fn
	const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : ''

	const lines: string[] = [
		'BEGIN:VCARD',
		'VERSION:3.0',
		`N:${escapeVCardText(lastName)};${escapeVCardText(firstName)};;;`,
		`FN:${escapeVCardText(fn)}`
	]

	if (input.organization) {
		lines.push(`ORG:${escapeVCardText(input.organization)};`)
	}

	if (input.title) {
		lines.push(`TITLE:${escapeVCardText(input.title)}`)
	}

	for (const entry of input.phones ?? []) {
		const phoneObj: VCardPhone = typeof entry === 'string' ? { number: entry } : entry
		const cleanNumber = stripLineBreaks(phoneObj.number.trim())
		const digits = digitsOnly(phoneObj.waid ?? cleanNumber)
		const type = phoneObj.type ?? 'CELL'
		const waidPart = digits ? `;waid=${digits}` : ''
		lines.push(`TEL;type=${type};type=VOICE${waidPart}:${cleanNumber}`)
	}

	for (const email of input.emails ?? []) {
		lines.push(`EMAIL;type=INTERNET:${escapeVCardText(email.trim())}`)
	}

	for (const url of input.urls ?? []) {
		lines.push(`URL:${stripLineBreaks(url.trim())}`)
	}

	if (input.birthday) {
		lines.push(`BDAY:${stripLineBreaks(input.birthday.trim())}`)
	}

	if (input.note) {
		lines.push(`NOTE:${escapeVCardText(input.note)}`)
	}

	lines.push('END:VCARD')
	return lines.join('\n')
}

/**
 * Parses a vCard 3.0 string (e.g. from incoming `contactMessage.vcard`) into structured fields
 * including normalized WhatsApp `waid` JIDs.
 */
export const parseVCard = (vcard: string): ParsedVCard => {
	const parsed: ParsedVCard = {
		phones: [],
		emails: [],
		urls: []
	}

	const rawLines = vcard.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
	for (const line of rawLines) {
		const colonIdx = line.indexOf(':')
		if (colonIdx <= 0) {
			continue
		}

		const left = line.slice(0, colonIdx)
		const value = line.slice(colonIdx + 1).trim()
		const [rawKey, ...params] = left.split(';')
		const key = (rawKey ?? '').toUpperCase().replace(/^ITEM\d+\./, '')

		if (key === 'FN') {
			parsed.fullName = unescapeVCardText(value)
		} else if (key === 'ORG') {
			parsed.organization = unescapeVCardText(value.replace(/;+$/, ''))
		} else if (key === 'TITLE') {
			parsed.title = unescapeVCardText(value)
		} else if (key === 'NOTE') {
			parsed.note = unescapeVCardText(value)
		} else if (key === 'BDAY') {
			parsed.birthday = value
		} else if (key === 'EMAIL') {
			parsed.emails.push(unescapeVCardText(value))
		} else if (key === 'URL') {
			parsed.urls.push(unescapeVCardText(value))
		} else if (key === 'TEL') {
			const types: string[] = []
			let waid: string | undefined
			for (const param of params) {
				const [pKey, pVal] = param.split('=')
				const lowerKey = (pKey ?? '').toLowerCase()
				if (lowerKey === 'waid' && pVal) {
					waid = digitsOnly(pVal)
				} else if (lowerKey === 'type' && pVal) {
					types.push(
						...pVal
							.split(',')
							.map(token => token.trim().toUpperCase())
							.filter(Boolean)
					)
				}
			}

			const resolvedWaid = waid || digitsOnly(value) || undefined
			parsed.phones.push({
				number: value,
				waid: resolvedWaid,
				jid: resolvedWaid ? `${resolvedWaid}@s.whatsapp.net` : undefined,
				types
			})
		}
	}

	return parsed
}

/**
 * Fluent builder for WhatsApp vCard 3.0 contact cards.
 */
export class VCardBuilder {
	private readonly data: VCardInput = {
		fullName: '',
		phones: [],
		emails: [],
		urls: []
	}

	fullName(name: string): this {
		this.data.fullName = name
		return this
	}

	organization(org: string): this {
		this.data.organization = org
		return this
	}

	title(role: string): this {
		this.data.title = role
		return this
	}

	phone(number: string, type: VCardPhoneType = 'CELL', waid?: string): this {
		this.data.phones!.push({ number, type, waid })
		return this
	}

	email(email: string): this {
		this.data.emails!.push(email)
		return this
	}

	url(url: string): this {
		this.data.urls!.push(url)
		return this
	}

	birthday(date: string): this {
		this.data.birthday = date
		return this
	}

	note(note: string): this {
		this.data.note = note
		return this
	}

	build(): string {
		return buildVCard(this.data)
	}

	toContactMessage(): proto.Message.IContactMessage {
		return {
			displayName: this.data.fullName,
			vcard: this.build()
		}
	}
}

export const createVCard = (fullName?: string): VCardBuilder => {
	const builder = new VCardBuilder()
	if (fullName) {
		builder.fullName(fullName)
	}

	return builder
}

export const toContactMessagePayload = (
	contacts: (VCardInput | VCardBuilder)[],
	displayName?: string
): { displayName: string; contacts: proto.Message.IContactMessage[] } => {
	const built: proto.Message.IContactMessage[] = contacts.map(item =>
		item instanceof VCardBuilder
			? item.toContactMessage()
			: {
					displayName: item.fullName,
					vcard: buildVCard(item)
				}
	)
	const resolvedDisplay =
		displayName ?? (built.length === 1 ? (built[0]?.displayName ?? 'Contact') : `${built.length} contacts`)
	return {
		displayName: resolvedDisplay,
		contacts: built
	}
}
