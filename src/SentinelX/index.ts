import type { AiCompletionProvider, AiMessage } from '../Ai'
import { WIERSECT_VERSION } from '../Branding'
import type { WiersectMcpServer } from '../Mcp'
import type { PluginHostClient, WiersectPlugin } from '../Plugins'
import type { RouterContext } from '../Router'
import { inspectMediaBuffer } from '../Transcode'
import type { AnyMessageContent, MiscMessageGenerationOptions, WAMessage } from '../Types'

export const DEFAULT_SENTINELX_ORIGIN = 'https://tools.sentinelx.me'

export type SentinelXTier = 'developer' | 'free'
export type SentinelXAuthMode = 'header' | 'query'
export type SentinelXMediaInput = string | URL | Buffer | Uint8Array | Blob

export type SentinelXJobProgress = {
	jobId: string
	endpoint: string
	attempt: number
}

export type SentinelXClientOptions = {
	/** SentinelX Tools API key (`X-API-Key` header or `?apikey=` query param) */
	apiKey?: string
	/** Scoped Account API token (`sxa_...`) sent via `X-Account-Key` header to `/api/account/v1` */
	accountKey?: string
	/** Optional browser session cookie for `/api/v1/free` */
	cookie?: string
	/** Tool API tier: `'developer'` (`/api/v1`, default) or `'free'` (`/api/v1/free`) */
	tier?: SentinelXTier
	/** How `apiKey` is transmitted: `'header'` (`X-API-Key`, default) or `'query'` (`?apikey=`) */
	authMode?: SentinelXAuthMode
	/** Override base origin URL (default: `https://tools.sentinelx.me`) */
	baseUrl?: string
	/** Per-request HTTP timeout in milliseconds (default: `30_000`) */
	timeoutMs?: number
	/** Automatically poll `202` async jobs on `/job-status` until complete (default: `true`) */
	autoPollAsync?: boolean
	/** Interval between `/job-status` polls in milliseconds (default: `2_500`) */
	pollIntervalMs?: number
	/** Maximum total duration spent polling an async job in milliseconds (default: `90_000`) */
	maxPollDurationMs?: number
	/** Maximum allowed response payload bytes for `downloadResult` (default: 100 MiB) */
	maxResponseBytes?: number
	/** Auto-register SentinelX MCP tools when attached to a `WiersectClient` with `mcp` enabled (default: `true`) */
	exposeMcpTools?: boolean
	/** Custom `fetch` implementation for testing or proxying */
	fetchImpl?: typeof fetch
	/** Optional progress callback invoked on every `202` async job poll iteration */
	onJobProgress?: (info: SentinelXJobProgress) => void
}

export type SentinelXInvokeOptions = {
	autoPoll?: boolean
	signal?: AbortSignal
	timeoutMs?: number
}

export type SentinelXDirectUploadOptions = SentinelXInvokeOptions & {
	/**
	 * When `true` and media input is binary (`Buffer`, `Uint8Array`, or `Blob`), upload directly to the endpoint
	 * in a single `multipart/form-data` `POST` request (`-F file=@...`) instead of calling `POST /upload` first.
	 */
	directUpload?: boolean
	/** Custom filename when uploading binary directly via `multipart/form-data` */
	filename?: string
	/** Custom MIME type override when uploading binary directly via `multipart/form-data` */
	mimeType?: string
}

export type SentinelXMultipartInvokeOptions = SentinelXInvokeOptions & {
	/** Multipart form field name for the uploaded file (default: `'file'`) */
	fieldName?: string
	/** Custom filename for the uploaded file */
	filename?: string
	/** Custom MIME type override for the uploaded file */
	mimeType?: string
}

export type SentinelXReminiFaceOptions = SentinelXDirectUploadOptions & {
	/** CodeFormer face restoration fidelity (`0.0` = max enhancement, `1.0` = max identity preservation; server default: `0.65`) */
	fidelity?: number
}

export type SentinelXUploadOptions = {
	filename?: string
	mimeType?: string
	fieldName?: string
	signal?: AbortSignal
}

export type SentinelXUploadResult = {
	url: string
	fileId?: string
	raw: Record<string, unknown>
}

export type SentinelXResponse<T = unknown> = {
	status: boolean
	data: T
	url?: string
	mime?: string
	jobId?: string
	cost?: number
	quotaLeft?: number
	raw: Record<string, unknown>
}

export type SentinelXDownloadResult = {
	buffer: Buffer
	mimeType: string
	url: string
}

export type SentinelXReminiResult = {
	url?: string
	mime?: string
	mode?: string
	model?: string
	faces_restored?: number
	[key: string]: unknown
}

export type SentinelXAiImageEditResult = {
	url?: string
	mime?: string
	summary?: string
	ringkasan?: string
	edits?: string[]
	[key: string]: unknown
}

export type SentinelXWhatsAppBusinessInfo = {
	number?: string
	e164?: string
	country?: string
	operator?: string
	account_type?: string
	is_business?: boolean
	is_official?: boolean
	nama_bisnis?: string | null
	foto_profil?: string | null
	[key: string]: unknown
}

export type SentinelXDownloaderMediaItem = {
	url: string
	mime?: string
	type?: string
	ext?: string
	quality?: string
	size?: string
	thumbnail?: string
}

export type SentinelXDownloaderMetadata = {
	title?: string
	author?: string | null
	username?: string | null
	upload_date?: string | null
	duration?: string | null
	views?: number | null
	likes?: number | null
	comments?: number | null
	shares?: number | null
	description?: string | null
	thumbnail?: string
	url?: string
	mime?: string
	ext?: string
	size?: string
	result?: SentinelXDownloaderMediaItem[]
}

export type SentinelXGameQuestion = {
	index?: number
	soal?: string
	jawaban?: string | string[]
	deskripsi?: string
	name?: string
	judul?: string
	artist?: string
	artis?: string
	img?: string
	gambar?: string
	audio?: string
	link_song?: string
	mediaUrl?: string
}

export type SentinelXGameName =
	| 'bendera'
	| 'caklontong'
	| 'family100'
	| 'hewan'
	| 'kodam'
	| 'pemain-bola'
	| 'tebakbendera'
	| 'tebakgambar'
	| 'tebakgame'
	| 'tebakkabupaten'
	| 'tebakkalimat'
	| 'tebakkata'
	| 'tebaklagu'
	| 'tebaklirik'

export type SentinelXNewsPortal =
	| 'antara'
	| 'cnn'
	| 'cnbc'
	| 'jpnn'
	| 'kumparan'
	| 'merdeka'
	| 'okezone'
	| 'republika'
	| 'sindonews'
	| 'suara'
	| 'tempo'
	| 'tribun'

export type SentinelXRandomMediaCategory =
	| 'aesthetic'
	| 'anime'
	| 'cecan'
	| 'china'
	| 'cogan'
	| 'cosplay'
	| 'darkjoke'
	| 'hacker'
	| 'kucing'
	| 'memeindo'
	| 'memeworld'
	| 'motivasi'
	| 'profil'
	| 'pubg'
	| 'thailand'
	| 'vietnam'
	| 'walhp'

export type SentinelXRandomQuoteCategory =
	| 'animequotes'
	| 'bucinquote'
	| 'dilanquote'
	| 'faktaunik'
	| 'jawaquote'
	| 'jokes'
	| 'katasenja'
	| 'meme'
	| 'pantun'
	| 'randomquote'

export type SentinelXSoundVoice = 'en-US' | 'es-ES' | 'fr-FR' | 'id-ID' | 'ja-JP' | 'textanime' | 'tr-TR' | 'vi-VN'

export type SentinelXTextManipOp =
	'base64dec' | 'base64enc' | 'decbinary' | 'dechex' | 'decmorse' | 'encbinary' | 'enchex' | 'encmorse' | 'hash'

export type SentinelXTextProSingleEffect =
	| '3dbox'
	| 'blackpink'
	| 'boom'
	| 'gaming'
	| 'magma'
	| 'matrix'
	| 'metal'
	| 'neon'
	| 'shadow'
	| 'signature'
	| 'sliced'
	| 'snow'
	| 'winter'
	| 'wolf'

export type SentinelXAiModel = 'ai' | 'claude-sonnet' | 'gpt-5.5' | 'gpt-nano' | 'math' | 'simi'

export type SentinelXPluginCategory = 'maker' | 'tools' | 'downloader' | 'ai' | 'info' | 'islami' | 'games'

export type SentinelXApiErrorDetails = {
	statusCode: number
	code?: number
	reason?: string
	quotaRefunded?: boolean
	endpoint?: string
	raw?: unknown
}

/**
 * Structured error returned by SentinelX Tools REST endpoints (`400`, `401`, `403`, `404`, `429`, `502`).
 */
export class SentinelXApiError extends Error {
	readonly statusCode: number
	readonly code?: number
	readonly reason?: string
	readonly quotaRefunded: boolean
	readonly endpoint?: string
	readonly raw?: unknown

	constructor(message: string, details: SentinelXApiErrorDetails) {
		super(message)
		this.name = 'SentinelXApiError'
		this.statusCode = details.statusCode
		this.code = details.code
		this.reason = details.reason
		this.quotaRefunded = Boolean(details.quotaRefunded)
		this.endpoint = details.endpoint
		this.raw = details.raw
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const hasOwn = (obj: Record<string, unknown>, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key)

const asNonEmptyString = (value: unknown): string | undefined => {
	if (typeof value !== 'string') {
		return undefined
	}

	const trimmed = value.trim()
	return trimmed.length > 0 ? trimmed : undefined
}

const isBinaryMediaInput = (input: SentinelXMediaInput): input is Buffer | Uint8Array | Blob =>
	typeof input !== 'string' && !(input instanceof URL)

const appendMediaToForm = (
	form: FormData,
	fieldName: string,
	input: Buffer | Uint8Array | Blob,
	options: { filename?: string; mimeType?: string }
): void => {
	if (input instanceof Blob) {
		const filename = options.filename ?? 'upload.bin'
		form.append(fieldName, input, filename)
		return
	}

	const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
	const inspected = inspectMediaBuffer(buf)
	const mime =
		options.mimeType ?? (inspected.mimeType !== 'application/octet-stream' ? inspected.mimeType : 'image/png')
	const ext = inspected.ext !== 'bin' ? inspected.ext : 'png'
	const filename = options.filename ?? `upload.${ext}`
	const blob = new Blob([new Uint8Array(buf)], { type: mime })
	form.append(fieldName, blob, filename)
}

const normalizeOrigin = (raw: string | undefined): URL => {
	const candidate = (raw ?? DEFAULT_SENTINELX_ORIGIN).trim().replace(/\/+$/, '')
	const parsed = new URL(candidate)
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw new SentinelXApiError(`Unsupported SentinelX baseUrl protocol "${parsed.protocol}"`, { statusCode: 400 })
	}

	return parsed
}

const normalizeToolPath = (rawPath: string): string => {
	const cleaned = rawPath.trim().replace(/^\/+/, '')
	if (!cleaned) {
		throw new SentinelXApiError('SentinelX endpoint path cannot be empty', { statusCode: 400 })
	}

	if (cleaned.includes('..') || cleaned.includes('\\') || /^https?:\/\//i.test(cleaned)) {
		throw new SentinelXApiError(`Invalid SentinelX endpoint path "${rawPath}"`, { statusCode: 400 })
	}

	return cleaned
}

const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> => {
	if (ms <= 0) {
		return Promise.resolve()
	}

	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new SentinelXApiError('SentinelX request aborted', { statusCode: 499 }))
			return
		}

		const onAbort = () => {
			clearTimeout(timer)
			reject(new SentinelXApiError('SentinelX request aborted', { statusCode: 499 }))
		}

		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort)
			resolve()
		}, ms)

		signal?.addEventListener('abort', onAbort, { once: true })
	})
}

