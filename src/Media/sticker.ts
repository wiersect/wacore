import { Boom } from '@hapi/boom'
import { promises as fs } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { AnyMessageContent, MiscMessageGenerationOptions, WAMessage } from '../Types'

export type StickerMetadata = {
	packId?: string
	packName?: string
	packPublisher?: string
	emojis?: string[]
	androidAppStoreLink?: string
	iosAppStoreLink?: string
	isAvatarSticker?: boolean
	categories?: string[]
}

export type StickerConversionOptions = StickerMetadata & {
	/** Crop to fill 512x512 (`cover`) instead of letterboxing with transparent padding (`contain`) */
	crop?: boolean
	/** Output WebP quality when converting raster images with `sharp` (1-100, default: 80) */
	quality?: number
	/** Target sticker canvas size in pixels (default: 512) */
	size?: number
}

export type StickerCapableSocket = {
	sendMessage: (
		jid: string,
		content: AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
}

type RiffChunk = {
	id: string
	data: Buffer
}

const TIFF_WHATSAPP_HEADER = Buffer.from([
	0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16,
	0x00, 0x00, 0x00
])

const EXIF_APP1_PREFIX = Buffer.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00])

/**
 * Checks whether a buffer starts with valid RIFF/WEBP magic bytes.
 */
export const isWebpBuffer = (buf: Buffer): boolean => {
	return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP'
}

const parseRiffChunks = (webpBuffer: Buffer): RiffChunk[] => {
	if (!isWebpBuffer(webpBuffer)) {
		throw new Boom('Invalid WebP buffer: missing RIFF/WEBP header', { statusCode: 400 })
	}

	const chunks: RiffChunk[] = []
	let offset = 12
	while (offset + 8 <= webpBuffer.length) {
		const id = webpBuffer.toString('ascii', offset, offset + 4)
		const size = webpBuffer.readUInt32LE(offset + 4)
		const dataStart = offset + 8
		const dataEnd = dataStart + size
		if (dataEnd > webpBuffer.length) {
			break
		}

		chunks.push({
			id,
			data: webpBuffer.subarray(dataStart, dataEnd)
		})

		offset = dataEnd + (size % 2 === 1 ? 1 : 0)
	}

	return chunks
}

const encodeRiffWebp = (chunks: RiffChunk[]): Buffer => {
	const parts: Buffer[] = []
	let payloadBytes = 4 // 'WEBP'

	for (const chunk of chunks) {
		const header = Buffer.alloc(8)
		header.write(chunk.id.slice(0, 4).padEnd(4, ' '), 0, 4, 'ascii')
		header.writeUInt32LE(chunk.data.length, 4)
		parts.push(header, chunk.data)
		payloadBytes += 8 + chunk.data.length
		if (chunk.data.length % 2 === 1) {
			parts.push(Buffer.from([0x00]))
			payloadBytes += 1
		}
	}

	const riffHeader = Buffer.alloc(12)
	riffHeader.write('RIFF', 0, 4, 'ascii')
	riffHeader.writeUInt32LE(payloadBytes, 4)
	riffHeader.write('WEBP', 8, 4, 'ascii')
	return Buffer.concat([riffHeader, ...parts])
}

const extractCanvasDimensions = (chunks: RiffChunk[]): { width: number; height: number } => {
	const vp8 = chunks.find(c => c.id === 'VP8 ')
	if (vp8 && vp8.data.length >= 10 && vp8.data[3] === 0x9d && vp8.data[4] === 0x01 && vp8.data[5] === 0x2a) {
		const width = vp8.data.readUInt16LE(6) & 0x3fff
		const height = vp8.data.readUInt16LE(8) & 0x3fff
		if (width > 0 && height > 0) {
			return { width, height }
		}
	}

	const vp8l = chunks.find(c => c.id === 'VP8L')
	if (vp8l && vp8l.data.length >= 5 && vp8l.data[0] === 0x2f) {
		const bits = vp8l.data.readUInt32LE(1)
		const width = (bits & 0x3fff) + 1
		const height = ((bits >>> 14) & 0x3fff) + 1
		if (width > 0 && height > 0) {
			return { width, height }
		}
	}

	return { width: 512, height: 512 }
}

/**
 * Returns true if the WebP container carries animation chunks (`ANIM`) or VP8X animation flag (`0x02`).
 */
