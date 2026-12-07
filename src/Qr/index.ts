import { Boom } from '@hapi/boom'
import { deflateSync } from 'node:zlib'

export type QrMatrix = {
	version: number
	size: number
	modules: Uint8Array[]
	isDark: (row: number, col: number) => boolean
}

export type QrTerminalOptions = {
	margin?: number
	invert?: boolean
}

export type QrSvgOptions = {
	scale?: number
	margin?: number
	darkColor?: string
	lightColor?: string
}

export type QrPngOptions = {
	scale?: number
	margin?: number
}

type QrVersionSpec = {
	version: number
	size: number
	align: number[]
	eccPerBlock: number
	g1Blocks: number
	g1Data: number
	g2Blocks: number
	g2Data: number
}

/** ISO/IEC 18004 ECC Level L block specifications for Versions 1..12 (up to 367 UTF-8 bytes) */
const QR_VERSIONS_L: QrVersionSpec[] = [
	{ version: 1, size: 21, align: [], eccPerBlock: 7, g1Blocks: 1, g1Data: 19, g2Blocks: 0, g2Data: 0 },
	{ version: 2, size: 25, align: [6, 18], eccPerBlock: 10, g1Blocks: 1, g1Data: 34, g2Blocks: 0, g2Data: 0 },
	{ version: 3, size: 29, align: [6, 22], eccPerBlock: 15, g1Blocks: 1, g1Data: 55, g2Blocks: 0, g2Data: 0 },
	{ version: 4, size: 33, align: [6, 26], eccPerBlock: 20, g1Blocks: 1, g1Data: 80, g2Blocks: 0, g2Data: 0 },
	{ version: 5, size: 37, align: [6, 30], eccPerBlock: 26, g1Blocks: 1, g1Data: 108, g2Blocks: 0, g2Data: 0 },
	{ version: 6, size: 41, align: [6, 34], eccPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 0, g2Data: 0 },
	{ version: 7, size: 45, align: [6, 22, 38], eccPerBlock: 20, g1Blocks: 2, g1Data: 78, g2Blocks: 0, g2Data: 0 },
	{ version: 8, size: 49, align: [6, 24, 42], eccPerBlock: 24, g1Blocks: 2, g1Data: 97, g2Blocks: 0, g2Data: 0 },
	{ version: 9, size: 53, align: [6, 26, 46], eccPerBlock: 30, g1Blocks: 2, g1Data: 116, g2Blocks: 0, g2Data: 0 },
	{ version: 10, size: 57, align: [6, 28, 50], eccPerBlock: 18, g1Blocks: 2, g1Data: 68, g2Blocks: 2, g2Data: 69 },
	{ version: 11, size: 61, align: [6, 30, 54], eccPerBlock: 20, g1Blocks: 4, g1Data: 81, g2Blocks: 0, g2Data: 0 },
	{ version: 12, size: 65, align: [6, 32, 58], eccPerBlock: 24, g1Blocks: 2, g1Data: 92, g2Blocks: 2, g2Data: 93 }
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
	let x = 1
	for (let i = 0; i < 255; i++) {
		GF_EXP[i] = x
		GF_LOG[x] = i
		x <<= 1
		if (x & 0x100) {
			x ^= 0x11d
		}
	}

	for (let i = 255; i < 512; i++) {
		GF_EXP[i] = GF_EXP[i - 255]!
	}
}

const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!)

const rsGeneratorPoly = (degree: number): Uint8Array => {
	let poly = new Uint8Array([1])
	for (let i = 0; i < degree; i++) {
		const next = new Uint8Array(poly.length + 1)
		const factor = GF_EXP[i]!
		for (let j = 0; j < poly.length; j++) {
			next[j] = next[j]! ^ poly[j]!
			next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor)
		}

		poly = next
	}

	return poly
}

