import { Boom } from '@hapi/boom'
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
	scrypt as scryptCb,
	type ScryptOptions
} from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { proto } from 'protococktail'
import { WIERSECT_VERSION } from '../Branding'
import type { AuthenticationState, SignalDataSet, SignalDataTypeMap } from '../Types'
import { BufferJSON } from '../Utils/generics'
import type { VaultKdfOptions } from '../Vault'

const BACKUP_MAGIC = Buffer.from('WBKP', 'ascii')
const BACKUP_VERSION = 1
const HEADER_LEN = 40
const IV_LEN = 12
const TAG_LEN = 16
const MIN_ARCHIVE_LEN = HEADER_LEN + IV_LEN + TAG_LEN
const MAX_SCRYPT_MEM_BYTES = 512 * 1024 * 1024
const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024
const RESTORE_CHUNK_SIZE = 200

const ALL_SIGNAL_CATEGORIES: (keyof SignalDataTypeMap)[] = [
	'pre-key',
	'session',
	'sender-key',
	'sender-key-memory',
	'app-state-sync-key',
	'app-state-sync-version',
	'lid-mapping',
	'device-list',
	'tctoken',
	'identity-key'
]

export type BackupArchiveHeader = {
	magic: string
	formatVersion: number
	scryptLogN: number
	scryptR: number
	scryptP: number
	saltPreviewHex: string
	totalBytes: number
	ciphertextBytes: number
}

export type EncryptedBackupOptions = {
	state: AuthenticationState
	passphrase: string | Buffer
	extraState?: Record<string, unknown>
	kdf?: VaultKdfOptions
}

export type RestoreBackupOptions = {
	archive: Buffer
	passphrase: string | Buffer
	targetState: AuthenticationState
}

const assertValidBackupKdf = (costLog2: number, r: number, p: number): void => {
	const validInts = Number.isInteger(costLog2) && Number.isInteger(r) && Number.isInteger(p)
	const inRange = costLog2 >= 10 && costLog2 <= 20 && r >= 1 && r <= 32 && p >= 1 && p <= 16
	if (!validInts || !inRange || 128 * (1 << costLog2) * r > MAX_SCRYPT_MEM_BYTES) {
		throw new Boom('Invalid WBKP backup archive: corrupt or excessive KDF parameters', { statusCode: 400 })
	}
}

const deriveArchiveKey = (
	passphrase: string | Buffer,
	salt: Buffer,
	logN: number,
	r: number,
	p: number
): Promise<Buffer> => {
	assertValidBackupKdf(logN, r, p)
	const N = 1 << logN
	const opts: ScryptOptions = {
		N,
		r,
		p,
		maxmem: Math.min(MAX_SCRYPT_MEM_BYTES + 64 * 1024 * 1024, Math.max(64 * 1024 * 1024, 256 * N * r))
	}
	return new Promise((resolve, reject) => {
		scryptCb(passphrase, salt, 32, opts, (err, derivedKey) => {
			if (err) {
				reject(err)
			} else {
				resolve(derivedKey)
			}
		})
	})
}

/**
 * Inspects the 40-byte unencrypted header of a `WBKP` compressed AES-256-GCM backup archive
 * without needing the passphrase.
 */
export const inspectBackupHeader = (archive: Buffer): BackupArchiveHeader => {
	if (archive.length < MIN_ARCHIVE_LEN || archive.subarray(0, 4).compare(BACKUP_MAGIC) !== 0) {
		throw new Boom('Invalid @wiersect/wacore WBKP backup archive header', { statusCode: 400 })
	}

	return {
		magic: 'WBKP',
		formatVersion: archive.readUInt8(4),
		scryptLogN: archive.readUInt8(5),
		scryptR: archive.readUInt8(6),
		scryptP: archive.readUInt8(7),
		saltPreviewHex: `${archive.subarray(8, 12).toString('hex')}...`,
		totalBytes: archive.length,
		ciphertextBytes: archive.length - MIN_ARCHIVE_LEN
	}
}

type SerializedBackupPayload = {
	format: 'wacore-backup-v1'
	createdAt: string
	engineVersion: string
	sha256Checksum: string
	creds: AuthenticationState['creds']
	keysByCategory: Record<string, Record<string, unknown>>
	extraState?: Record<string, unknown>
}

/**
 * Exports an entire WhatsApp `AuthenticationState` (creds + all 10 Signal key categories)
 * plus optional custom bot state into a gzip-compressed, `AES-256-GCM` + `scrypt` encrypted
 * `WBKP` binary archive for cross-backend migration or disaster recovery.
 */
