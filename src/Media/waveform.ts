/**
 * Pure zero-dependency WhatsApp PTT audio waveform generator (64 bars, 0..100).
 * Accurately decodes RIFF/WAVE PCM (8/16/24/32-bit int & 32-bit IEEE float),
 * parses Ogg (`OggS`) Opus/Vorbis page payloads, and falls back to RMS energy framing
 * for MP3 or raw audio buffers without requiring native binaries.
 */

const normalizePeaks = (buckets: number[], bars: number): Uint8Array => {
	const result = new Uint8Array(bars)
	let peak = 0
	for (let i = 0; i < bars; i++) {
		const val = buckets[i] ?? 0
		if (val > peak) {
			peak = val
		}
	}

	if (peak <= 0) {
		return result
	}

	for (let i = 0; i < bars; i++) {
		result[i] = Math.min(100, Math.max(0, Math.round(((buckets[i] ?? 0) / peak) * 100)))
	}

	return result
}

const samplePcmValue = (buf: Buffer, offset: number, audioFormat: number, bitsPerSample: number): number => {
	if (audioFormat === 3 && bitsPerSample === 32) {
		const sample = buf.readFloatLE(offset)
		return Number.isFinite(sample) ? Math.min(1, Math.abs(sample)) : 0
	}

	if (bitsPerSample === 8) {
		return Math.abs((buf[offset]! - 128) / 128)
	}

	if (bitsPerSample === 16) {
		return Math.abs(buf.readInt16LE(offset) / 32768)
	}

	if (bitsPerSample === 24) {
		const b0 = buf[offset]!
		const b1 = buf[offset + 1]!
		const b2 = buf[offset + 2]!
		const raw = b0 | (b1 << 8) | (b2 << 16)
		const signed = raw & 0x800000 ? raw | ~0xffffff : raw
		return Math.abs(signed / 8388608)
	}

	if (bitsPerSample === 32) {
		return Math.abs(buf.readInt32LE(offset) / 2147483648)
	}

	return 0
}

const parseWavWaveform = (buf: Buffer, bars: number): Uint8Array | undefined => {
	if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
		return undefined
	}

	let audioFormat = 1
	let numChannels = 1
	let bitsPerSample = 16
	let dataStart = -1
	let dataSize = 0
	let cursor = 12

	while (cursor + 8 <= buf.length) {
		const chunkId = buf.toString('ascii', cursor, cursor + 4)
		const chunkSize = buf.readUInt32LE(cursor + 4)
		const bodyStart = cursor + 8

		if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
			audioFormat = buf.readUInt16LE(bodyStart)
			numChannels = Math.max(1, buf.readUInt16LE(bodyStart + 2))
			bitsPerSample = buf.readUInt16LE(bodyStart + 14)
			if (audioFormat === 0xfffe && chunkSize >= 40 && bodyStart + 40 <= buf.length) {
				audioFormat = buf.readUInt16LE(bodyStart + 24)
			}
		} else if (chunkId === 'data') {
			dataStart = bodyStart
			dataSize = Math.min(chunkSize, buf.length - bodyStart)
			break
		}

		cursor = bodyStart + chunkSize + (chunkSize % 2)
	}

	const bytesPerSample = bitsPerSample / 8
	if (
		dataStart < 0 ||
		dataSize <= 0 ||
		(audioFormat !== 1 && audioFormat !== 3) ||
		![1, 2, 3, 4].includes(bytesPerSample)
	) {
		return undefined
	}

	const frameStride = bytesPerSample * numChannels
	const totalFrames = Math.floor(dataSize / frameStride)
	if (totalFrames <= 0) {
		return new Uint8Array(bars)
	}

	const buckets = new Array<number>(bars).fill(0)
	for (let b = 0; b < bars; b++) {
		const startFrame = Math.floor((b * totalFrames) / bars)
		const endFrame = Math.max(startFrame + 1, Math.floor(((b + 1) * totalFrames) / bars))
		const step = Math.max(1, Math.floor((endFrame - startFrame) / 128))
		let sum = 0
		let count = 0

		for (let f = startFrame; f < endFrame; f += step) {
			const frameOff = dataStart + f * frameStride
			if (frameOff + frameStride > buf.length) {
				continue
			}

			let frameSum = 0
			for (let ch = 0; ch < numChannels; ch++) {
				frameSum += samplePcmValue(buf, frameOff + ch * bytesPerSample, audioFormat, bitsPerSample)
			}

			sum += frameSum / numChannels
			count++
		}

		buckets[b] = count > 0 ? sum / count : 0
	}

	return normalizePeaks(buckets, bars)
}