const rsComputeEcc = (data: Uint8Array, eccLen: number): Uint8Array => {
	const gen = rsGeneratorPoly(eccLen)
	const rem = new Uint8Array(eccLen)
	for (const byte of data) {
		const lead = byte ^ rem[0]!
		for (let i = 0; i < eccLen - 1; i++) {
			rem[i] = rem[i + 1]! ^ gfMul(gen[i + 1]!, lead)
		}

		rem[eccLen - 1] = gfMul(gen[eccLen]!, lead)
	}

	return rem
}

const selectVersion = (byteLen: number): QrVersionSpec => {
	for (const spec of QR_VERSIONS_L) {
		const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
		const countBits = spec.version <= 9 ? 8 : 16
		const overheadBytes = Math.ceil((4 + countBits) / 8)
		if (byteLen + overheadBytes <= totalData) {
			return spec
		}
	}

	throw new Boom(`QR payload too large (${byteLen} bytes; max supported is 367 bytes)`, { statusCode: 400 })
}

const buildBitCodewords = (bytes: Uint8Array, spec: QrVersionSpec): Uint8Array => {
	const totalDataBytes = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
	const bits: number[] = []
	const pushBits = (val: number, len: number) => {
		for (let i = len - 1; i >= 0; i--) {
			bits.push((val >>> i) & 1)
		}
	}

	// Byte mode (0100) + character count
	pushBits(0b0100, 4)
	pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
	for (const b of bytes) {
		pushBits(b, 8)
	}

	const maxBits = totalDataBytes * 8
	const terminator = Math.min(4, maxBits - bits.length)
	pushBits(0, terminator)
	while (bits.length % 8 !== 0) {
		bits.push(0)
	}

	const data = new Uint8Array(totalDataBytes)
	let outIdx = 0
	for (let i = 0; i < bits.length; i += 8) {
		let byte = 0
		for (let b = 0; b < 8; b++) {
			byte = (byte << 1) | bits[i + b]!
		}

		data[outIdx++] = byte
	}

	let padToggle = 0
	while (outIdx < totalDataBytes) {
		data[outIdx++] = padToggle % 2 === 0 ? 0xec : 0x11
		padToggle++
	}

	const dataBlocks: Uint8Array[] = []
	const eccBlocks: Uint8Array[] = []
	let offset = 0

	for (let i = 0; i < spec.g1Blocks; i++) {
		const slice = data.subarray(offset, offset + spec.g1Data)
		offset += spec.g1Data
		dataBlocks.push(slice)
		eccBlocks.push(rsComputeEcc(slice, spec.eccPerBlock))
	}

	for (let i = 0; i < spec.g2Blocks; i++) {
		const slice = data.subarray(offset, offset + spec.g2Data)
		offset += spec.g2Data
		dataBlocks.push(slice)
		eccBlocks.push(rsComputeEcc(slice, spec.eccPerBlock))
	}

	const maxDataLen = Math.max(spec.g1Data, spec.g2Data)
	const totalOut = totalDataBytes + (spec.g1Blocks + spec.g2Blocks) * spec.eccPerBlock
	const interleaved = new Uint8Array(totalOut)
	let cursor = 0

	for (let i = 0; i < maxDataLen; i++) {
		for (const blk of dataBlocks) {
			if (i < blk.length) {
				interleaved[cursor++] = blk[i]!
			}
		}
	}

	for (let i = 0; i < spec.eccPerBlock; i++) {
		for (const ecc of eccBlocks) {
			interleaved[cursor++] = ecc[i]!
		}
	}

	return interleaved
}

const drawFinder = (grid: Uint8Array[], fnMask: Uint8Array[], top: number, left: number, size: number): void => {
	for (let dr = -1; dr <= 7; dr++) {
		const r = top + dr
		if (r < 0 || r >= size) {
			continue
		}

		for (let dc = -1; dc <= 7; dc++) {
			const c = left + dc
			if (c < 0 || c >= size) {
				continue
			}

			const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
			const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
			const inner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
			grid[r]![c] = inOuter && (border || inner) ? 1 : 0
			fnMask[r]![c] = 1
		}
	}
}

