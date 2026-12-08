import { Boom } from '@hapi/boom'
import { randomBytes } from 'crypto'
import { formatPairingBanner } from '../Branding'
import { bytesToCrockford } from '../Utils/generics'

const CROCKFORD_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTVWXYZ'

export type CustomPairingCodeOptions = {
	/** Pad codes shorter than 8 characters with random Crockford characters (default: false) */
	padRandom?: boolean
	/** Print a formatted `@wiersect/wacore` pairing banner to stdout (default: false) */
	printBanner?: boolean
	/** Enable ANSI colors in the formatted banner */
	useColor?: boolean
}

export type CustomPairingResult = {
	/** Raw 8-character uppercase pairing code sent to WhatsApp (e.g. `WIERSECT`) */
	code: string
	/** Hyphenated display format (e.g. `WIER-SECT`) */
	formatted: string
	/** Normalized E.164 digits-only phone number */
	phoneNumber: string
	/** Pre-rendered terminal banner string */
	banner: string
}

/**
 * Strips non-digit characters (such as `+`, spaces, dashes) and validates phone length.
 */
export const normalizePhoneNumber = (phoneNumber: string): string => {
	const cleaned = phoneNumber.replace(/\D/g, '')
	if (!/^[1-9]\d{6,14}$/.test(cleaned)) {
		throw new Boom(
			`Invalid phone number "${phoneNumber}": expected 7-15 E.164 digits without leading zero after normalization`,
			{
				statusCode: 400
			}
		)
	}

	return cleaned
}

const randomCrockfordChars = (length: number): string => {
	const bytes = randomBytes(length)
	let out = ''
	for (let i = 0; i < length; i++) {
		out += CROCKFORD_ALPHABET[bytes[i]! % CROCKFORD_ALPHABET.length]!
	}

	return out
}

/**
 * Normalizes and validates an 8-character WhatsApp pairing code.
 * Accepts hyphenated or lowercase inputs (e.g. `wier-sect` -> `WIERSECT` / `WIER-SECT`),
 * or generates a random 8-character Crockford code when omitted.
 */
export const normalizeCustomPairingCode = (
	customCode?: string,
	opts: Pick<CustomPairingCodeOptions, 'padRandom'> = {}
): { code: string; formatted: string } => {
	let code: string
	if (!customCode) {
		code = bytesToCrockford(randomBytes(5)).slice(0, 8)
	} else {
		const cleaned = customCode.replace(/[\s-]+/g, '').toUpperCase()
		if (cleaned.length === 0 && opts.padRandom) {
			code = randomCrockfordChars(8)
		} else if (/[0IOU]/.test(cleaned)) {
			throw new Boom(
				'Custom pairing code cannot contain 0, I, O, or U (WhatsApp Crockford Base32 alphabet only allows 1-9 and A-Z excluding I, O, U)',
				{ statusCode: 400 }
			)
		} else if (!/^[1-9A-HJ-NP-TV-Z]+$/.test(cleaned)) {
			throw new Boom(
				'Custom pairing code must contain only WhatsApp Crockford Base32 characters (1-9 and A-Z excluding I, O, U)',
				{ statusCode: 400 }
			)
		} else if (cleaned.length < 8 && opts.padRandom) {
			code = cleaned + randomCrockfordChars(8 - cleaned.length)
		} else if (cleaned.length !== 8) {
			throw new Boom(
				`Custom pairing code must be exactly 8 Crockford Base32 characters (got ${cleaned.length}; pass padRandom: true to auto-pad)`,
				{ statusCode: 400 }
			)
		} else {
			code = cleaned
		}
	}

	const formatted = `${code.slice(0, 4)}-${code.slice(4)}`
	return { code, formatted }
}

export type PairingCapableSocket = {
	requestPairingCode: (phoneNumber: string, customPairingCode?: string) => Promise<string>
}

/**
 * High-level `@wiersect/wacore` custom pairing helper: normalizes phone number & 8-char code,
 * requests the pairing code from WhatsApp, and returns both raw and formatted representations.
 */
export const requestCustomPairingCode = async (
	sock: PairingCapableSocket,
	phoneNumber: string,
	customCode?: string,
	opts: CustomPairingCodeOptions = {}
): Promise<CustomPairingResult> => {
	const normalizedPhone = normalizePhoneNumber(phoneNumber)
	const { code, formatted } = normalizeCustomPairingCode(customCode, { padRandom: opts.padRandom })
	const returnedCode = await sock.requestPairingCode(normalizedPhone, code)
	const finalCode = returnedCode || code
	const finalFormatted = finalCode.length === 8 ? `${finalCode.slice(0, 4)}-${finalCode.slice(4)}` : formatted
	const banner = formatPairingBanner(finalFormatted, normalizedPhone, opts.useColor)

	if (opts.printBanner) {
		process.stdout.write(`${banner}\n`)
	}

	return {
		code: finalCode,
		formatted: finalFormatted,
		phoneNumber: normalizedPhone,
		banner
	}
}
