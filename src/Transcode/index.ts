import { Boom } from '@hapi/boom'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { injectStickerExif, type StickerMetadata } from '../Media/sticker'
import { computePureAudioWaveform } from '../Media/waveform'

const execFileAsync = promisify(execFile)

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'unknown'

export type MediaInspectionResult = {
	mimeType: string
	ext: string
	kind: MediaKind
	byteLength: number
	width?: number
	height?: number
	isAnimated?: boolean
}

const parseJpegDimensions = (buf: Buffer): { width: number; height: number } | undefined => {
	let offset = 2
	while (offset < buf.length) {
		if (buf[offset] !== 0xff) {
			break
		}

		while (offset < buf.length && buf[offset] === 0xff) {
			offset++
		}

		if (offset >= buf.length) {
			break
		}

		const marker = buf[offset]!
		offset++

		if (marker === 0xd9 || marker === 0xda || marker === 0x00) {
			break
		}

		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
			continue
		}

		if (offset + 2 > buf.length) {
			break
		}

		const segmentLen = buf.readUInt16BE(offset)
		if (segmentLen < 2) {
			break
		}

		const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
		if (isSof && segmentLen >= 7 && offset + 7 <= buf.length) {
			return {
				height: buf.readUInt16BE(offset + 3),
				width: buf.readUInt16BE(offset + 5)
			}
		}

		offset += segmentLen
	}

	return undefined
}

const isAnimatedPng = (buf: Buffer): boolean => {
	let offset = 8
	while (offset + 8 <= buf.length) {
		const chunkLen = buf.readUInt32BE(offset)
		const chunkType = buf.toString('ascii', offset + 4, offset + 8)
		if (chunkType === 'acTL') {
			return true
		}

		if (chunkType === 'IDAT' || chunkType === 'IEND') {
			return false
		}

		const nextOffset = offset + 12 + chunkLen
		if (nextOffset <= offset || nextOffset > buf.length) {
			break
		}

		offset = nextOffset
	}

	return false
}

const inspectFtypBox = (buf: Buffer): MediaInspectionResult => {
	const byteLength = buf.length
	const majorBrand = buf.toString('ascii', 8, 12)
	const boxSize = Math.min(byteLength, buf.readUInt32BE(0))
	const compatBrands = new Set<string>()
	for (let off = 16; off + 4 <= boxSize; off += 4) {
		compatBrands.add(buf.toString('ascii', off, off + 4))
	}

	if (
		majorBrand === 'avif' ||
		majorBrand === 'avis' ||
		(majorBrand === 'mif1' && (compatBrands.has('avif') || compatBrands.has('avis')))
	) {
		return { mimeType: 'image/avif', ext: 'avif', kind: 'image', byteLength }
	}

	if (majorBrand === 'heic' || majorBrand === 'heix' || majorBrand === 'mif1') {
		return { mimeType: 'image/heic', ext: 'heic', kind: 'image', byteLength }
	}

	if (majorBrand === 'M4A ') {
		return { mimeType: 'audio/mp4', ext: 'm4a', kind: 'audio', byteLength }
	}

	return { mimeType: 'video/mp4', ext: 'mp4', kind: 'video', byteLength }
}

const isMpegAudioSync = (buf: Buffer): boolean => {
	if (buf.length < 3 || buf[0] !== 0xff || (buf[1]! & 0xe0) !== 0xe0) {
		return false
	}

	const version = (buf[1]! >>> 3) & 0x03
	const layer = (buf[1]! >>> 1) & 0x03
	return version !== 1 && layer !== 0
}

const parseWebpInfo = (buf: Buffer): { width?: number; height?: number; isAnimated: boolean } => {
	let isAnimated = false
	let width: number | undefined
	let height: number | undefined

	let offset = 12
	while (offset + 8 <= buf.length) {
		const chunkId = buf.toString('ascii', offset, offset + 4)
		const chunkSize = buf.readUInt32LE(offset + 4)
		const body = offset + 8

		if (chunkId === 'VP8X' && body + 10 <= buf.length) {
			const flags = buf[body]!
			isAnimated = Boolean(flags & 0x02)
			width = 1 + (buf[body + 4]! | (buf[body + 5]! << 8) | (buf[body + 6]! << 16))
			height = 1 + (buf[body + 7]! | (buf[body + 8]! << 8) | (buf[body + 9]! << 16))
		} else if (chunkId === 'ANIM') {
			isAnimated = true
		} else if (chunkId === 'VP8 ' && width === undefined && body + 10 <= buf.length) {
			width = buf.readUInt16LE(body + 6) & 0x3fff
			height = buf.readUInt16LE(body + 8) & 0x3fff
		} else if (chunkId === 'VP8L' && width === undefined && body + 5 <= buf.length) {
			const bits = buf.readUInt32LE(body + 1)
			width = (bits & 0x3fff) + 1
			height = ((bits >>> 14) & 0x3fff) + 1
		}

		offset = body + chunkSize + (chunkSize % 2)
	}

	return { width, height, isAnimated }
}

/**
 * Pure zero-dependency binary media sniffer & image dimension parser supporting
 * PNG, JPEG, GIF, WebP (including animated `VP8X`/`ANIM`), WAV, Ogg, MP3, MP4, and PDF.
 */