const drawAlignment = (grid: Uint8Array[], fnMask: Uint8Array[], centerR: number, centerC: number): void => {
	for (let dr = -2; dr <= 2; dr++) {
		for (let dc = -2; dc <= 2; dc++) {
			const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
			grid[centerR + dr]![centerC + dc] = dark ? 1 : 0
			fnMask[centerR + dr]![centerC + dc] = 1
		}
	}
}

const computeFormatBits = (maskId: number): number => {
	// ECC Level L = 01
	const data = (0b01 << 3) | maskId
	let rem = data << 10
	for (let i = 4; i >= 0; i--) {
		if (rem & (1 << (i + 10))) {
			rem ^= 0x537 << i
		}
	}

	return ((data << 10) | rem) ^ 0x5412
}

const computeVersionBits = (version: number): number => {
	let rem = version << 12
	for (let i = 5; i >= 0; i--) {
		if (rem & (1 << (i + 12))) {
			rem ^= 0x1f25 << i
		}
	}

	return (version << 12) | rem
}

const drawFormatInfo = (grid: Uint8Array[], fnMask: Uint8Array[], size: number, maskId: number): void => {
	const bits = computeFormatBits(maskId)
	const coordsA: [number, number][] = [
		[0, 8],
		[1, 8],
		[2, 8],
		[3, 8],
		[4, 8],
		[5, 8],
		[7, 8],
		[8, 8],
		[8, 7],
		[8, 5],
		[8, 4],
		[8, 3],
		[8, 2],
		[8, 1],
		[8, 0]
	]
	for (let i = 0; i < 15; i++) {
		const bit = (bits >>> i) & 1
		const [r1, c1] = coordsA[i]!
		grid[r1]![c1] = bit
		fnMask[r1]![c1] = 1

		const r2 = i < 8 ? 8 : size - 15 + i
		const c2 = i < 8 ? size - 1 - i : 8
		grid[r2]![c2] = bit
		fnMask[r2]![c2] = 1
	}
}

const drawVersionInfo = (grid: Uint8Array[], fnMask: Uint8Array[], size: number, version: number): void => {
	if (version < 7) {
		return
	}

	const bits = computeVersionBits(version)
	for (let i = 0; i < 18; i++) {
		const bit = (bits >>> i) & 1
		const a = Math.floor(i / 3)
		const b = size - 11 + (i % 3)
		grid[a]![b] = bit
		fnMask[a]![b] = 1
		grid[b]![a] = bit
		fnMask[b]![a] = 1
	}
}

const maskCondition = (maskId: number, r: number, c: number): boolean => {
	switch (maskId) {
		case 0:
			return (r + c) % 2 === 0
		case 1:
			return r % 2 === 0
		case 2:
			return c % 3 === 0
		case 3:
			return (r + c) % 3 === 0
		case 4:
			return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
		case 5:
			return ((r * c) % 2) + ((r * c) % 3) === 0
		case 6:
			return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
		default:
			return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
	}
}

const scoreMatrixPenalty = (grid: Uint8Array[], size: number): number => {
	let penalty = 0
	let darkCount = 0
	for (let r = 0; r < size; r++) {
		let rowRun = 1
		let colRun = 1
		for (let c = 0; c < size; c++) {
			if (grid[r]![c]) {
				darkCount++
			}

			if (c > 0) {
				rowRun = grid[r]![c] === grid[r]![c - 1] ? rowRun + 1 : 1
				if (rowRun === 5) {
					penalty += 3
				} else if (rowRun > 5) {
					penalty += 1
				}

				colRun = grid[c]![r] === grid[c - 1]![r] ? colRun + 1 : 1
				if (colRun === 5) {
					penalty += 3
				} else if (colRun > 5) {
					penalty += 1
				}
			}

			if (r > 0 && c > 0) {
				const v = grid[r]![c]!
				if (v === grid[r - 1]![c] && v === grid[r]![c - 1] && v === grid[r - 1]![c - 1]) {
					penalty += 3
				}
			}
		}
	}

	const ratioDiff = Math.abs((darkCount * 100) / (size * size) - 50)
	return penalty + Math.floor(ratioDiff / 5) * 10
}