const MEDIA_URL_KEYS = [
	'url',
	'nowm',
	'no_watermark',
	'play',
	'hd',
	'video',
	'video_url',
	'audio',
	'mp3',
	'link_song',
	'image',
	'image_url',
	'download',
	'download_url',
	'link',
	'preview',
	'gambar',
	'img',
	'foto_profil'
] as const

const NESTED_MEDIA_CONTAINERS = [
	'result',
	'media',
	'data',
	'results',
	'items',
	'images',
	'videos',
	'downloads'
] as const

const EXT_MIME_MAP: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime',
	'.mkv': 'video/x-matroska',
	'.mp3': 'audio/mpeg',
	'.m4a': 'audio/mp4',
	'.ogg': 'audio/ogg',
	'.opus': 'audio/ogg',
	'.wav': 'audio/wav',
	'.aac': 'audio/aac',
	'.webp': 'image/webp',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.svg': 'image/svg+xml'
}

const asHttpUrl = (value: unknown): string | undefined => {
	const str = asNonEmptyString(value)
	return str && /^https?:\/\/\S+$/i.test(str) ? str : undefined
}

const inferMimeFromTypeHint = (hint: string | undefined): string | undefined => {
	const normalized = asNonEmptyString(hint)?.toLowerCase()
	if (!normalized) {
		return undefined
	}

	if (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(normalized)) {
		return normalized
	}

	const extKey = normalized.startsWith('.') ? normalized : `.${normalized}`
	if (hasOwn(EXT_MIME_MAP, extKey)) {
		return EXT_MIME_MAP[extKey]
	}

	if (normalized === 'video') {
		return 'video/mp4'
	}

	if (normalized === 'image' || normalized === 'photo') {
		return 'image/jpeg'
	}

	if (normalized === 'audio' || normalized === 'music') {
		return 'audio/mpeg'
	}

	return undefined
}

const inferMimeFromKeyOrUrl = (key: string | undefined, url: string): string | undefined => {
	try {
		const pathname = new URL(url).pathname.toLowerCase()
		const dotIdx = pathname.lastIndexOf('.')
		if (dotIdx >= 0) {
			const ext = pathname.slice(dotIdx)
			if (hasOwn(EXT_MIME_MAP, ext)) {
				return EXT_MIME_MAP[ext]
			}
		}
	} catch {
		// Fall back to key-based hint below
	}

	if (key === 'nowm' || key === 'no_watermark' || key === 'video' || key === 'video_url') {
		return 'video/mp4'
	}

	if (key === 'audio' || key === 'mp3' || key === 'link_song' || key === 'preview') {
		return 'audio/mpeg'
	}

	if (key === 'image' || key === 'image_url' || key === 'gambar' || key === 'img' || key === 'foto_profil') {
		return 'image/jpeg'
	}

	return undefined
}

const findMediaInObject = (node: Record<string, unknown>, depth: number): { url?: string; mime?: string } => {
	const localMime =
		asNonEmptyString(node.mime) ??
		asNonEmptyString(node.mimetype) ??
		inferMimeFromTypeHint(asNonEmptyString(node.ext)) ??
		inferMimeFromTypeHint(asNonEmptyString(node.type))

	for (const key of MEDIA_URL_KEYS) {
		const url = asHttpUrl(node[key])
		if (url) {
			return { url, mime: localMime ?? inferMimeFromKeyOrUrl(key, url) }
		}
	}

	if (depth >= 4) {
		return { mime: localMime }
	}

	const nestedKeys: string[] = [...NESTED_MEDIA_CONTAINERS, ...MEDIA_URL_KEYS]
	for (const key of nestedKeys) {
		const child = node[key]
		if (child === null || typeof child !== 'object') {
			continue
		}

		const nested = findMediaInNode(child, depth + 1)
		if (nested.url) {
			return { url: nested.url, mime: nested.mime ?? localMime }
		}
	}

	return { mime: localMime }
}

const findMediaInNode = (node: unknown, depth: number): { url?: string; mime?: string } => {
	if (depth > 4 || node === null || node === undefined) {
		return {}
	}

	if (typeof node === 'string') {
		const url = asHttpUrl(node)
		return url ? { url, mime: inferMimeFromKeyOrUrl(undefined, url) } : {}
	}

	if (Array.isArray(node)) {
		for (const item of node) {
			const nested = findMediaInNode(item, depth + 1)
			if (nested.url) {
				return nested
			}
		}

		return {}
	}

	if (isRecord(node)) {
		return findMediaInObject(node, depth)
	}

	return {}
}

const extractUrlAndMime = (data: unknown, raw: Record<string, unknown>): { url?: string; mime?: string } => {
	const fromData = findMediaInNode(data, 0)
	const rawMime = asNonEmptyString(raw.mime) ?? asNonEmptyString(raw.mimetype)
	if (fromData.url) {
		return {
			url: fromData.url,
			mime: fromData.mime ?? rawMime
		}
	}

	const rawUrl = asHttpUrl(raw.url)
	if (rawUrl) {
		return {
			url: rawUrl,
			mime: fromData.mime ?? rawMime ?? inferMimeFromKeyOrUrl('url', rawUrl)
		}
	}

	const fromRaw = findMediaInNode(raw, 0)
	return {
		url: fromRaw.url,
		mime: fromData.mime ?? fromRaw.mime ?? rawMime
	}
}

const extractBillingMeta = (json: Record<string, unknown>): { cost?: number; quotaLeft?: number } => {
	const dataObj = isRecord(json.data) ? json.data : undefined
	const rawCost = typeof json.cost === 'number' ? json.cost : dataObj?.cost
	const rawQuotaLeft = typeof json.quota_left === 'number' ? json.quota_left : dataObj?.quota_left
	const cost = typeof rawCost === 'number' && Number.isFinite(rawCost) ? rawCost : undefined
	const quotaLeft = typeof rawQuotaLeft === 'number' && Number.isFinite(rawQuotaLeft) ? rawQuotaLeft : undefined
	return {
		...(cost !== undefined ? { cost } : {}),
		...(quotaLeft !== undefined ? { quotaLeft } : {})
	}
}

const asNullableString = (value: unknown): string | null | undefined => {
	if (value === null) {
		return null
	}

	return asNonEmptyString(value)
}