const extractOggPayload = (buf: Buffer): Buffer | undefined => {
	if (buf.length < 28 || buf.toString('ascii', 0, 4) !== 'OggS') {
		return undefined
	}

	const chunks: Buffer[] = []
	let offset = 0
	let pageCount = 0

	while (offset + 27 <= buf.length) {
		if (buf.toString('ascii', offset, offset + 4) !== 'OggS') {
			break
		}

		const pageSegments = buf[offset + 26]!
		const tableEnd = offset + 27 + pageSegments
		if (tableEnd > buf.length) {
			break
		}

		let payloadLen = 0
		for (let i = 0; i < pageSegments; i++) {
			payloadLen += buf[offset + 27 + i]!
		}

		const bodyEnd = Math.min(buf.length, tableEnd + payloadLen)
		// Skip initial OpusHead/OpusTags header pages when audio data pages follow
		if (pageCount >= 2 && bodyEnd > tableEnd) {
			chunks.push(buf.subarray(tableEnd, bodyEnd))
		}

		pageCount++
		offset = bodyEnd
	}

	if (chunks.length === 0 && buf.length > 28) {
		return buf.subarray(28)
	}

	return Buffer.concat(chunks)
}

const computeByteEnergyWaveform = (buf: Buffer, bars: number): Uint8Array => {
	if (buf.length === 0) {
		return new Uint8Array(bars)
	}

	const buckets = new Array<number>(bars).fill(0)
	for (let b = 0; b < bars; b++) {
		const start = Math.floor((b * buf.length) / bars)
		const end = Math.max(start + 1, Math.floor(((b + 1) * buf.length) / bars))
		const step = Math.max(1, Math.floor((end - start) / 128))
		let sumSq = 0
		let count = 0

		for (let i = start; i < end; i += step) {
			const centered = (buf[i]! - 128) / 128
			sumSq += centered * centered
			count++
		}

		buckets[b] = count > 0 ? Math.sqrt(sumSq / count) : 0
	}

	return normalizePeaks(buckets, bars)
}

/**
 * Computes a WhatsApp-compatible 64-bar PTT audio waveform (`Uint8Array`, values `0..100`)
 * purely in JavaScript with zero external codecs.
 */
export const computePureAudioWaveform = (input: Buffer | Uint8Array, bars = 64): Uint8Array => {
	const safeBars = Number.isFinite(bars) ? Math.max(1, Math.min(256, Math.floor(bars))) : 64
	const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
	if (buf.length === 0) {
		return new Uint8Array(safeBars)
	}

	const wav = parseWavWaveform(buf, safeBars)
	if (wav) {
		return wav
	}

	const oggPayload = extractOggPayload(buf)
	if (oggPayload) {
		return computeByteEnergyWaveform(oggPayload, safeBars)
	}

	return computeByteEnergyWaveform(buf, safeBars)
}

/**
 * Generates a valid 16-bit mono RIFF/WAVE PCM sine tone buffer purely in memory
 * (useful for voice-note tests and audio synthesis without fixture files).
 */
export const generateSineWavBuffer = (
	opts: { durationMs?: number; frequencyHz?: number; sampleRate?: number; amplitude?: number } = {}
): Buffer => {
	const durationMs = Math.max(50, opts.durationMs ?? 500)
	const frequencyHz = Math.max(20, opts.frequencyHz ?? 440)
	const sampleRate = Math.max(8_000, opts.sampleRate ?? 16_000)
	const amplitude = Math.min(1, Math.max(0, opts.amplitude ?? 0.8))

	const numSamples = Math.floor((sampleRate * durationMs) / 1000)
	const dataSize = numSamples * 2
	const buf = Buffer.alloc(44 + dataSize)

	buf.write('RIFF', 0, 'ascii')
	buf.writeUInt32LE(36 + dataSize, 4)
	buf.write('WAVE', 8, 'ascii')
	buf.write('fmt ', 12, 'ascii')
	buf.writeUInt32LE(16, 16)
	buf.writeUInt16LE(1, 20) // PCM
	buf.writeUInt16LE(1, 22) // Mono
	buf.writeUInt32LE(sampleRate, 24)
	buf.writeUInt32LE(sampleRate * 2, 28)
	buf.writeUInt16LE(2, 32)
	buf.writeUInt16LE(16, 34)
	buf.write('data', 36, 'ascii')
	buf.writeUInt32LE(dataSize, 40)

	for (let i = 0; i < numSamples; i++) {
		const env = Math.sin((Math.PI * i) / numSamples)
		const sample = Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * amplitude * env
		buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2)
	}

	return buf
}