const placeCodewords = (grid: Uint8Array[], fnMask: Uint8Array[], codewords: Uint8Array, size: number): void => {
	let bitIdx = 0
	const totalBits = codewords.length * 8
	let upward = true

	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) {
			right = 5
		}

		for (let step = 0; step < size; step++) {
			const r = upward ? size - 1 - step : step
			for (let colOff = 0; colOff < 2; colOff++) {
				const c = right - colOff
				if (fnMask[r]![c]) {
					continue
				}

				const bit = bitIdx < totalBits ? (codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1 : 0
				grid[r]![c] = bit
				bitIdx++
			}
		}

		upward = !upward
	}
}

/**
 * Pure zero-dependency ISO/IEC 18004 QR Code matrix encoder (Byte mode, ECC L, Versions 1..12).
 */
export const encodeQrMatrix = (text: string): QrMatrix => {
	const bytes = Buffer.from(text, 'utf8')
	const spec = selectVersion(bytes.length)
	const { size, version } = spec
	const codewords = buildBitCodewords(bytes, spec)

	const baseGrid = Array.from({ length: size }, () => new Uint8Array(size))
	const fnMask = Array.from({ length: size }, () => new Uint8Array(size))

	drawFinder(baseGrid, fnMask, 0, 0, size)
	drawFinder(baseGrid, fnMask, 0, size - 7, size)
	drawFinder(baseGrid, fnMask, size - 7, 0, size)

	for (let i = 8; i < size - 8; i++) {
		baseGrid[6]![i] = i % 2 === 0 ? 1 : 0
		fnMask[6]![i] = 1
		baseGrid[i]![6] = i % 2 === 0 ? 1 : 0
		fnMask[i]![6] = 1
	}

	baseGrid[4 * version + 9]![8] = 1
	fnMask[4 * version + 9]![8] = 1

	for (const r of spec.align) {
		for (const c of spec.align) {
			const nearFinder = (r < 9 && c < 9) || (r < 9 && c > size - 10) || (r > size - 10 && c < 9)
			if (!nearFinder) {
				drawAlignment(baseGrid, fnMask, r, c)
			}
		}
	}

	drawFormatInfo(baseGrid, fnMask, size, 0)
	drawVersionInfo(baseGrid, fnMask, size, version)
	placeCodewords(baseGrid, fnMask, codewords, size)

	let bestMask = 0
	let bestScore = Number.POSITIVE_INFINITY
	let bestGrid = baseGrid

	for (let maskId = 0; maskId < 8; maskId++) {
		const candidate = baseGrid.map((row, r) => {
			const copy = new Uint8Array(row)
			for (let c = 0; c < size; c++) {
				if (!fnMask[r]![c] && maskCondition(maskId, r, c)) {
					copy[c] = copy[c]! ^ 1
				}
			}

			return copy
		})
		drawFormatInfo(candidate, fnMask, size, maskId)
		const score = scoreMatrixPenalty(candidate, size)
		if (score < bestScore) {
			bestScore = score
			bestMask = maskId
			bestGrid = candidate
		}
	}

	void bestMask
	return {
		version,
		size,
		modules: bestGrid,
		isDark: (r, c) => Boolean(bestGrid[r]?.[c])
	}
}

/**
 * Renders a compact, crisp half-block Unicode QR code directly for terminal output with zero dependencies.
 */