const asNullableNumber = (value: unknown): number | null | undefined => {
	if (value === null) {
		return null
	}

	return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const formatCompactCount = (n: number): string => {
	if (n >= 1_000_000) {
		return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
	}

	if (n >= 1_000) {
		return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`
	}

	return String(n)
}

const unwrapResponseData = (dataOrResponse: unknown): unknown => {
	if (isRecord(dataOrResponse) && typeof dataOrResponse.status === 'boolean' && hasOwn(dataOrResponse, 'data')) {
		return dataOrResponse.data
	}

	return dataOrResponse
}

/**
 * Extracts normalized SentinelX `#games-format` question fields (unwrapping nested `data.data` when present)
 * and resolves `mediaUrl` from `img`/`gambar` or `audio`/`link_song`.
 */
export const extractGameQuestion = (dataOrResponse: unknown): SentinelXGameQuestion => {
	const unwrapped = unwrapResponseData(dataOrResponse)
	const payload = isRecord(unwrapped) && isRecord(unwrapped.data) ? unwrapped.data : unwrapped
	if (!isRecord(payload)) {
		return {}
	}

	const img = asHttpUrl(payload.img)
	const gambar = asHttpUrl(payload.gambar)
	const audio = asHttpUrl(payload.audio)
	const linkSong = asHttpUrl(payload.link_song)
	const jawaban = Array.isArray(payload.jawaban)
		? payload.jawaban.map(v => String(v).trim()).filter(Boolean)
		: asNonEmptyString(payload.jawaban)

	return {
		index: typeof payload.index === 'number' && Number.isFinite(payload.index) ? payload.index : undefined,
		soal: asNonEmptyString(payload.soal),
		jawaban,
		deskripsi: asNonEmptyString(payload.deskripsi),
		name: asNonEmptyString(payload.name),
		judul: asNonEmptyString(payload.judul),
		artist: asNonEmptyString(payload.artist),
		artis: asNonEmptyString(payload.artis),
		img: img ?? gambar,
		gambar: gambar ?? img,
		audio: audio ?? linkSong,
		link_song: linkSong ?? audio,
		mediaUrl: img ?? gambar ?? audio ?? linkSong
	}
}

/**
 * Extracts normalized SentinelX `#downloader-metadata` fields and downloadable media items
 * for both single-file (`tiktok`, `ytmp4`, `ytplay`) and multi-item `result[]` (`instagram`, `tiktok-slide`, `facebook`, `twitter`) responses.
 */
export const extractDownloaderMedia = (
	dataOrResponse: unknown
): { metadata: SentinelXDownloaderMetadata; items: SentinelXDownloaderMediaItem[] } => {
	const unwrapped = unwrapResponseData(dataOrResponse)
	const obj = isRecord(unwrapped) ? unwrapped : {}
	const items: SentinelXDownloaderMediaItem[] = []

	if (Array.isArray(obj.result)) {
		for (const entry of obj.result) {
			if (typeof entry === 'string') {
				const url = asHttpUrl(entry)
				if (url) {
					items.push({ url, mime: inferMimeFromKeyOrUrl('url', url) })
				}

				continue
			}

			if (!isRecord(entry)) {
				continue
			}

			const found = findMediaInObject(entry, 0)
			if (!found.url) {
				continue
			}

			items.push({
				url: found.url,
				mime: found.mime,
				type: asNonEmptyString(entry.type),
				ext: asNonEmptyString(entry.ext),
				quality: asNonEmptyString(entry.quality),
				size: asNonEmptyString(entry.size),
				thumbnail: asHttpUrl(entry.thumbnail)
			})
		}
	}

	if (items.length === 0) {
		const single = extractUrlAndMime(obj, isRecord(dataOrResponse) ? dataOrResponse : {})
		if (single.url) {
			items.push({
				url: single.url,
				mime: single.mime,
				type: asNonEmptyString(obj.type),
				ext: asNonEmptyString(obj.ext),
				size: asNonEmptyString(obj.size),
				thumbnail: asHttpUrl(obj.thumbnail)
			})
		}
	}

	const metadata: SentinelXDownloaderMetadata = {
		title: asNonEmptyString(obj.title) ?? asNonEmptyString(obj.judul),
		author: asNullableString(obj.author) ?? asNullableString(obj.artis),
		username: asNullableString(obj.username),
		upload_date: asNullableString(obj.upload_date),
		duration: asNullableString(obj.duration) ?? asNullableString(obj.durasi),
		views: asNullableNumber(obj.views),
		likes: asNullableNumber(obj.likes),
		comments: asNullableNumber(obj.comments),
		shares: asNullableNumber(obj.shares),
		description: asNullableString(obj.description),
		thumbnail: asHttpUrl(obj.thumbnail),
		url: items[0]?.url,
		mime: items[0]?.mime,
		ext: asNonEmptyString(obj.ext),
		size: asNonEmptyString(obj.size),
		...(items.length > 0 ? { result: items } : {})
	}

	return { metadata, items }
}

/**
 * Formats SentinelX downloader metadata & engagement metrics into a concise WhatsApp caption.
 * Skips `null` hidden metrics while preserving genuine `0` counts.
 */
export const formatDownloaderCaption = (dataOrResponse: unknown, fallbackLabel?: string): string => {
	const { metadata } = extractDownloaderMedia(dataOrResponse)
	const lines: string[] = []

	if (metadata.title) {
		lines.push(`*${metadata.title}*`)
	}

	const metaParts: string[] = []
	if (metadata.author && metadata.username) {
		metaParts.push(`👤 ${metadata.author} (${metadata.username})`)
	} else if (metadata.author || metadata.username) {
		metaParts.push(`👤 ${metadata.author ?? metadata.username}`)
	}

	if (metadata.duration) {
		metaParts.push(`⏱️ ${metadata.duration}`)
	}

	if (metadata.upload_date) {
		metaParts.push(`📅 ${metadata.upload_date}`)
	}

	if (metaParts.length > 0) {
		lines.push(metaParts.join(' · '))
	}

	const statParts: string[] = []
	if (typeof metadata.views === 'number') {
		statParts.push(`👁️ ${formatCompactCount(metadata.views)}`)
	}

	if (typeof metadata.likes === 'number') {
		statParts.push(`❤️ ${formatCompactCount(metadata.likes)}`)
	}

	if (typeof metadata.comments === 'number') {
		statParts.push(`💬 ${formatCompactCount(metadata.comments)}`)
	}

	if (typeof metadata.shares === 'number') {
		statParts.push(`🔁 ${formatCompactCount(metadata.shares)}`)
	}

	if (statParts.length > 0) {
		lines.push(statParts.join(' · '))
	}

	if (lines.length === 0) {
		return fallbackLabel ?? ''
	}

	return lines.join('\n')
}

const extractQuotaRefunded = (json: Record<string, unknown>): boolean => {
	if (json.quota_refunded === true) {
		return true
	}

	return isRecord(json.data) && json.data.quota_refunded === true
}

const extractErrorMessage = (json: Record<string, unknown>, fallback: string): string => {
	return asNonEmptyString(json.message) ?? asNonEmptyString(json.error) ?? fallback
}

const extractTextReply = (data: unknown): string => {
	if (typeof data === 'string') {
		return data.trim()
	}

	if (isRecord(data)) {
		const keys = ['reply', 'result', 'response', 'text', 'answer', 'message', 'output', 'content']
		for (const key of keys) {
			const candidate = asNonEmptyString(data[key])
			if (candidate) {
				return candidate
			}
		}

		if (isRecord(data.result)) {
			const nested = extractTextReply(data.result)
			if (nested) {
				return nested
			}
		}
	}

	return typeof data === 'undefined' || data === null ? '' : JSON.stringify(data, null, 2)
}

const readBoundedBuffer = async (res: Response, maxBytes: number): Promise<Buffer> => {
	const contentLength = Number(res.headers.get('content-length') ?? 0)
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		throw new SentinelXApiError(`Response exceeds maxResponseBytes limit (${maxBytes})`, { statusCode: 413 })
	}

	if (!res.body) {
		const arr = new Uint8Array(await res.arrayBuffer())
		if (arr.byteLength > maxBytes) {
			throw new SentinelXApiError(`Response exceeds maxResponseBytes limit (${maxBytes})`, { statusCode: 413 })
		}

		return Buffer.from(arr)
	}

	const reader = res.body.getReader()
	const chunks: Uint8Array[] = []
	let total = 0

	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) {
				break
			}

			if (!value) {
				continue
			}

			total += value.byteLength
			if (total > maxBytes) {
				await reader.cancel().catch(() => {})
				throw new SentinelXApiError(`Response exceeds maxResponseBytes limit (${maxBytes})`, { statusCode: 413 })
			}

			chunks.push(value)
		}
	} finally {
		reader.releaseLock()
	}

	return Buffer.concat(chunks.map(c => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
}

const cleanParams = (params?: Record<string, unknown>): Record<string, unknown> => {
	const out: Record<string, unknown> = {}
	if (!params) {
		return out
	}

	for (const [k, v] of Object.entries(params)) {
		if (v !== undefined && v !== null) {
			out[k] = v
		}
	}

	return out
}

const parseJsonPayload = async (res: Response, endpoint: string): Promise<Record<string, unknown>> => {
	const text = await res.text()
	if (!text) {
		return {}
	}

	try {
		const parsed: unknown = JSON.parse(text)
		return isRecord(parsed) ? parsed : { data: parsed }
	} catch {
		if (!res.ok) {
			throw new SentinelXApiError(text.slice(0, 300) || `HTTP ${res.status}`, {
				statusCode: res.status,
				endpoint,
				raw: text
			})
		}

		return { status: true, data: text }
	}
}

/**
 * Zero-dependency opt-in SDK client for the SentinelX Tools ecosystem (`https://tools.sentinelx.me`).
 * Supports Developer API (`/api/v1`), Free API (`/api/v1/free`), Account Management API (`/api/account/v1`),
 * automatic multipart Buffer uploads (`/upload`), and transparent async `202` `/job-status` polling.
 */
export class WiersectSentinelXClient {
	readonly origin: string
	readonly originUrl: URL
	readonly tier: SentinelXTier
	readonly authMode: SentinelXAuthMode
	readonly toolBaseUrl: string
	readonly accountBaseUrl: string
	readonly exposeMcpTools: boolean

	private readonly apiKey?: string
	private readonly accountKey?: string
	private readonly cookie?: string
	private readonly timeoutMs: number
	private readonly autoPollAsync: boolean
	private readonly pollIntervalMs: number
	private readonly maxPollDurationMs: number
	private readonly maxResponseBytes: number
	private readonly fetchImpl: typeof fetch
	private readonly onJobProgress?: (info: SentinelXJobProgress) => void

	constructor(options: SentinelXClientOptions = {}) {
		this.originUrl = normalizeOrigin(options.baseUrl)
		this.origin = this.originUrl.toString().replace(/\/+$/, '')
		this.tier = options.tier ?? 'developer'
		this.authMode = options.authMode ?? 'header'
		this.toolBaseUrl = this.tier === 'free' ? `${this.origin}/api/v1/free` : `${this.origin}/api/v1`
		this.accountBaseUrl = `${this.origin}/api/account/v1`
		this.apiKey = asNonEmptyString(options.apiKey)
		this.accountKey = asNonEmptyString(options.accountKey)
		this.cookie = asNonEmptyString(options.cookie)
		this.timeoutMs = Math.max(1_000, options.timeoutMs ?? 30_000)
		this.autoPollAsync = options.autoPollAsync !== false
		this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 2_500)
		this.maxPollDurationMs = Math.max(1_000, options.maxPollDurationMs ?? 90_000)
		this.maxResponseBytes = Math.max(1024, options.maxResponseBytes ?? 100 * 1024 * 1024)
		this.exposeMcpTools = options.exposeMcpTools !== false
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch
		this.onJobProgress = options.onJobProgress
	}

	get hasApiKey(): boolean {
		return Boolean(this.apiKey)
	}

	get hasAccountKey(): boolean {
		return Boolean(this.accountKey)
	}

	private buildToolAuth(url: URL, headers: Record<string, string>): void {
		if (this.apiKey) {
			if (this.authMode === 'query') {
				url.searchParams.set('apikey', this.apiKey)
			} else {
				headers['X-API-Key'] = this.apiKey
			}
		}

		if (this.cookie) {
			headers.Cookie = this.cookie
		}
	}

	private async fetchWithTimeout(url: string, init: RequestInit, timeoutOverride?: number): Promise<Response> {
		const controller = new AbortController()
		const timeout = Math.max(500, timeoutOverride ?? this.timeoutMs)
		const externalSignal = init.signal
		const onExternalAbort = () => controller.abort()

		if (externalSignal) {
			if (externalSignal.aborted) {
				controller.abort()
			} else {
				externalSignal.addEventListener('abort', onExternalAbort, { once: true })
			}
		}

		const timer = setTimeout(() => controller.abort(), timeout)
		try {
			return await this.fetchImpl(url, { ...init, signal: controller.signal })
		} catch (error) {
			if (controller.signal.aborted) {
				throw new SentinelXApiError(`SentinelX request timed out or aborted after ${timeout}ms`, {
					statusCode: 408,
					endpoint: url
				})
			}

			throw error
		} finally {
			clearTimeout(timer)
			externalSignal?.removeEventListener('abort', onExternalAbort)
		}
	}

	/**
	 * Uploads raw binary media (`Buffer`, `Uint8Array`, or `Blob`) to SentinelX private temporary storage
	 * (`POST /upload`, auto-deleted after 5 minutes, zero quota cost) and returns a temporary URL for `[Upload]` tools.
	 */
	async upload(
		input: Buffer | Uint8Array | Blob,
		options: SentinelXUploadOptions = {}
	): Promise<SentinelXUploadResult> {
		const url = new URL(`${this.toolBaseUrl}/upload`)
		const headers: Record<string, string> = { Accept: 'application/json' }
		this.buildToolAuth(url, headers)

		const form = new FormData()
		const fieldName = options.fieldName ?? 'file'
		appendMediaToForm(form, fieldName, input, options)

		const res = await this.fetchWithTimeout(url.toString(), {
			method: 'POST',
			headers,
			body: form,
			signal: options.signal
		})
		const json = await parseJsonPayload(res, '/upload')
		if (!res.ok || json.status === false) {
			throw new SentinelXApiError(extractErrorMessage(json, `SentinelX upload failed (${res.status})`), {
				statusCode: res.status,
				code: typeof json.code === 'number' ? json.code : undefined,
				endpoint: '/upload',
				raw: json
			})
		}

		const dataObj = isRecord(json.data) ? json.data : json
		const uploadedUrl = asNonEmptyString(dataObj.url) ?? asNonEmptyString(json.url)
		if (!uploadedUrl) {
			throw new SentinelXApiError('SentinelX upload response did not include a file URL', {
				statusCode: 502,
				endpoint: '/upload',
				raw: json
			})
		}

		return {
			url: uploadedUrl,
			fileId: asNonEmptyString(dataObj.file_id) ?? asNonEmptyString(json.file_id),
			raw: json
		}
	}

	/**
	 * Resolves a URL string, `URL` object, or raw `Buffer`/`Uint8Array` into a URL usable by `[Upload]` tools.
	 */
	async resolveMediaUrl(input: SentinelXMediaInput, _downstreamParam = 'file', signal?: AbortSignal): Promise<string> {
		void _downstreamParam
		if (typeof input === 'string') {
			const trimmed = input.trim()
			if (!trimmed) {
				throw new SentinelXApiError('Media URL cannot be empty', { statusCode: 400 })
			}

			return trimmed
		}

		if (input instanceof URL) {
			return input.toString()
		}

		// POST /api/v1/upload on SentinelX always requires multipart field "file"
		const uploaded = await this.upload(input, { fieldName: 'file', signal })
		return uploaded.url
	}

	private async resolveOptionalMediaUrl(
		input: SentinelXMediaInput | null | undefined,
		signal?: AbortSignal
	): Promise<string | undefined> {
		if (input === undefined || input === null) {
			return undefined
		}

		if (typeof input === 'string' && input.trim().length === 0) {
			return undefined
		}

		return this.resolveMediaUrl(input, 'file', signal)
	}

	/**
	 * Fetches a single status snapshot for an asynchronous SentinelX job (`GET /job-status`).
	 */
	async getJobStatus(
		jobId: string,
		endpoint: string,
		signal?: AbortSignal
	): Promise<{ httpStatus: number; json: Record<string, unknown> }> {
		const url = new URL(`${this.toolBaseUrl}/job-status`)
		url.searchParams.set('job_id', jobId)
		url.searchParams.set('endpoint', endpoint)
		const headers: Record<string, string> = { Accept: 'application/json' }
		this.buildToolAuth(url, headers)

		const res = await this.fetchWithTimeout(url.toString(), { method: 'GET', headers, signal })
		const json = await parseJsonPayload(res, '/job-status')
		return { httpStatus: res.status, json }
	}

	/**
	 * Polls `GET /job-status` until the async SentinelX job completes (`200`) or fails (`502` + auto quota refund).
	 */
	async waitForJob<T = unknown>(jobId: string, endpoint: string, signal?: AbortSignal): Promise<SentinelXResponse<T>> {
		const deadline = Date.now() + this.maxPollDurationMs
		let attempt = 0

		while (true) {
			attempt++
			this.onJobProgress?.({ jobId, endpoint, attempt })

			const { httpStatus, json } = await this.getJobStatus(jobId, endpoint, signal)
			const statusLabel = asNonEmptyString(json.status)?.toLowerCase()
			const isPending = httpStatus === 202 || statusLabel === 'pending' || statusLabel === 'processing'

			if (isPending) {
				if (Date.now() >= deadline) {
					throw new SentinelXApiError(`SentinelX async job "${jobId}" timed out after ${this.maxPollDurationMs}ms`, {
						statusCode: 504,
						endpoint,
						raw: json
					})
				}

				const remaining = Math.max(10, Math.min(this.pollIntervalMs, deadline - Date.now()))
				await sleepWithAbort(remaining, signal)
				continue
			}

			if (httpStatus >= 400 || json.status === false) {
				throw new SentinelXApiError(extractErrorMessage(json, `SentinelX async job failed (${httpStatus})`), {
					statusCode: httpStatus,
					code: typeof json.code === 'number' ? json.code : undefined,
					reason: asNonEmptyString(json.reason),
					quotaRefunded: extractQuotaRefunded(json),
					endpoint,
					raw: json
				})
			}

			const payload = isRecord(json.data) && hasOwn(json.data, 'result') ? json.data.result : json.data
			const { url, mime } = extractUrlAndMime(payload, json)
			const billing = extractBillingMeta(json)
			return {
				status: true,
				data: payload as T,
				url,
				mime,
				jobId,
				...billing,
				raw: json
			}
		}
	}

	private async handleToolResponse<T>(
		res: Response,
		normalized: string,
		opts: SentinelXInvokeOptions
	): Promise<SentinelXResponse<T>> {
		const json = await parseJsonPayload(res, `/${normalized}`)

		const jobId =
			asNonEmptyString(json.job_id) ?? (isRecord(json.data) ? asNonEmptyString(json.data.job_id) : undefined)
		const isAsync = res.status === 202 || (json.type === 'async' && Boolean(jobId))

		if (isAsync && jobId) {
			const jobEndpoint =
				asNonEmptyString(json.endpoint) ??
				(isRecord(json.data) ? asNonEmptyString(json.data.endpoint) : undefined) ??
				`/api/${normalized}`
			if (opts.autoPoll ?? this.autoPollAsync) {
				return this.waitForJob<T>(jobId, jobEndpoint, opts.signal)
			}

			return {
				status: true,
				data: json as T,
				jobId,
				raw: json
			}
		}

		if (!res.ok || json.status === false) {
			throw new SentinelXApiError(extractErrorMessage(json, `SentinelX request failed (${res.status})`), {
				statusCode: res.status,
				code: typeof json.code === 'number' ? json.code : undefined,
				reason: asNonEmptyString(json.reason),
				quotaRefunded: extractQuotaRefunded(json),
				endpoint: `/${normalized}`,
				raw: json
			})
		}

		const payload = hasOwn(json, 'data') ? json.data : json
		const { url: mediaUrl, mime } = extractUrlAndMime(payload, json)
		const billing = extractBillingMeta(json)
		return {
			status: true,
			data: payload as T,
			url: mediaUrl,
			mime,
			...billing,
			raw: json
		}
	}

	/**
	 * Generic escape-hatch executor for any SentinelX Tool API endpoint (all 232 local endpoints + future additions).
	 * Automatically handles async `202` `/job-status` polling when `autoPollAsync` is enabled.
	 */
	async invoke<T = unknown>(
		method: 'GET' | 'POST',
		path: string,
		params?: Record<string, unknown>,
		opts: SentinelXInvokeOptions = {}
	): Promise<SentinelXResponse<T>> {
		const normalized = normalizeToolPath(path)
		const url = new URL(`${this.toolBaseUrl}/${normalized}`)
		const headers: Record<string, string> = { Accept: 'application/json' }
		this.buildToolAuth(url, headers)

		const cleaned = cleanParams(params)
		const init: RequestInit = { method, headers, signal: opts.signal }

		if (method === 'GET') {
			for (const [key, value] of Object.entries(cleaned)) {
				url.searchParams.set(key, String(value))
			}
		} else {
			headers['Content-Type'] = 'application/json'
			init.body = JSON.stringify(cleaned)
		}

		const res = await this.fetchWithTimeout(url.toString(), init, opts.timeoutMs)
		return this.handleToolResponse<T>(res, normalized, opts)
	}

	/**
	 * Direct `multipart/form-data` `POST` executor (`-F file=@...`) for SentinelX endpoints that accept direct binary
	 * uploads without a separate `/upload` round-trip (`POST /ai-image`, `POST /tools/remini`, `POST /tools/remini-face`,
	 * `POST /tools/remini-anime`, etc.). Automatically handles async `202` `/job-status` polling.
	 */
	async invokeMultipart<T = unknown>(
		path: string,
		file: Buffer | Uint8Array | Blob,
		params?: Record<string, unknown>,
		opts: SentinelXMultipartInvokeOptions = {}
	): Promise<SentinelXResponse<T>> {
		const normalized = normalizeToolPath(path)
		const url = new URL(`${this.toolBaseUrl}/${normalized}`)
		const headers: Record<string, string> = { Accept: 'application/json' }
		this.buildToolAuth(url, headers)

		const form = new FormData()
		appendMediaToForm(form, opts.fieldName ?? 'file', file, {
			filename: opts.filename,
			mimeType: opts.mimeType
		})

		const cleaned = cleanParams(params)
		for (const [key, value] of Object.entries(cleaned)) {
			form.append(key, String(value))
		}

		const res = await this.fetchWithTimeout(
			url.toString(),
			{
				method: 'POST',
				headers,
				body: form,
				signal: opts.signal
			},
			opts.timeoutMs
		)
		return this.handleToolResponse<T>(res, normalized, opts)
	}

	/**
	 * Downloads a SentinelX presigned result `/file/{filename}` URL (or any result object containing `.url`) into a `Buffer`.
	 * Only attaches `X-API-Key` when the URL matches the configured SentinelX origin so credentials never leak cross-origin.
	 */
	async downloadResult(
		resultOrUrl: string | URL | { url?: string; data?: unknown },
		signal?: AbortSignal
	): Promise<SentinelXDownloadResult> {
		let targetUrl: string | undefined
		if (typeof resultOrUrl === 'string') {
			targetUrl = resultOrUrl.trim()
		} else if (resultOrUrl instanceof URL) {
			targetUrl = resultOrUrl.toString()
		} else if (isRecord(resultOrUrl)) {
			const payload = hasOwn(resultOrUrl, 'data') ? resultOrUrl.data : resultOrUrl
			targetUrl = asHttpUrl(resultOrUrl.url) ?? extractUrlAndMime(payload, resultOrUrl).url
		}

		if (!targetUrl) {
			throw new SentinelXApiError('No downloadable media URL present in SentinelX result', { statusCode: 400 })
		}

		const parsed = new URL(targetUrl)
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
			throw new SentinelXApiError(`Refusing non-HTTP media URL protocol "${parsed.protocol}"`, { statusCode: 400 })
		}

		const headers: Record<string, string> = {}
		if (parsed.origin === this.originUrl.origin) {
			if (this.apiKey && !parsed.searchParams.has('s')) {
				headers['X-API-Key'] = this.apiKey
			}

			if (this.cookie) {
				headers.Cookie = this.cookie
			}
		}

		const res = await this.fetchWithTimeout(parsed.toString(), { method: 'GET', headers, signal })
		if (!res.ok) {
			throw new SentinelXApiError(`Failed to download SentinelX result (${res.status})`, {
				statusCode: res.status,
				endpoint: parsed.pathname
			})
		}

		const buffer = await readBoundedBuffer(res, this.maxResponseBytes)
		const headerMime = res.headers.get('content-type')?.split(';')[0]?.trim()
		const inspected = inspectMediaBuffer(buffer)
		const mimeType = headerMime && headerMime !== 'application/octet-stream' ? headerMime : inspected.mimeType
		return { buffer, mimeType, url: parsed.toString() }
	}

	private async invokeAccount<T = unknown>(
		method: 'GET' | 'POST' | 'DELETE',
		path: string,
		body?: Record<string, unknown>,
		signal?: AbortSignal
	): Promise<SentinelXResponse<T>> {
		if (!this.accountKey) {
			throw new SentinelXApiError(
				'Missing SentinelX Account API token (accountKey: "sxa_..."). Provide accountKey in createSentinelXClient().',
				{ statusCode: 401, reason: 'missing_token', endpoint: path }
			)
		}

		const normalized = normalizeToolPath(path)
		const url = new URL(`${this.accountBaseUrl}/${normalized}`)
		const headers: Record<string, string> = {
			Accept: 'application/json',
			'X-Account-Key': this.accountKey
		}

		const init: RequestInit = { method, headers, signal }
		if (body && method !== 'GET') {
			headers['Content-Type'] = 'application/json'
			init.body = JSON.stringify(cleanParams(body))
		}

		const res = await this.fetchWithTimeout(url.toString(), init)
		const json = await parseJsonPayload(res, `/account/${normalized}`)
		if (!res.ok || json.status === false) {
			throw new SentinelXApiError(extractErrorMessage(json, `SentinelX Account API failed (${res.status})`), {
				statusCode: res.status,
				code: typeof json.code === 'number' ? json.code : undefined,
				reason: asNonEmptyString(json.reason),
				endpoint: `/account/${normalized}`,
				raw: json
			})
		}

		const payload = hasOwn(json, 'data') ? json.data : json
		return { status: true, data: payload as T, raw: json }
	}

	/** Fetches account profile and remaining Developer/Free API quota (`GET /me`). */
	getMe(opts?: SentinelXInvokeOptions): Promise<SentinelXResponse<Record<string, unknown>>> {
		return this.invoke<Record<string, unknown>>('GET', 'me', undefined, opts)
	}

	/** Fetches the full live catalog of tools, parameters, and quota costs (`GET /tools`). */
	listTools(opts?: SentinelXInvokeOptions): Promise<SentinelXResponse<unknown>> {
		return this.invoke<unknown>('GET', 'tools', undefined, opts)
	}

	/** Category 1: Artificial Intelligence endpoints (`/ai`, `/gpt-5.5`, `/gpt-nano`, `/claude-sonnet`, `/ai-image`, `/math`, `/simi`). */
	readonly ai = {
		chat: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'ai', { text }, opts),
		claudeSonnet: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'claude-sonnet', { text }, opts),
		gpt55: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'gpt-5.5', { text }, opts),
		gptNano: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'gpt-nano', { text }, opts),
		/**
		 * Local Vision-planned AI image editor (`POST /ai-image`, cost 40): supports 19 visual styles, rembg, DSLR bokeh,
		 * color splash, sticker outline, HD upscale, YuNet face-aware smart crop, frames, text overlay, and optional
		 * single-request `directUpload: true` (`multipart/form-data`).
		 */
		editImage: async (
			media: SentinelXMediaInput,
			prompt: string,
			opts?: SentinelXDirectUploadOptions
		): Promise<SentinelXResponse<SentinelXAiImageEditResult>> => {
			if (opts?.directUpload && isBinaryMediaInput(media)) {
				return this.invokeMultipart<SentinelXAiImageEditResult>('ai-image', media, { prompt }, opts)
			}

			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke<SentinelXAiImageEditResult>('POST', 'ai-image', { url, prompt }, opts)
		},
		math: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'math', { text }, opts),
		simi: (text: string, language?: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'simi', { text, language }, opts)
	}

	/** Category 2: Social media & streaming downloaders (`/downloader/*`). */
	readonly downloader = {
		tiktok: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/tiktok', { url }, opts),
		tiktokSlide: (url: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'downloader/tiktok-slide', { url }, opts),
		instagram: (url: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'downloader/instagram', { url }, opts),
		instagram2: (url: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'downloader/instagram2', { url }, opts),
		facebook: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/facebook', { url }, opts),
		twitter: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/twitter', { url }, opts),
		spotify: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/spotify', { url }, opts),
		youtube: (q: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/youtube', { q }, opts),
		ytmp4: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/ytmp4', { url }, opts),
		ytplay: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'downloader/ytplay', { url }, opts)
	}

	/** Category 3: WhatsApp sticker, card, meme, and welcome makers (`/maker/*`). */
	readonly maker = {
		brat: (text: string, style?: { textColor?: string; bgColor?: string }, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'maker/brat', { text, ...style }, opts),
		brat2: (text: string, style?: { textColor?: string; bgColor?: string }, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'maker/brat2', { text, ...style }, opts),
		brat3: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'maker/brat3', { text }, opts),
		bratvid: (
			text: string,
			style?: { delay?: number; textColor?: string; bgColor?: string },
			opts?: SentinelXInvokeOptions
		) => this.invoke('GET', 'maker/bratvid', { text, ...style }, opts),
		attp: (text: string, variant: 1 | 2 | 3 = 1, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', variant === 1 ? 'maker/attp' : `maker/attp${variant}`, { text }, opts),
		ttp: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'maker/ttp', { text }, opts),
		carbon: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'maker/carbon', { text }, opts),
		iqc: (
			text: string,
			extra?: { chatTime?: string; reactions?: string; menu?: string },
			opts?: SentinelXInvokeOptions
		) => this.invoke('GET', 'maker/iqc', { text, ...extra }, opts),
		ishihara: (text: string, level?: string | number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'maker/ishihara', { text, level }, opts),
		jadwalsholat: (kota: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'maker/jadwalsholat', { kota }, opts),
		nulis: (teks: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'maker/nulis', { teks }, opts),
		defaultAsset: (kind: 'bg' | 'pp' | 'ppgc', opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `maker/${kind}-default`, undefined, opts),
		qc: async (
			params: {
				name: string
				text: string
				pp: SentinelXMediaInput
				color_name?: string
				color_text?: string
				bgColor?: string
			},
			opts?: SentinelXInvokeOptions
		) => {
			const pp = await this.resolveMediaUrl(params.pp, 'pp', opts?.signal)
			return this.invoke('POST', 'maker/qc', { ...params, pp }, opts)
		},
		smeme: async (
			ppInput: SentinelXMediaInput,
			params?: { text?: string; text2?: string; width?: number; height?: number },
			opts?: SentinelXInvokeOptions
		) => {
			const pp = await this.resolveMediaUrl(ppInput, 'pp', opts?.signal)
			return this.invoke('POST', 'maker/smeme', { ...params, pp }, opts)
		},
		stickercircle: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'maker/stickercircle', { url }, opts)
		},
		beautiful: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'maker/beautiful', { url }, opts)
		},
		blur: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'maker/blur', { url }, opts)
		},
		wanted: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'maker/wanted', { url }, opts)
		},
		wasted: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'maker/wasted', { url }, opts)
		},
		twibbon: async (media: SentinelXMediaInput, type: string | number, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'maker/twibbon', { url, type }, opts)
		},
		welcome: async (
			params: { name: string; pp?: SentinelXMediaInput | null; bg?: SentinelXMediaInput | null },
			opts?: SentinelXInvokeOptions
		) => {
			const pp = await this.resolveOptionalMediaUrl(params.pp, opts?.signal)
			const bg = await this.resolveOptionalMediaUrl(params.bg, opts?.signal)
			return this.invoke('POST', 'maker/welcome', { name: params.name, pp, bg }, opts)
		},
		goodbye: async (
			params: { name: string; pp?: SentinelXMediaInput | null; bg?: SentinelXMediaInput | null },
			opts?: SentinelXInvokeOptions
		) => {
			const pp = await this.resolveOptionalMediaUrl(params.pp, opts?.signal)
			const bg = await this.resolveOptionalMediaUrl(params.bg, opts?.signal)
			return this.invoke('POST', 'maker/goodbye', { name: params.name, pp, bg }, opts)
		},
		welcomeVariant: async (
			variant: 1 | 2 | 3 | 4 | 5 | 6 | 7,
			params: Record<string, unknown> & {
				pp: SentinelXMediaInput
				ppgc?: SentinelXMediaInput | null
				bg?: SentinelXMediaInput | null
			},
			opts?: SentinelXInvokeOptions
		) => {
			const pp = await this.resolveMediaUrl(params.pp, 'pp', opts?.signal)
			const ppgc = await this.resolveOptionalMediaUrl(params.ppgc, opts?.signal)
			const bg = await this.resolveOptionalMediaUrl(params.bg, opts?.signal)
			return this.invoke('POST', `maker/welcome${variant}`, { ...params, pp, ppgc, bg }, opts)
		},
		profile: async (
			variant: 1 | 2 | 3 | 4,
			params: Record<string, unknown> & { pp: SentinelXMediaInput },
			opts?: SentinelXInvokeOptions
		) => {
			const pp = await this.resolveMediaUrl(params.pp, 'pp', opts?.signal)
			const path = variant === 1 ? 'maker/profile' : `maker/profile${variant}`
			return this.invoke('POST', path, { ...params, pp }, opts)
		},
		ulartangga: async (ppInput: SentinelXMediaInput, positions: string, opts?: SentinelXInvokeOptions) => {
			const pp = await this.resolveMediaUrl(ppInput, 'pp', opts?.signal)
			return this.invoke('POST', 'maker/ulartangga', { pp, positions }, opts)
		}
	}

	/** Category 4: Image enhancement (4x-UltraSharp, CodeFormer face, RealESRGAN anime), background removal, screenshot, translation & utility tools (`/tools/*`, `/ssweb`, `/translate/*`, `/tts`). */
	readonly tools = {
		/** General-purpose 4× photo upscaler (`POST /tools/remini`, `4x-UltraSharp`, up to 3072px, supports `directUpload: true`, cost 10). */
		remini: async (
			media: SentinelXMediaInput,
			opts?: SentinelXDirectUploadOptions
		): Promise<SentinelXResponse<SentinelXReminiResult>> => {
			if (opts?.directUpload && isBinaryMediaInput(media)) {
				return this.invokeMultipart<SentinelXReminiResult>('tools/remini', media, undefined, opts)
			}

			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke<SentinelXReminiResult>('POST', 'tools/remini', { url }, opts)
		},
		/** Portrait & group face restoration (`POST /tools/remini-face`, `CodeFormer` + `YuNet 2023` + `4x-UltraSharp`, optional `fidelity` 0.0–1.0 default 0.65, supports `directUpload: true`, cost 12). */
		reminiFace: async (
			media: SentinelXMediaInput,
			fidelityOrOpts?: number | SentinelXReminiFaceOptions,
			opts?: SentinelXDirectUploadOptions
		): Promise<SentinelXResponse<SentinelXReminiResult>> => {
			const invokeOpts = typeof fidelityOrOpts === 'number' ? opts : fidelityOrOpts
			const rawFidelity = typeof fidelityOrOpts === 'number' ? fidelityOrOpts : fidelityOrOpts?.fidelity
			if (rawFidelity !== undefined && (!Number.isFinite(rawFidelity) || rawFidelity < 0 || rawFidelity > 1)) {
				throw new SentinelXApiError('SentinelX remini-face fidelity must be a number between 0.0 and 1.0', {
					statusCode: 400,
					endpoint: '/tools/remini-face'
				})
			}

			if (invokeOpts?.directUpload && isBinaryMediaInput(media)) {
				return this.invokeMultipart<SentinelXReminiResult>(
					'tools/remini-face',
					media,
					{ fidelity: rawFidelity },
					invokeOpts
				)
			}

			const url = await this.resolveMediaUrl(media, 'file', invokeOpts?.signal)
			return this.invoke<SentinelXReminiResult>('POST', 'tools/remini-face', { url, fidelity: rawFidelity }, invokeOpts)
		},
		/** Anime, manga, game screenshots, 2D illustrations, stickers & logos 4× upscaler (`POST /tools/remini-anime`, `RealESRGAN_x4plus_anime_6B`, up to 4096px, supports `directUpload: true`, cost 10). */
		reminiAnime: async (
			media: SentinelXMediaInput,
			opts?: SentinelXDirectUploadOptions
		): Promise<SentinelXResponse<SentinelXReminiResult>> => {
			if (opts?.directUpload && isBinaryMediaInput(media)) {
				return this.invokeMultipart<SentinelXReminiResult>('tools/remini-anime', media, undefined, opts)
			}

			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke<SentinelXReminiResult>('POST', 'tools/remini-anime', { url }, opts)
		},
		removebg: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/removebg', { url }, opts)
		},
		ssweb: (url: string, extra?: { width?: number; height?: number; full?: boolean }, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'ssweb', { url, ...extra }, opts),
		colorize: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/colorize', { url }, opts)
		},
		dehaze: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/dehaze', { url }, opts)
		},
		blur: async (media: SentinelXMediaInput, sigma = 5, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/blur', { url, sigma }, opts)
		},
		grayscale: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/grayscale', { url }, opts)
		},
		crop: async (
			media: SentinelXMediaInput,
			box: { width: number; height: number; left: number; top: number },
			opts?: SentinelXInvokeOptions
		) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/crop', { url, ...box }, opts)
		},
		resize: async (
			media: SentinelXMediaInput,
			size: { width: number; height: number },
			opts?: SentinelXInvokeOptions
		) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/resize', { url, ...size }, opts)
		},
		imageRecognition: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/imagerecognition', { url }, opts)
		},
		negro: async (media: SentinelXMediaInput, filter?: string, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'tools/negro', { url, filter }, opts)
		},
		translateEnId: (text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'translate/en-id', { text }, opts),
		translateIdEn: (text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'translate/id-en', { text }, opts),
		tts: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'tts', { text }, opts),
		qr: (text: string, size?: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'tools/qr', { text, size }, opts),
		ipLookup: (ip?: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'tools/iplookup', { ip }, opts),
		timestamp: (value?: string | number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'tools/timestamp', { value }, opts),
		validateEmail: (email: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'tools/email-validator', { email }, opts),
		validatePhone: (phone: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'tools/phone-validator', { phone }, opts),
		bmi: (weight: number, height: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'tools/bmi', { weight, height }, opts)
	}

	/** Category 5: Format converters & OCR (`/convert/*`). */
	readonly convert = {
		ocr: async (media: SentinelXMediaInput, language?: string, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'convert/ocr', { url, language }, opts)
		},
		videoToMp3: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'convert/videotomp3', { url }, opts),
		webpToVideo: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'convert/webptovideo', { url }, opts)
		},
		gifToImage: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'file', opts?.signal)
			return this.invoke('POST', 'convert/giftoimage', { url }, opts)
		},
		imageConvert: async (media: SentinelXMediaInput, targetFormat: string, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'convert/imageconvert', { url, targetFormat }, opts)
		},
		addWatermark: async (media: SentinelXMediaInput, text: string, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'convert/addwatermark', { url, text }, opts)
		},
		normalize: async (media: SentinelXMediaInput, opts?: SentinelXInvokeOptions) => {
			const url = await this.resolveMediaUrl(media, 'image', opts?.signal)
			return this.invoke('POST', 'convert/normalize', { url }, opts)
		}
	}

	/** Category 6: Trivia & interactive chat games (`/game/*`, `/random/dice`, `/random/coinflip`). */
	readonly games = {
		play: async (
			game: SentinelXGameName,
			opts?: SentinelXInvokeOptions
		): Promise<SentinelXResponse<SentinelXGameQuestion>> => {
			const res = await this.invoke('GET', `game/${game}`, undefined, opts)
			const unwrapped = isRecord(res.data) && isRecord(res.data.data) ? res.data.data : res.data
			return {
				...res,
				data: unwrapped as SentinelXGameQuestion
			}
		},
		kodam: (nama?: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'game/kodam', { nama }, opts),
		dice: (sides?: number, count?: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'random/dice', { sides, count }, opts),
		coinflip: (count?: number, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'random/coinflip', { count }, opts)
	}

	/** Category 7: Islamic prayer times, Quran surahs, prayers, hadits & azan audio. */
	readonly islami = {
		jadwalSholat: (kota: string, monthly = false, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', monthly ? 'jadwalsholat2' : 'jadwalsholat', { kota }, opts),
		doaAll: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'doa', undefined, opts),
		doaById: (id: number | string, opts?: SentinelXInvokeOptions) => this.invoke('GET', `doa/${id}`, undefined, opts),
		doaRandom: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'doa/random', undefined, opts),
		hadits: (q?: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'hadits', { q }, opts),
		zikir: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'islami/zikir', undefined, opts),
		surahAll: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'surah', undefined, opts),
		surahById: (id: number | string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `surah/${id}`, undefined, opts),
		surahRandom: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'surah/random', undefined, opts),
		soundAzan: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'sound-azan', undefined, opts)
	}

	/** Category 8: BMKG earthquake, weather & KBBI dictionary (`/information/*`). */
	readonly info = {
		autoGempa: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'information/autogempa', undefined, opts),
		gempaDirasakan: (opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'information/gempadirasakan', undefined, opts),
		gempaTerkini: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'information/gempaterkini', undefined, opts),
		cuaca: (id: string, kota?: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'information/cuaca', { id, kota }, opts),
		kbbi: (q: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'information/kbbi', { q }, opts)
	}

	/** Category 9: Indonesian news portals (`/news/*`). */
	readonly news = {
		latest: (portal: SentinelXNewsPortal, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `news/${portal}`, undefined, opts)
	}

	/** Category 10: Social, game ID, IP & WhatsApp profile lookups (`/stalker/*`). */
	readonly stalker = {
		instagram: (username: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/instagram', { username }, opts),
		tiktok: (username: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/tiktok', { username }, opts),
		telegram: (username: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/telegram-info', { username }, opts),
		/** Looks up WhatsApp Business, Official Business, or personal account info directly via public wa.me directory (`GET /stalker/whatsapp-busines-info`). */
		whatsappBusiness: (
			number: string,
			opts?: SentinelXInvokeOptions
		): Promise<SentinelXResponse<SentinelXWhatsAppBusinessInfo>> =>
			this.invoke<SentinelXWhatsAppBusinessInfo>('GET', 'stalker/whatsapp-busines-info', { number }, opts),
		whatsappGroup: (url: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/whatsapp-group', { url }, opts),
		mobileLegends: (userId: string, server: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/ml', { user_id: userId, server }, opts),
		freeFire: (userId: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/ff', { user_id: userId }, opts),
		pubgMobile: (userId: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/pubg-mobile', { user_id: userId }, opts),
		codMobile: (userId: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'stalker/cod-mobile', { user_id: userId }, opts),
		ip: (ip: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'stalker/ip', { ip }, opts)
	}

	/** Category 11: Media & music search (`/search/*`). */
	readonly search = {
		pinterest: (text: string, limit?: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'search/pinterest', { text, limit }, opts),
		unsplash: (text: string, limit?: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'search/unsplash', { text, limit }, opts),
		pixabay: (text: string, limit?: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'search/pixabay', { text, limit }, opts),
		spotify: (url: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'search/spotify', { url }, opts),
		songs: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'search/getsongs', { text }, opts),
		songDetail: (path: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'search/getsong_detail', { path }, opts)
	}

	/** Category 12: Indonesian Primbon utilities (`/primbon/*`). */
	readonly primbon = {
		artiNama: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'primbon/artinama', { text }, opts),
		jodoh: (name1: string, name2: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/jodoh', { name1, name2 }, opts),
		ramalanJodoh: (params: { tgl: string; tgl2: string; name: string; name2: string }, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/ramalanjodoh', params, opts),
		kecocokanNama: (tgl: string, name: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/kecocokannama', { tgl, name }, opts),
		tafsirMimpi: (text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/tafsirmimpi', { text }, opts),
		hariBaik: (tgl: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'primbon/haribaik', { tgl }, opts),
		hariLarangan: (tgl: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/harilarangan', { tgl }, opts),
		rejekiWeton: (tgl: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/rejekiweton', { tgl }, opts),
		tanggalJadi: (tgl: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'primbon/tanggaljadi', { tgl }, opts)
	}

	/** Category 13: Random media, quotes & generators (`/random/*`). */
	readonly random = {
		media: (category: SentinelXRandomMediaCategory, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `random/${category}`, undefined, opts),
		quote: (category: SentinelXRandomQuoteCategory, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `random/${category}`, undefined, opts),
		uuid: (count?: number, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'random/uuid', { count }, opts),
		password: (length?: number, symbols?: boolean, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'random/password', { length, symbols }, opts),
		token: (bytes?: number, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'random/token', { bytes }, opts),
		color: (count?: number, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'random/color', { count }, opts)
	}

	/** Category 14: Anime media (`/anime`, `/husbando`, `/random_anime`). */
	readonly anime = {
		picture: (method: string, type?: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'anime', { method, type }, opts),
		husbando: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'husbando', undefined, opts),
		random: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'random_anime', undefined, opts)
	}

	/** Category 15: Multi-language Text-to-Voice (`/sound/*`). */
	readonly sound = {
		speak: (voice: SentinelXSoundVoice, text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `sound/${voice}`, { text }, opts)
	}

	/** Category 16: Text manipulation, encoding & hashing (`/text/*`, `/text-manipulation/*`). */
	readonly text = {
		base64Encode: (text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'text/base64encode', { text }, opts),
		base64Decode: (text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'text/base64decode', { text }, opts),
		hash: (text: string, algo = 'sha256', opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'text/hash', { text, algo }, opts),
		slug: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'text/slug', { text }, opts),
		lorem: (paragraphs?: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'text/lorem', { paragraphs }, opts),
		urlEncode: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'text/urlencode', { text }, opts),
		urlDecode: (text: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'text/urldecode', { text }, opts),
		manipulate: (op: SentinelXTextManipOp, text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `text-manipulation/${op}`, { text }, opts),
		passwordGenerator: (text: string, length: number, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'text-manipulation/password_generator', { text, length }, opts)
	}

	/** Category 17: TextPro stylized logo generators (`/textpro/*`). */
	readonly textpro = {
		single: (effect: SentinelXTextProSingleEffect, text: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `textpro/${effect}`, { text }, opts),
		dual: (effect: 'marvel' | 'pornhub', text1: string, text2: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', `textpro/${effect}`, { text1, text2 }, opts),
		valentine: (text: string, orientasi?: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'textpro/valentine', { text, orientasi }, opts)
	}

	/** Category 18: Database lookup endpoints (`/database/*`). */
	readonly database = {
		checkBlacklist: (number: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'database/blacklist', { number }, opts),
		cekNik: (nik: string, opts?: SentinelXInvokeOptions) => this.invoke('GET', 'database/ceknik', { nik }, opts),
		wilayah: (provid?: string, kode?: string, opts?: SentinelXInvokeOptions) =>
			this.invoke('GET', 'database/wilayah', { provid, kode }, opts),
		grubBot: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'database/grubbot', undefined, opts),
		mediaLinks: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'database/media-links', undefined, opts),
		tutorial: (opts?: SentinelXInvokeOptions) => this.invoke('GET', 'database/tutorial', undefined, opts)
	}

	/** Scoped Account Management API (`/api/account/v1`, requires `accountKey: 'sxa_...'`). */
	readonly account = {
		getProfile: (signal?: AbortSignal) => this.invokeAccount<Record<string, unknown>>('GET', 'me', undefined, signal),
		getQuota: (signal?: AbortSignal) => this.invokeAccount<Record<string, unknown>>('GET', 'quota', undefined, signal),
		listPackages: (signal?: AbortSignal) => this.invokeAccount<unknown>('GET', 'packages', undefined, signal),
		purchasePackage: (packageId: number, signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>('POST', 'purchase', { package_id: packageId }, signal),
		listTransactions: (signal?: AbortSignal) => this.invokeAccount<unknown>('GET', 'transactions', undefined, signal),
		getTransaction: (orderId: string, signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>(
				'GET',
				`transactions/${encodeURIComponent(orderId)}`,
				undefined,
				signal
			),
		cancelTransaction: (orderId: string, signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>(
				'POST',
				`transactions/${encodeURIComponent(orderId)}/cancel`,
				undefined,
				signal
			),
		getWhitelist: (signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>('GET', 'whitelist', undefined, signal),
		addWhitelistIp: (ip: string, signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>('POST', 'whitelist', { ip }, signal),
		clearWhitelist: (signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>('DELETE', 'whitelist', undefined, signal),
		removeWhitelistIp: (ip: string, signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>('DELETE', `whitelist/${encodeURIComponent(ip)}`, undefined, signal),
		revokeToken: (signal?: AbortSignal) =>
			this.invokeAccount<Record<string, unknown>>('POST', 'revoke', undefined, signal)
	}
}

/**
 * Creates a standalone opt-in SentinelX Tools client (`https://tools.sentinelx.me`).
 */
export const createSentinelXClient = (options?: SentinelXClientOptions): WiersectSentinelXClient =>
	new WiersectSentinelXClient(options)

export type SentinelXAiProviderOptions = SentinelXClientOptions & {
	/** Reuse an existing `WiersectSentinelXClient` instance */
	client?: WiersectSentinelXClient
	/** SentinelX AI endpoint to invoke (default: `'ai'`) */
	model?: SentinelXAiModel
	/** Optional language hint for `model: 'simi'` */
	language?: string
}

const formatAiPrompt = (messages: AiMessage[]): string => {
	const nonSystem = messages.filter(m => m.role !== 'system')
	const systemText = messages
		.filter(m => m.role === 'system')
		.map(m => m.content.trim())
		.filter(Boolean)
		.join('\n')

	if (nonSystem.length === 1 && !systemText) {
		return nonSystem[0]!.content
	}

	const lines: string[] = []
	if (systemText) {
		lines.push(`System: ${systemText}`)
	}

	for (const msg of nonSystem) {
		const roleLabel = msg.role === 'assistant' ? 'Assistant' : msg.role === 'tool' ? 'Tool' : 'User'
		lines.push(`${roleLabel}: ${msg.content}`)
	}

	return lines.join('\n')
}

/**
 * Opt-in `AiCompletionProvider` adapter allowing `WiersectAiAgent` (`@wiersect/wacore/ai`)
 * to use SentinelX AI endpoints (`/ai`, `/gpt-5.5`, `/gpt-nano`, `/claude-sonnet`, `/math`, `/simi`).
 */
export const sentinelxAiProvider = (options: SentinelXAiProviderOptions = {}): AiCompletionProvider => {
	const sx = options.client ?? createSentinelXClient(options)
	const model = options.model ?? 'ai'

	return async req => {
		const prompt = formatAiPrompt(req.messages)
		const params: Record<string, unknown> = { text: prompt }
		if (model === 'simi' && options.language) {
			params.language = options.language
		}

		const res = await sx.invoke('GET', model, params)
		return { text: extractTextReply(res.data) }
	}
}

export type SentinelXPluginOptions = SentinelXClientOptions & {
	/** Reuse an existing `WiersectSentinelXClient` (otherwise falls back to `client.sentinelx` or creates one from options) */
	client?: WiersectSentinelXClient
	/** Choose which command categories to register (default: all 7 built-in packs) */
	categories?: SentinelXPluginCategory[]
	/** Download SentinelX media URLs to a Buffer before replying so X-API-Key protected URLs work out of the box (default: `true`) */
	downloadMediaAsBuffer?: boolean
	/** Maximum number of media slides sent for multi-item downloader responses like `!ig` (default: `5`) */
	maxMediaItems?: number
	/** Reveal game answers in built-in `!caklontong` / `!tebakkata` / `!tebakgambar` / `!tebakbendera` / `!tebaklagu` / `!tebakkabupaten` messages (default: `false`) */
	showGameAnswer?: boolean
	/** Optional callback invoked when a game command fetches a question, allowing custom quiz session tracking */
	onGameQuestion?: (
		ctx: RouterContext,
		game: SentinelXGameName,
		question: SentinelXGameQuestion
	) => void | Promise<void>
}

const DEFAULT_PLUGIN_CATEGORIES: SentinelXPluginCategory[] = [
	'maker',
	'tools',
	'downloader',
	'ai',
	'info',
	'islami',
	'games'
]

const getInputMediaBuffer = async (ctx: RouterContext): Promise<Buffer | undefined> => {
	if (ctx.isMedia) {
		return ctx.download()
	}

	if (ctx.quoted?.isMedia) {
		return ctx.quoted.download()
	}

	return undefined
}

const replyMediaFromResult = async (
	hostClient: PluginHostClient,
	ctx: RouterContext,
	sx: WiersectSentinelXClient,
	res: SentinelXResponse,
	kind: 'image' | 'video' | 'audio' | 'sticker',
	caption: string | undefined,
	downloadAsBuffer: boolean
): Promise<void> => {
	const mediaUrl = res.url
	if (!mediaUrl) {
		const fallback = extractTextReply(res.data)
		await ctx.reply(fallback || 'Hasil media tidak tersedia dari SentinelX.')
		return
	}

	let source: Buffer | { url: string }
	let resolvedMime = res.mime
	if (downloadAsBuffer) {
		const dl = await sx.downloadResult(mediaUrl)
		source = dl.buffer
		resolvedMime = resolvedMime ?? dl.mimeType
	} else {
		source = { url: mediaUrl }
	}

	if (kind === 'sticker') {
		if (hostClient.sendSticker) {
			try {
				await hostClient.sendSticker(ctx.chat, source, undefined, { quoted: ctx.raw })
				return
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err)
				if (!msg.includes('requires `sharp`')) {
					throw err
				}
			}
		}

		await ctx.reply({ sticker: source })
		return
	}

	if (kind === 'video') {
		await ctx.reply({ video: source, ...(caption ? { caption } : {}) })
		return
	}

	if (kind === 'audio') {
		await ctx.reply({ audio: source, mimetype: resolvedMime ?? 'audio/mpeg' })
		return
	}

	await ctx.reply({ image: source, ...(caption ? { caption } : {}) })
}

const formatCompactJson = (data: unknown): string => {
	if (typeof data === 'string') {
		return data
	}

	const unwrapped = isRecord(data) && Object.keys(data).length === 1 && isRecord(data.data) ? data.data : data
	if (isRecord(unwrapped)) {
		const pairs = Object.entries(unwrapped)
			.filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
			.slice(0, 12)
			.map(([k, v]) => `• *${k}*: ${String(v)}`)
		if (pairs.length > 0) {
			return pairs.join('\n')
		}
	}

	return JSON.stringify(unwrapped, null, 2).slice(0, 3500)
}

const detectMediaKind = (
	mime: string | undefined,
	defaultKind: 'image' | 'video' | 'audio'
): 'image' | 'video' | 'audio' => {
	if (mime?.startsWith('image/')) {
		return 'image'
	}

	if (mime?.startsWith('audio/')) {
		return 'audio'
	}

	if (mime?.startsWith('video/')) {
		return 'video'
	}

	return defaultKind
}

const replyDownloaderFromResult = async (
	hostClient: PluginHostClient,
	ctx: RouterContext,
	sx: WiersectSentinelXClient,
	res: SentinelXResponse,
	defaultKind: 'image' | 'video' | 'audio',
	fallbackCaption: string,
	downloadAsBuffer: boolean,
	maxItems: number
): Promise<void> => {
	const { items } = extractDownloaderMedia(res)
	const caption = formatDownloaderCaption(res, fallbackCaption) || fallbackCaption
	if (items.length === 0) {
		await replyMediaFromResult(hostClient, ctx, sx, res, defaultKind, caption, downloadAsBuffer)
		return
	}

	const slice = items.slice(0, Math.max(1, maxItems))
	for (let i = 0; i < slice.length; i++) {
		const item = slice[i]!
		const itemKind = detectMediaKind(item.mime, defaultKind)
		const itemRes: SentinelXResponse = { ...res, url: item.url, mime: item.mime ?? res.mime }
		await replyMediaFromResult(hostClient, ctx, sx, itemRes, itemKind, i === 0 ? caption : undefined, downloadAsBuffer)
	}
}

const formatGamePrompt = (title: string, q: SentinelXGameQuestion, showAnswer: boolean): string | undefined => {
	const parts: string[] = [`*${title}*`]
	if (q.soal) {
		parts.push('', q.soal)
	}

	if (showAnswer && q.jawaban) {
		const ansText = Array.isArray(q.jawaban) ? q.jawaban.join(', ') : q.jawaban
		parts.push('', `_Jawaban: ${ansText}_`)
		if (q.deskripsi) {
			parts.push(`_${q.deskripsi}_`)
		}
	}

	return parts.length > 1 || q.mediaUrl ? parts.join('\n') : undefined
}

/**
 * Opt-in `WiersectPlugin` mounting selectable SentinelX Tools bot commands (`!brat`, `!ttp`, `!remini`,
 * `!reminiface`, `!reminianime`, `!removebg`, `!ocr`, `!ssweb`, `!tiktok`, `!ig`, `!fb`, `!twitter`, `!ytmp4`,
 * `!sxai`, `!editimg`, `!gempa`, `!kbbi`, `!jadwalsholat`, `!doa`, `!caklontong`, `!tebakkata`, `!tebakgambar`,
 * `!tebakbendera`, `!tebaklagu`, `!tebakkabupaten`) with full teardown support via `client.unregister('wiersect:sentinelx')`.
 */
export const sentinelxPlugin = (options: SentinelXPluginOptions = {}): WiersectPlugin => {
	const enabled = new Set<SentinelXPluginCategory>(options.categories ?? DEFAULT_PLUGIN_CATEGORIES)
	const downloadAsBuffer = options.downloadMediaAsBuffer ?? true
	const maxMediaItems = Math.max(1, options.maxMediaItems ?? 5)
	const showGameAnswer = Boolean(options.showGameAnswer)

	return {
		name: 'wiersect:sentinelx',
		version: WIERSECT_VERSION,
		setup: client => {
			if (!client.router) {
				return
			}

			const hostWithSx = client as PluginHostClient & { sentinelx?: WiersectSentinelXClient }
			const sx =
				options.client ??
				(options.apiKey || options.baseUrl || options.fetchImpl || options.cookie || options.tier
					? createSentinelXClient(options)
					: (hostWithSx.sentinelx ?? createSentinelXClient(options)))

			const registered: string[] = []
			const addCmd = (
				name: string,
				description: string,
				usage: string,
				handler: (ctx: RouterContext) => Promise<void>
			) => {
				client.router!.command(name, handler, { category: 'SentinelX', description, usage })
				registered.push(name)
			}

			if (enabled.has('maker')) {
				addCmd('brat', 'Buat stiker teks Brat via SentinelX', '!brat <teks>', async ctx => {
					const text = ctx.argText.trim()
					if (!text) {
						await ctx.reply('Gunakan: !brat <teks>')
						return
					}

					const res = await sx.maker.brat(text)
					await replyMediaFromResult(client, ctx, sx, res, 'sticker', undefined, downloadAsBuffer)
				})

				addCmd('ttp', 'Buat stiker teks TTP via SentinelX', '!ttp <teks>', async ctx => {
					const text = ctx.argText.trim()
					if (!text) {
						await ctx.reply('Gunakan: !ttp <teks>')
						return
					}

					const res = await sx.maker.ttp(text)
					await replyMediaFromResult(client, ctx, sx, res, 'sticker', undefined, downloadAsBuffer)
				})
			}

			if (enabled.has('tools')) {
				addCmd('remini', 'HD Foto 4× (4x-UltraSharp) via SentinelX', 'Reply/kirim foto dengan !remini', async ctx => {
					const buf = await getInputMediaBuffer(ctx)
					if (!buf) {
						await ctx.reply('Kirim atau reply gambar dengan perintah !remini')
						return
					}

					const res = await sx.tools.remini(buf)
					await replyMediaFromResult(
						client,
						ctx,
						sx,
						res,
						'image',
						'HD Foto oleh SentinelX 4x-UltraSharp',
						downloadAsBuffer
					)
				})

				addCmd(
					'reminiface',
					'HD Wajah & Foto Grup (CodeFormer + YuNet) via SentinelX',
					'Reply/kirim foto dengan !reminiface [fidelity 0.0-1.0]',
					async ctx => {
						const buf = await getInputMediaBuffer(ctx)
						if (!buf) {
							await ctx.reply('Kirim atau reply foto dengan perintah !reminiface [fidelity 0.0-1.0]')
							return
						}

						const rawArg = ctx.argText.trim()
						let fidelity: number | undefined
						if (rawArg) {
							const parsed = Number(rawArg)
							if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
								await ctx.reply('Nilai fidelity harus berupa angka antara 0.0 sampai 1.0 (contoh: !reminiface 0.65)')
								return
							}

							fidelity = parsed
						}

						const res = await sx.tools.reminiFace(buf, fidelity)
						const facesRestored =
							isRecord(res.data) && typeof res.data.faces_restored === 'number' && res.data.faces_restored > 0
								? res.data.faces_restored
								: undefined
						const caption = facesRestored
							? `HD Wajah oleh SentinelX CodeFormer (${facesRestored} wajah direstorasi)`
							: 'HD Wajah oleh SentinelX CodeFormer'
						await replyMediaFromResult(client, ctx, sx, res, 'image', caption, downloadAsBuffer)
					}
				)

				addCmd(
					'reminianime',
					'HD Anime, Game, Ilustrasi 2D & Stiker (RealESRGAN Anime) via SentinelX',
					'Reply/kirim gambar dengan !reminianime',
					async ctx => {
						const buf = await getInputMediaBuffer(ctx)
						if (!buf) {
							await ctx.reply('Kirim atau reply gambar anime/game dengan perintah !reminianime')
							return
						}

						const res = await sx.tools.reminiAnime(buf)
						await replyMediaFromResult(
							client,
							ctx,
							sx,
							res,
							'image',
							'HD Anime & Game oleh SentinelX RealESRGAN',
							downloadAsBuffer
						)
					}
				)

				addCmd('removebg', 'Hapus background foto via SentinelX', 'Reply/kirim foto dengan !removebg', async ctx => {
					const buf = await getInputMediaBuffer(ctx)
					if (!buf) {
						await ctx.reply('Kirim atau reply gambar dengan perintah !removebg')
						return
					}

					const res = await sx.tools.removebg(buf)
					await replyMediaFromResult(
						client,
						ctx,
						sx,
						res,
						'image',
						'Background dihapus via SentinelX',
						downloadAsBuffer
					)
				})

				addCmd('ocr', 'Ekstrak teks dari gambar via SentinelX', 'Reply/kirim foto dengan !ocr', async ctx => {
					const buf = await getInputMediaBuffer(ctx)
					if (!buf) {
						await ctx.reply('Kirim atau reply gambar dengan perintah !ocr')
						return
					}

					const res = await sx.convert.ocr(buf, ctx.argText.trim() || undefined)
					await ctx.reply(extractTextReply(res.data) || 'Tidak ada teks yang terdeteksi.')
				})

				addCmd('ssweb', 'Screenshot halaman web via SentinelX', '!ssweb <url>', async ctx => {
					const target = ctx.argText.trim()
					if (!target) {
						await ctx.reply('Gunakan: !ssweb <url>')
						return
					}

					const res = await sx.tools.ssweb(target)
					await replyMediaFromResult(client, ctx, sx, res, 'image', target, downloadAsBuffer)
				})
			}

			if (enabled.has('downloader')) {
				addCmd('tiktok', 'Download video TikTok via SentinelX', '!tiktok <url>', async ctx => {
					const target = ctx.argText.trim()
					if (!target) {
						await ctx.reply('Gunakan: !tiktok <url>')
						return
					}

					const res = await sx.downloader.tiktok(target)
					await replyDownloaderFromResult(
						client,
						ctx,
						sx,
						res,
						'video',
						'TikTok via SentinelX',
						downloadAsBuffer,
						maxMediaItems
					)
				})

				addCmd('ig', 'Download media Instagram via SentinelX', '!ig <url>', async ctx => {
					const target = ctx.argText.trim()
					if (!target) {
						await ctx.reply('Gunakan: !ig <url>')
						return
					}

					const res = await sx.downloader.instagram(target)
					await replyDownloaderFromResult(
						client,
						ctx,
						sx,
						res,
						'video',
						'Instagram via SentinelX',
						downloadAsBuffer,
						maxMediaItems
					)
				})

				addCmd('fb', 'Download media Facebook via SentinelX', '!fb <url>', async ctx => {
					const target = ctx.argText.trim()
					if (!target) {
						await ctx.reply('Gunakan: !fb <url>')
						return
					}

					const res = await sx.downloader.facebook(target)
					await replyDownloaderFromResult(
						client,
						ctx,
						sx,
						res,
						'video',
						'Facebook via SentinelX',
						downloadAsBuffer,
						maxMediaItems
					)
				})

				addCmd('twitter', 'Download media Twitter/X via SentinelX', '!twitter <url>', async ctx => {
					const target = ctx.argText.trim()
					if (!target) {
						await ctx.reply('Gunakan: !twitter <url>')
						return
					}

					const res = await sx.downloader.twitter(target)
					await replyDownloaderFromResult(
						client,
						ctx,
						sx,
						res,
						'video',
						'Twitter/X via SentinelX',
						downloadAsBuffer,
						maxMediaItems
					)
				})

				addCmd('ytmp4', 'Download video YouTube MP4 via SentinelX', '!ytmp4 <url>', async ctx => {
					const target = ctx.argText.trim()
					if (!target) {
						await ctx.reply('Gunakan: !ytmp4 <url>')
						return
					}

					const res = await sx.downloader.ytmp4(target)
					await replyDownloaderFromResult(
						client,
						ctx,
						sx,
						res,
						'video',
						'YouTube MP4 via SentinelX',
						downloadAsBuffer,
						maxMediaItems
					)
				})
			}

			if (enabled.has('ai')) {
				addCmd('sxai', 'Tanya AI via SentinelX', '!sxai <pertanyaan>', async ctx => {
					const prompt = ctx.argText.trim()
					if (!prompt) {
						await ctx.reply('Gunakan: !sxai <pertanyaan>')
						return
					}

					const res = await sx.ai.chat(prompt)
					await ctx.reply(extractTextReply(res.data) || 'AI tidak mengembalikan jawaban.')
				})

				addCmd(
					'editimg',
					'Edit foto berbasis prompt AI lokal (19 gaya, bokeh, rembg, HD, crop) via SentinelX',
					'Reply/kirim foto dengan !editimg <prompt>',
					async ctx => {
						const prompt = ctx.argText.trim()
						if (!prompt) {
							await ctx.reply('Gunakan: Reply/kirim foto dengan !editimg <prompt>')
							return
						}

						const buf = await getInputMediaBuffer(ctx)
						if (!buf) {
							await ctx.reply('Kirim atau reply gambar dengan perintah !editimg <prompt>')
							return
						}

						const res = await sx.ai.editImage(buf, prompt)
						const summary =
							(isRecord(res.data) && (asNonEmptyString(res.data.summary) ?? asNonEmptyString(res.data.ringkasan))) ||
							'Edit AI oleh SentinelX'
						await replyMediaFromResult(client, ctx, sx, res, 'image', summary, downloadAsBuffer)
					}
				)
			}

			if (enabled.has('info')) {
				addCmd('gempa', 'Info gempa terbaru BMKG via SentinelX', '!gempa', async ctx => {
					const res = await sx.info.autoGempa()
					await ctx.reply(formatCompactJson(res.data))
				})

				addCmd('kbbi', 'Cari definisi kata KBBI via SentinelX', '!kbbi <kata>', async ctx => {
					const word = ctx.argText.trim()
					if (!word) {
						await ctx.reply('Gunakan: !kbbi <kata>')
						return
					}

					const res = await sx.info.kbbi(word)
					await ctx.reply(formatCompactJson(res.data))
				})
			}

			if (enabled.has('islami')) {
				addCmd('jadwalsholat', 'Jadwal sholat harian via SentinelX', '!jadwalsholat <kota>', async ctx => {
					const city = ctx.argText.trim()
					if (!city) {
						await ctx.reply('Gunakan: !jadwalsholat <kota>')
						return
					}

					const res = await sx.islami.jadwalSholat(city)
					await ctx.reply(formatCompactJson(res.data))
				})

				addCmd('doa', 'Doa harian acak via SentinelX', '!doa', async ctx => {
					const res = await sx.islami.doaRandom()
					await ctx.reply(formatCompactJson(res.data))
				})
			}

			if (enabled.has('games')) {
				addCmd('caklontong', 'Main tebak-tebakan Cak Lontong via SentinelX', '!caklontong', async ctx => {
					const res = await sx.games.play('caklontong')
					const q = extractGameQuestion(res)
					await options.onGameQuestion?.(ctx, 'caklontong', q)
					await ctx.reply(formatGamePrompt('Cak Lontong', q, showGameAnswer) ?? formatCompactJson(res.data))
				})

				addCmd('tebakkata', 'Main Tebak Kata via SentinelX', '!tebakkata', async ctx => {
					const res = await sx.games.play('tebakkata')
					const q = extractGameQuestion(res)
					await options.onGameQuestion?.(ctx, 'tebakkata', q)
					await ctx.reply(formatGamePrompt('Tebak Kata', q, showGameAnswer) ?? formatCompactJson(res.data))
				})

				addCmd('tebakgambar', 'Main Tebak Gambar via SentinelX', '!tebakgambar', async ctx => {
					const res = await sx.games.play('tebakgambar')
					const q = extractGameQuestion(res)
					await options.onGameQuestion?.(ctx, 'tebakgambar', q)
					const caption = formatGamePrompt('Tebak Gambar', q, showGameAnswer) ?? '*Tebak Gambar*'
					await replyMediaFromResult(client, ctx, sx, res, 'image', caption, downloadAsBuffer)
				})

				addCmd('tebakbendera', 'Main Tebak Bendera via SentinelX', '!tebakbendera', async ctx => {
					const res = await sx.games.play('tebakbendera')
					const q = extractGameQuestion(res)
					await options.onGameQuestion?.(ctx, 'tebakbendera', q)
					const caption = formatGamePrompt('Tebak Bendera', q, showGameAnswer) ?? '*Tebak Bendera*'
					await replyMediaFromResult(client, ctx, sx, res, 'image', caption, downloadAsBuffer)
				})

				addCmd('tebaklagu', 'Main Tebak Lagu (audio preview Apple iTunes) via SentinelX', '!tebaklagu', async ctx => {
					const res = await sx.games.play('tebaklagu')
					const q = extractGameQuestion(res)
					await options.onGameQuestion?.(ctx, 'tebaklagu', q)
					await replyMediaFromResult(client, ctx, sx, res, 'audio', undefined, downloadAsBuffer)
					if (res.url) {
						const prompt = formatGamePrompt('Tebak Lagu', q, showGameAnswer)
						if (prompt) {
							await ctx.reply(prompt)
						}
					}
				})

				addCmd(
					'tebakkabupaten',
					'Main Tebak Kabupaten/Kota Indonesia (lambang resmi) via SentinelX',
					'!tebakkabupaten',
					async ctx => {
						const res = await sx.games.play('tebakkabupaten')
						const q = extractGameQuestion(res)
						await options.onGameQuestion?.(ctx, 'tebakkabupaten', q)
						const caption = formatGamePrompt('Tebak Kabupaten', q, showGameAnswer) ?? '*Tebak Kabupaten*'
						await replyMediaFromResult(client, ctx, sx, res, 'image', caption, downloadAsBuffer)
					}
				)
			}

			return () => {
				for (const name of registered) {
					client.router?.removeCommand(name)
				}
			}
		}
	}
}

export type SentinelXMcpSender = (
	jid: string,
	content: AnyMessageContent,
	options?: MiscMessageGenerationOptions
) => Promise<WAMessage | undefined>

/**
 * Registers opt-in SentinelX Tools MCP JSON-RPC tools (`wacore_sentinelx_quota`,
 * `wacore_sentinelx_list_tools`, `wacore_sentinelx_invoke`) on a `WiersectMcpServer`.
 */
export const registerSentinelXMcpTools = (
	mcpServer: WiersectMcpServer,
	sx: WiersectSentinelXClient,
	sendMessage?: SentinelXMcpSender
): void => {
	mcpServer.registerTool(
		{
			name: 'wacore_sentinelx_quota',
			description: 'Checks remaining SentinelX Tools API quota and account profile.',
			inputSchema: {
				type: 'object',
				properties: {
					useAccountApi: {
						type: 'boolean',
						description: 'Use /api/account/v1/quota when accountKey (sxa_...) is configured'
					}
				}
			}
		},
		async args => {
			if (args.useAccountApi && sx.hasAccountKey) {
				return (await sx.account.getQuota()).data
			}

			return (await sx.getMe()).data
		}
	)

	mcpServer.registerTool(
		{
			name: 'wacore_sentinelx_list_tools',
			description: 'Lists available SentinelX Tools REST endpoints and quota costs.',
			inputSchema: {
				type: 'object',
				properties: {
					category: { type: 'string', description: 'Optional category filter (e.g. maker, downloader, ai, tools)' }
				}
			}
		},
		async args => {
			const res = await sx.listTools()
			const category = asNonEmptyString(args.category)?.toLowerCase()
			if (!category) {
				return res.data
			}

			if (Array.isArray(res.data)) {
				return res.data.filter(item => isRecord(item) && String(item.category ?? '').toLowerCase() === category)
			}

			if (isRecord(res.data)) {
				const matchKey = Object.keys(res.data).find(k => k.toLowerCase() === category)
				return matchKey ? { [matchKey]: res.data[matchKey] } : {}
			}

			return res.data
		}
	)

	mcpServer.registerTool(
		{
			name: 'wacore_sentinelx_invoke',
			description:
				'Invokes any SentinelX Tools endpoint (with automatic async 202 polling) and optionally forwards the result to a WhatsApp JID.',
			inputSchema: {
				type: 'object',
				properties: {
					method: { type: 'string', enum: ['GET', 'POST'], description: 'HTTP method (default: GET)' },
					path: {
						type: 'string',
						description: 'Tool path relative to /api/v1 (e.g. maker/brat, information/autogempa)'
					},
					params: { type: 'object', description: 'Query or JSON body parameters' },
					sendToJid: { type: 'string', description: 'Optional WhatsApp JID to forward the resulting text or media to' }
				},
				required: ['path']
			}
		},
		async args => {
			const method = args.method === 'POST' ? 'POST' : 'GET'
			const path = asNonEmptyString(args.path)
			if (!path) {
				throw new Error('Field "path" is required')
			}

			const params = isRecord(args.params) ? args.params : undefined
			const res = await sx.invoke(method, path, params)

			const sendToJid = asNonEmptyString(args.sendToJid)
			let sentId: string | null = null
			if (sendToJid && sendMessage) {
				let content: AnyMessageContent
				if (res.url) {
					let mediaSource: Buffer | { url: string } = { url: res.url }
					let effectiveMime = res.mime
					let isSameOrigin = false
					try {
						isSameOrigin = new URL(res.url).origin === new URL(sx.origin).origin
					} catch {
						isSameOrigin = false
					}

					if (isSameOrigin) {
						const dl = await sx.downloadResult(res.url)
						mediaSource = dl.buffer
						effectiveMime = effectiveMime ?? dl.mimeType
					}

					content = effectiveMime?.startsWith('video/')
						? { video: mediaSource }
						: effectiveMime?.startsWith('audio/')
							? { audio: mediaSource, mimetype: effectiveMime }
							: { image: mediaSource }
				} else {
					content = { text: extractTextReply(res.data) || formatCompactJson(res.data) }
				}

				const sent = await sendMessage(sendToJid, content)
				sentId = sent?.key?.id ?? null
			}

			return {
				ok: true,
				url: res.url ?? null,
				mime: res.mime ?? null,
				data: res.data,
				sentMessageId: sentId
			}
		}
	)
}