export const inspectMediaBuffer = (input: Buffer | Uint8Array): MediaInspectionResult => {
	const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
	const byteLength = buf.length

	// PNG
	if (byteLength >= 24 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
		return {
			mimeType: 'image/png',
			ext: 'png',
			kind: 'image',
			byteLength,
			width: buf.readUInt32BE(16),
			height: buf.readUInt32BE(20),
			isAnimated: isAnimatedPng(buf)
		}
	}

	// JPEG
	if (byteLength >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		const dims = parseJpegDimensions(buf)
		return {
			mimeType: 'image/jpeg',
			ext: 'jpg',
			kind: 'image',
			byteLength,
			...(dims ?? {}),
			isAnimated: false
		}
	}

	// GIF
	if (byteLength >= 10 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')) {
		return {
			mimeType: 'image/gif',
			ext: 'gif',
			kind: 'image',
			byteLength,
			width: buf.readUInt16LE(6),
			height: buf.readUInt16LE(8),
			isAnimated: true
		}
	}

	// RIFF containers (WebP / WAV)
	if (byteLength >= 12 && buf.toString('ascii', 0, 4) === 'RIFF') {
		const form = buf.toString('ascii', 8, 12)
		if (form === 'WEBP') {
			const info = parseWebpInfo(buf)
			return { mimeType: 'image/webp', ext: 'webp', kind: 'image', byteLength, ...info }
		}

		if (form === 'WAVE') {
			return { mimeType: 'audio/wav', ext: 'wav', kind: 'audio', byteLength }
		}
	}

	// Ogg / Opus
	if (byteLength >= 4 && buf.toString('ascii', 0, 4) === 'OggS') {
		return { mimeType: 'audio/ogg', ext: 'ogg', kind: 'audio', byteLength }
	}

	// MP4 / ISO BMFF (HEIC, AVIF, M4A, MP4)
	if (byteLength >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
		return inspectFtypBox(buf)
	}

	// MP3
	if (byteLength >= 3 && (buf.toString('ascii', 0, 3) === 'ID3' || isMpegAudioSync(buf))) {
		return { mimeType: 'audio/mpeg', ext: 'mp3', kind: 'audio', byteLength }
	}

	// PDF
	if (byteLength >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') {
		return { mimeType: 'application/pdf', ext: 'pdf', kind: 'document', byteLength }
	}

	return { mimeType: 'application/octet-stream', ext: 'bin', kind: 'unknown', byteLength }
}

/**
 * Checks safely whether an `ffmpeg` binary is available on the host system.
 */
export const hasFfmpegBinary = async (ffmpegPath = 'ffmpeg'): Promise<boolean> => {
	try {
		await execFileAsync(ffmpegPath, ['-version'], { timeout: 3_000 })
		return true
	} catch {
		return false
	}
}

export type AnimatedWebpOptions = {
	fps?: number
	durationSec?: number
	crop?: boolean
	quality?: number
	stickerExif?: StickerMetadata
	ffmpegPath?: string
}

/**
 * Safe `execFile`-based FFmpeg pipeline converting MP4/GIF/video buffers into
 * 512x512 animated WhatsApp WebP stickers (with automatic EXIF metadata injection).
 */
export const transcodeToAnimatedWebp = async (input: Buffer, opts: AnimatedWebpOptions = {}): Promise<Buffer> => {
	const ffmpeg = opts.ffmpegPath ?? 'ffmpeg'
	const fps = Math.max(5, Math.min(20, Math.floor(opts.fps ?? 12)))
	const duration = Math.max(1, Math.min(10, opts.durationSec ?? 7))
	const quality = Math.max(10, Math.min(100, Math.floor(opts.quality ?? 65)))

	const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-transcode-'))
	const inFile = join(dir, `in_${randomUUID()}`)
	const outFile = join(dir, `out_${randomUUID()}.webp`)

	const vf = opts.crop
		? `fps=${fps},scale=512:512:force_original_aspect_ratio=increase,crop=512:512`
		: `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000`

	try {
		await fs.writeFile(inFile, input)
		await execFileAsync(
			ffmpeg,
			[
				'-y',
				'-i',
				inFile,
				'-t',
				String(duration),
				'-vf',
				vf,
				'-vcodec',
				'libwebp',
				'-loop',
				'0',
				'-an',
				'-q:v',
				String(quality),
				outFile
			],
			{ timeout: 30_000 }
		)
		const webp = await fs.readFile(outFile)
		return opts.stickerExif ? injectStickerExif(webp, opts.stickerExif) : webp
	} catch (error) {
		throw new Boom(`FFmpeg animated WebP transcode failed: ${error instanceof Error ? error.message : String(error)}`, {
			statusCode: 500
		})
	} finally {
		await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
	}
}

/**
 * Safe `execFile`-based FFmpeg pipeline converting any audio buffer into WhatsApp-native
 * `audio/ogg; codecs=opus` PTT voice notes plus a 64-bar pure-JS waveform.
 */
export const transcodeToOpusPtt = async (
	input: Buffer,
	opts: { bitrateKbps?: number; ffmpegPath?: string } = {}
): Promise<{ audio: Buffer; waveform: Uint8Array; mimetype: string }> => {
	const ffmpeg = opts.ffmpegPath ?? 'ffmpeg'
	const bitrate = Math.max(16, Math.min(128, Math.floor(opts.bitrateKbps ?? 48)))

	const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-ptt-'))
	const inFile = join(dir, `in_${randomUUID()}`)
	const outFile = join(dir, `out_${randomUUID()}.ogg`)

	try {
		await fs.writeFile(inFile, input)
		await execFileAsync(
			ffmpeg,
			['-y', '-i', inFile, '-vn', '-c:a', 'libopus', '-b:a', `${bitrate}k`, '-ac', '1', '-ar', '48000', outFile],
			{ timeout: 30_000 }
		)
		const audio = await fs.readFile(outFile)
		return {
			audio,
			waveform: computePureAudioWaveform(audio),
			mimetype: 'audio/ogg; codecs=opus'
		}
	} catch (error) {
		throw new Boom(`FFmpeg Opus PTT transcode failed: ${error instanceof Error ? error.message : String(error)}`, {
			statusCode: 500
		})
	} finally {
		await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
	}
}