export const isAnimatedWebp = (webpBuffer: Buffer): boolean => {
	if (!isWebpBuffer(webpBuffer)) {
		return false
	}

	const chunks = parseRiffChunks(webpBuffer)
	if (chunks.some(c => c.id === 'ANIM')) {
		return true
	}

	const vp8x = chunks.find(c => c.id === 'VP8X')
	return Boolean(vp8x && vp8x.data.length >= 1 && ((vp8x.data[0] ?? 0) & 0x02) !== 0)
}

/**
 * Encodes WhatsApp sticker pack metadata into a TIFF/EXIF payload ready for a WebP `EXIF` chunk.
 */
export const buildWhatsAppExifBuffer = (meta: StickerMetadata = {}): Buffer => {
	const jsonPayload: Record<string, unknown> = {
		'sticker-pack-id': meta.packId ?? 'com.wiersect.wacore',
		'sticker-pack-name': meta.packName ?? 'Wiersect Pack',
		'sticker-pack-publisher': meta.packPublisher ?? '@wiersect/wacore',
		emojis: meta.emojis ?? meta.categories ?? [],
		'is-avatar-sticker': meta.isAvatarSticker ? 1 : 0,
		...(meta.androidAppStoreLink ? { 'android-app-store-link': meta.androidAppStoreLink } : {}),
		...(meta.iosAppStoreLink ? { 'ios-app-store-link': meta.iosAppStoreLink } : {})
	}

	const jsonBuffer = Buffer.from(JSON.stringify(jsonPayload), 'utf8')
	const header = Buffer.from(TIFF_WHATSAPP_HEADER)
	header.writeUInt32LE(jsonBuffer.length, 14)
	return Buffer.concat([header, jsonBuffer])
}

/**
 * Decodes WhatsApp sticker JSON metadata from a raw `EXIF` chunk payload.
 */
export const parseWhatsAppExifBuffer = (exifPayload: Buffer): Record<string, unknown> | undefined => {
	let buf = exifPayload
	if (buf.length >= 6 && buf.subarray(0, 6).equals(EXIF_APP1_PREFIX)) {
		buf = buf.subarray(6)
	}

	if (buf.length < 22) {
		return undefined
	}

	// Verify little-endian TIFF header ('II*\0') and WhatsApp EXIF tag 0x5741 ('AW')
	if (
		buf[0] !== 0x49 ||
		buf[1] !== 0x49 ||
		buf[2] !== 0x2a ||
		buf[3] !== 0x00 ||
		buf[10] !== 0x41 ||
		buf[11] !== 0x57
	) {
		return undefined
	}

	const jsonLength = buf.readUInt32LE(14)
	const dataOffset = buf.readUInt32LE(18)
	if (dataOffset + jsonLength > buf.length) {
		return undefined
	}

	try {
		return JSON.parse(buf.subarray(dataOffset, dataOffset + jsonLength).toString('utf8')) as Record<string, unknown>
	} catch {
		return undefined
	}
}

/**
 * Injects or replaces WhatsApp sticker EXIF metadata inside a WebP buffer using pure RIFF chunk manipulation
 * (zero native dependencies). Automatically synthesizes a valid `VP8X` chunk when absent.
 */
export const injectStickerExif = (webpBuffer: Buffer, meta: StickerMetadata = {}): Buffer => {
	const existingChunks = parseRiffChunks(webpBuffer).filter(c => c.id !== 'EXIF')
	const exifPayload = buildWhatsAppExifBuffer(meta)

	const vp8xIndex = existingChunks.findIndex(c => c.id === 'VP8X')
	let finalChunks: RiffChunk[]

	if (vp8xIndex >= 0 && existingChunks[vp8xIndex]!.data.length >= 10) {
		const updatedVp8x = Buffer.from(existingChunks[vp8xIndex]!.data)
		updatedVp8x[0] = (updatedVp8x[0] ?? 0) | 0x08 // set EXIF flag
		finalChunks = existingChunks.map((chunk, idx) => (idx === vp8xIndex ? { id: 'VP8X', data: updatedVp8x } : chunk))
	} else {
		const sanitizedChunks = existingChunks.filter(c => c.id !== 'VP8X')
		const { width, height } = extractCanvasDimensions(sanitizedChunks)
		const vp8l = sanitizedChunks.find(c => c.id === 'VP8L')
		const hasVp8lAlpha = Boolean(vp8l && vp8l.data.length >= 5 && vp8l.data[0] === 0x2f && (vp8l.data[4]! & 0x10) !== 0)
		const hasAlpha = hasVp8lAlpha || sanitizedChunks.some(c => c.id === 'ALPH')
		const hasAnim = sanitizedChunks.some(c => c.id === 'ANIM')
		const vp8xData = Buffer.alloc(10)
		vp8xData[0] = 0x08 | (hasAlpha ? 0x10 : 0) | (hasAnim ? 0x02 : 0)
		vp8xData.writeUIntLE(Math.max(1, width) - 1, 4, 3)
		vp8xData.writeUIntLE(Math.max(1, height) - 1, 7, 3)
		finalChunks = [{ id: 'VP8X', data: vp8xData }, ...sanitizedChunks]
	}

	finalChunks.push({ id: 'EXIF', data: exifPayload })
	return encodeRiffWebp(finalChunks)
}