export const renderQrTerminal = (text: string, opts: QrTerminalOptions = {}): string => {
	const qr = encodeQrMatrix(text)
	const margin = Math.max(0, Math.floor(opts.margin ?? 2))
	const invert = Boolean(opts.invert)
	const total = qr.size + margin * 2

	const sample = (r: number, c: number): boolean => {
		const mr = r - margin
		const mc = c - margin
		const dark = mr >= 0 && mr < qr.size && mc >= 0 && mc < qr.size ? qr.isDark(mr, mc) : false
		return invert ? !dark : dark
	}

	const lines: string[] = []
	for (let r = 0; r < total; r += 2) {
		let line = ''
		for (let c = 0; c < total; c++) {
			const top = sample(r, c)
			const bottom = r + 1 < total ? sample(r + 1, c) : false
			line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' '
		}

		lines.push(line)
	}

	return lines.join('\n')
}

const escapeXmlAttr = (value: string): string =>
	value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Renders a crisp vector SVG QR code string ready for web dashboards or `GET /qr.svg`.
 */
export const renderQrSvg = (text: string, opts: QrSvgOptions = {}): string => {
	const qr = encodeQrMatrix(text)
	const scale = Math.max(1, Math.floor(opts.scale ?? 6))
	const margin = Math.max(0, Math.floor(opts.margin ?? 4))
	const darkColor = escapeXmlAttr(opts.darkColor ?? '#000000')
	const lightColor = escapeXmlAttr(opts.lightColor ?? '#ffffff')
	const dim = (qr.size + margin * 2) * scale

	const rects: string[] = []
	for (let r = 0; r < qr.size; r++) {
		for (let c = 0; c < qr.size; c++) {
			if (qr.isDark(r, c)) {
				rects.push(`M${(c + margin) * scale},${(r + margin) * scale}h${scale}v${scale}h-${scale}z`)
			}
		}
	}

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="${lightColor}"/><path d="${rects.join('')}" fill="${darkColor}"/></svg>`
}

const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
	let c = i
	for (let k = 0; k < 8; k++) {
		c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	}

	CRC32_TABLE[i] = c >>> 0
}

const crc32 = (buf: Buffer): number => {
	let c = 0xffffffff
	for (let i = 0; i < buf.length; i++) {
		c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
	}

	return (c ^ 0xffffffff) >>> 0
}

const pngChunk = (type: string, data: Buffer): Buffer => {
	const typeBuf = Buffer.from(type, 'ascii')
	const lenBuf = Buffer.alloc(4)
	lenBuf.writeUInt32BE(data.length, 0)
	const crcBuf = Buffer.alloc(4)
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

/**
 * Pure zero-dependency PNG binary QR code renderer using Node's built-in `zlib.deflateSync`.
 * Returns a valid PNG `Buffer` ready to send via WhatsApp `{ image: renderQrPng(...) }` or `GET /qr.png`.
 */
export const renderQrPng = (text: string, opts: QrPngOptions = {}): Buffer => {
	const qr = encodeQrMatrix(text)
	const scale = Math.max(1, Math.min(20, Math.floor(opts.scale ?? 6)))
	const margin = Math.max(0, Math.floor(opts.margin ?? 4))
	const dim = (qr.size + margin * 2) * scale

	const rowBytes = 1 + dim // filter byte (0) + grayscale pixels
	const raw = Buffer.alloc(rowBytes * dim, 255)

	for (let y = 0; y < dim; y++) {
		const rowStart = y * rowBytes
		raw[rowStart] = 0 // PNG None filter
		const mr = Math.floor(y / scale) - margin
		if (mr < 0 || mr >= qr.size) {
			continue
		}

		for (let c = 0; c < qr.size; c++) {
			if (!qr.isDark(mr, c)) {
				continue
			}

			const pxStart = rowStart + 1 + (c + margin) * scale
			raw.fill(0, pxStart, pxStart + scale)
		}
	}

	const ihdr = Buffer.alloc(13)
	ihdr.writeUInt32BE(dim, 0)
	ihdr.writeUInt32BE(dim, 4)
	ihdr[8] = 8 // 8-bit depth
	ihdr[9] = 0 // Grayscale
	ihdr[10] = 0
	ihdr[11] = 0
	ihdr[12] = 0

	const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
	return Buffer.concat([
		signature,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0))
	])
}