export const createEncryptedBackup = async (options: EncryptedBackupOptions): Promise<Buffer> => {
	if (!options.state.keys.list) {
		throw new Boom('Cannot create encrypted backup: auth state keys adapter does not implement list()', {
			statusCode: 400
		})
	}

	const keysByCategory: Record<string, Record<string, unknown>> = {}
	for (const category of ALL_SIGNAL_CATEGORIES) {
		const bucket: Record<string, unknown> = {}
		let count = 0
		for await (const [id, val] of options.state.keys.list(category)) {
			bucket[id] = val
			count++
		}

		if (count > 0) {
			keysByCategory[category] = bucket
		}
	}

	const coreJson = JSON.stringify({ creds: options.state.creds, keysByCategory }, BufferJSON.replacer)
	const sha256Checksum = createHash('sha256').update(coreJson).digest('hex')

	const payload: SerializedBackupPayload = {
		format: 'wacore-backup-v1',
		createdAt: new Date().toISOString(),
		engineVersion: WIERSECT_VERSION,
		sha256Checksum,
		creds: options.state.creds,
		keysByCategory,
		...(options.extraState ? { extraState: options.extraState } : {})
	}

	const compressed = gzipSync(Buffer.from(JSON.stringify(payload, BufferJSON.replacer), 'utf8'))
	const logN = Math.min(20, Math.max(10, Math.floor(options.kdf?.costLog2 ?? 14)))
	const r = Math.min(32, Math.max(1, Math.floor(options.kdf?.blockSize ?? 8)))
	const p = Math.min(16, Math.max(1, Math.floor(options.kdf?.parallelization ?? 1)))
	assertValidBackupKdf(logN, r, p)
	const salt = randomBytes(32)
	const iv = randomBytes(IV_LEN)

	const header = Buffer.alloc(HEADER_LEN)
	BACKUP_MAGIC.copy(header, 0)
	header.writeUInt8(BACKUP_VERSION, 4)
	header.writeUInt8(logN, 5)
	header.writeUInt8(r, 6)
	header.writeUInt8(p, 7)
	salt.copy(header, 8)

	const key = await deriveArchiveKey(options.passphrase, salt, logN, r, p)
	try {
		const cipher = createCipheriv('aes-256-gcm', key, iv)
		cipher.setAAD(header)
		const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()])
		const tag = cipher.getAuthTag()
		return Buffer.concat([header, iv, tag, ciphertext])
	} finally {
		key.fill(0)
	}
}

/**
 * Decrypts, verifies (AEAD tag + SHA-256 manifest checksum), decompresses, and restores
 * a `WBKP` archive into any target `@wiersect/wacore` `AuthenticationState` backend.
 */
export const restoreEncryptedBackup = async (
	options: RestoreBackupOptions
): Promise<{
	createdAt: string
	engineVersion: string
	restoredKeyCount: number
	extraState?: Record<string, unknown>
}> => {
	const meta = inspectBackupHeader(options.archive)
	if (meta.formatVersion !== BACKUP_VERSION) {
		throw new Boom(`Unsupported WBKP backup version: ${meta.formatVersion}`, { statusCode: 400 })
	}

	assertValidBackupKdf(meta.scryptLogN, meta.scryptR, meta.scryptP)

	const header = options.archive.subarray(0, HEADER_LEN)
	const salt = header.subarray(8, 40)
	const iv = options.archive.subarray(HEADER_LEN, HEADER_LEN + IV_LEN)
	const tag = options.archive.subarray(HEADER_LEN + IV_LEN, MIN_ARCHIVE_LEN)
	const ciphertext = options.archive.subarray(MIN_ARCHIVE_LEN)

	const key = await deriveArchiveKey(options.passphrase, salt, meta.scryptLogN, meta.scryptR, meta.scryptP)
	let gz: Buffer
	try {
		const decipher = createDecipheriv('aes-256-gcm', key, iv)
		decipher.setAAD(header)
		decipher.setAuthTag(tag)
		gz = Buffer.concat([decipher.update(ciphertext), decipher.final()])
	} catch {
		throw new Boom('Failed to decrypt WBKP archive: invalid passphrase or tampered payload', { statusCode: 401 })
	} finally {
		key.fill(0)
	}

	let decompressed: Buffer
	try {
		decompressed = gunzipSync(gz, { maxOutputLength: MAX_DECOMPRESSED_BYTES })
	} catch (error) {
		throw new Boom('Failed to decompress WBKP archive: corrupt or oversized payload', {
			statusCode: 400,
			data: error
		})
	} finally {
		gz.fill(0)
	}

	let parsed: SerializedBackupPayload
	try {
		parsed = JSON.parse(decompressed.toString('utf8'), BufferJSON.reviver) as SerializedBackupPayload
	} finally {
		decompressed.fill(0)
	}

	const verifyJson = JSON.stringify({ creds: parsed.creds, keysByCategory: parsed.keysByCategory }, BufferJSON.replacer)
	const expectedHash = createHash('sha256').update(verifyJson).digest('hex')
	if (expectedHash !== parsed.sha256Checksum) {
		throw new Boom('WBKP backup SHA-256 integrity mismatch', { statusCode: 422 })
	}

	const targetCreds = options.targetState.creds as unknown as Record<string, unknown>
	for (const existingKey of Object.keys(targetCreds)) {
		if (!Object.prototype.hasOwnProperty.call(parsed.creds, existingKey)) {
			delete targetCreds[existingKey]
		}
	}

	Object.assign(options.targetState.creds, parsed.creds)

	let restoredKeyCount = 0
	for (const [category, entries] of Object.entries(parsed.keysByCategory)) {
		const pairs = Object.entries(entries)
		if (pairs.length === 0) {
			continue
		}

		for (let offset = 0; offset < pairs.length; offset += RESTORE_CHUNK_SIZE) {
			const slice = pairs.slice(offset, offset + RESTORE_CHUNK_SIZE)
			const bucket: Record<string, unknown> = {}
			for (const [id, rawVal] of slice) {
				bucket[id] =
					category === 'app-state-sync-key' && rawVal !== null && rawVal !== undefined
						? proto.Message.AppStateSyncKeyData.fromObject(rawVal)
						: rawVal
			}

			const chunkSet: SignalDataSet = {}
			;(chunkSet as Record<string, unknown>)[category] = bucket
			await options.targetState.keys.set(chunkSet)
			restoredKeyCount += slice.length
		}
	}

	return {
		createdAt: parsed.createdAt,
		engineVersion: parsed.engineVersion,
		restoredKeyCount,
		extraState: parsed.extraState
	}
}
