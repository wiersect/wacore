import P from 'pino'
import type { ILogger } from '../Utils/logger'

export const WIERSECT_NAME = '@wiersect/wacore'
export const WIERSECT_VERSION = '4.2.1'

export type WiersectBannerOptions = {
	title?: string
	subtitle?: string
	features?: string[]
	useColor?: boolean
}

const DEFAULT_FEATURES = [
	'Domain Coordinators, WhatsApp Flows, Sticker EXIF, Pure-JS Waveform & vCard 3.0',
	'9 Session Backends (Vault, Redis, Postgres, MySQL, Mongo, HTTP KV, SQLite)',
	'Durable Crash-Safe Outbox, Circuit Breaker, Flight Recorder & Embedded MCP Server',
	'Priority Anti-Spam Send Queue, Sticky/Weighted Fleet, Scenes & Chaos Test Harness'
]

const padRight = (text: string, width: number) =>
	text.length >= width ? text.slice(0, width) : text + ' '.repeat(width - text.length)

/**
 * Renders an ASCII/ANSI startup banner for `@wiersect/wacore`.
 */
export const renderWiersectBanner = (opts: WiersectBannerOptions = {}): string => {
	const title = opts.title ?? `${WIERSECT_NAME} v${WIERSECT_VERSION}`
	const subtitle = opts.subtitle ?? 'Modular WhatsApp Multi-Device Engine'
	const features = opts.features ?? DEFAULT_FEATURES
	const useColor = opts.useColor ?? Boolean(process.stdout?.isTTY)

	const lines = [title, subtitle, '', ...features.map(f => `* ${f}`)]
	const innerWidth = Math.max(54, ...lines.map(l => l.length)) + 2
	const top = `+${'-'.repeat(innerWidth)}+`
	const bottom = top

	const cyan = useColor ? '\x1b[36m' : ''
	const bold = useColor ? '\x1b[1m' : ''
	const dim = useColor ? '\x1b[2m' : ''
	const reset = useColor ? '\x1b[0m' : ''

	const body = lines.map((line, index) => {
		const padded = padRight(line, innerWidth - 2)
		if (index === 0) {
			return `${cyan}|${reset} ${bold}${cyan}${padded}${reset} ${cyan}|${reset}`
		}

		if (index === 1) {
			return `${cyan}|${reset} ${dim}${padded}${reset} ${cyan}|${reset}`
		}

		return `${cyan}|${reset} ${padded} ${cyan}|${reset}`
	})

	return [`${cyan}${top}${reset}`, ...body, `${cyan}${bottom}${reset}`].join('\n')
}

/**
 * Prints the `@wiersect/wacore` startup banner to stdout.
 */
export const printWiersectBanner = (opts?: WiersectBannerOptions): string => {
	const rendered = renderWiersectBanner(opts)
	process.stdout.write(`${rendered}\n`)
	return rendered
}

/**
 * Formats an 8-character pairing code (e.g. `WIER-SECT`) inside a terminal box.
 */
export const formatPairingBanner = (formattedCode: string, phoneNumber: string, useColor = false): string => {
	const header = `${WIERSECT_NAME} :: PAIRING CODE`
	const phoneLine = `Number : +${phoneNumber}`
	const codeLine = `Code   : ${formattedCode}`
	const lines = [header, phoneLine, codeLine]
	const innerWidth = Math.max(38, ...lines.map(l => l.length)) + 2
	const border = `+${'-'.repeat(innerWidth)}+`
	const green = useColor ? '\x1b[32m' : ''
	const bold = useColor ? '\x1b[1m' : ''
	const reset = useColor ? '\x1b[0m' : ''

	return [
		`${green}${border}${reset}`,
		`${green}|${reset} ${bold}${padRight(header, innerWidth - 2)}${reset} ${green}|${reset}`,
		`${green}|${reset} ${padRight(phoneLine, innerWidth - 2)} ${green}|${reset}`,
		`${green}|${reset} ${bold}${green}${padRight(codeLine, innerWidth - 2)}${reset} ${green}|${reset}`,
		`${green}${border}${reset}`
	].join('\n')
}

/**
 * Creates a Pino logger tagged with the `@wiersect/wacore` engine identity.
 */
export const createWiersectLogger = (options: P.LoggerOptions = {}): ILogger => {
	return P({
		...options,
		level: options.level ?? 'info',
		base:
			options.base === null
				? null
				: {
						engine: WIERSECT_NAME,
						version: WIERSECT_VERSION,
						...(options.base ?? {})
					},
		timestamp: options.timestamp ?? (() => `,"time":"${new Date().toJSON()}"`)
	})
}