/**
 * Extracts WhatsApp sticker pack metadata JSON from a WebP buffer, if an `EXIF` chunk is present.
 */
export const extractStickerExif = (webpBuffer: Buffer): Record<string, unknown> | undefined => {
	if (!isWebpBuffer(webpBuffer)) {
		return undefined
	}

	const exifChunk = parseRiffChunks(webpBuffer).find(c => c.id === 'EXIF')
	if (!exifChunk) {
		return undefined
	}

	return parseWhatsAppExifBuffer(exifChunk.data)
}

const hasStickerMetadata = (options?: StickerMetadata): boolean => {
	if (!options) {
		return false
	}

	return Boolean(
		options.packId ||
		options.packName ||
		options.packPublisher ||
		options.emojis?.length ||
		options.categories?.length ||
		options.androidAppStoreLink ||
		options.iosAppStoreLink ||
		options.isAvatarSticker !== undefined
	)
}

const loadStickerInputBuffer = async (input: Buffer | { url: string | URL }): Promise<Buffer> => {
	if (Buffer.isBuffer(input)) {
		return input
	}

	const rawUrl = input.url instanceof URL ? input.url.href : input.url
	if (/^https?:\/\//i.test(rawUrl)) {
		const response = await fetch(rawUrl)
		if (!response.ok) {
			throw new Boom(`Failed to fetch sticker source media (${response.status})`, { statusCode: response.status })
		}

		return Buffer.from(await response.arrayBuffer())
	}

	const localPath = rawUrl.startsWith('file://') ? fileURLToPath(rawUrl) : rawUrl
	return fs.readFile(localPath)
}

/**
 * Prepares a WhatsApp-ready WebP sticker buffer from a WebP or raster image (PNG/JPEG/etc.).
 * Converts non-WebP images to 512x512 WebP via optional `sharp`, then injects WhatsApp EXIF metadata.
 */
export const prepareStickerBuffer = async (
	input: Buffer | { url: string | URL },
	options: StickerConversionOptions = {}
): Promise<Buffer> => {
	let buf = await loadStickerInputBuffer(input)

	if (!isWebpBuffer(buf)) {
		let sharpFn: (typeof import('sharp'))['default']
		try {
			const mod = await import('sharp')
			sharpFn = mod.default
		} catch (error) {
			throw new Boom(
				'Non-WebP image sticker conversion requires `sharp`. Install it (`npm install sharp`) or pass a WebP Buffer directly.',
				{ statusCode: 500, data: error }
			)
		}

		const size = options.size ?? 512
		buf = await sharpFn(buf)
			.resize(size, size, {
				fit: options.crop ? 'cover' : 'contain',
				background: { r: 0, g: 0, b: 0, alpha: 0 }
			})
			.webp({ quality: options.quality ?? 80 })
			.toBuffer()
	}

	if (hasStickerMetadata(options)) {
		buf = injectStickerExif(buf, options)
	}

	return buf
}

/**
 * Converts (if needed), injects WhatsApp EXIF pack metadata, and sends a sticker message.
 */
export const sendStickerMessage = async (
	sock: StickerCapableSocket,
	jid: string,
	input: Buffer | { url: string | URL },
	metadata: StickerConversionOptions = {},
	options: MiscMessageGenerationOptions = {}
): Promise<WAMessage | undefined> => {
	const webpBuffer = await prepareStickerBuffer(input, metadata)
	return sock.sendMessage(
		jid,
		{
			sticker: webpBuffer,
			isAnimated: isAnimatedWebp(webpBuffer)
		},
		options
	)
}
