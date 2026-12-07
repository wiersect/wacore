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

const deriveArchiveKey = (
	passphrase: string | Buffer,
	salt: Buffer,
	logN: number,
	r: number,
	p: number
): Promise<Buffer> => {
	const N = 1 << logN
	const opts: ScryptOptions = { N, r, p, maxmem: Math.max(64 * 1024 * 1024, 256 * N * r) }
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
	const keysByCategory: Record<string, Record<string, unknown>> = {}
	for (const category of ALL_SIGNAL_CATEGORIES) {
		if (!options.state.keys.list) {
			continue
		}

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

	const header = options.archive.subarray(0, HEADER_LEN)
	const salt = header.subarray(8, 40)
	const iv = options.archive.subarray(HEADER_LEN, HEADER_LEN + IV_LEN)
	const tag = options.archive.subarray(HEADER_LEN + IV_LEN, MIN_ARCHIVE_LEN)
	const ciphertext = options.archive.subarray(MIN_ARCHIVE_LEN)

	const key = await deriveArchiveKey(options.passphrase, salt, meta.scryptLogN, meta.scryptR, meta.scryptP)
	let decompressed: Buffer
	try {
		const decipher = createDecipheriv('aes-256-gcm', key, iv)
		decipher.setAAD(header)
		decipher.setAuthTag(tag)
		const gz = Buffer.concat([decipher.update(ciphertext), decipher.final()])
		decompressed = gunzipSync(gz)
	} catch {
		throw new Boom('Failed to decrypt WBKP archive: invalid passphrase or tampered payload', { statusCode: 401 })
	} finally {
		key.fill(0)
	}

	const parsed = JSON.parse(decompressed.toString('utf8'), BufferJSON.reviver) as SerializedBackupPayload
	const verifyJson = JSON.stringify({ creds: parsed.creds, keysByCategory: parsed.keysByCategory }, BufferJSON.replacer)
	const expectedHash = createHash('sha256').update(verifyJson).digest('hex')
	if (expectedHash !== parsed.sha256Checksum) {
		throw new Boom('WBKP backup SHA-256 integrity mismatch', { statusCode: 422 })
	}

	Object.assign(options.targetState.creds, parsed.creds)

	let restoredKeyCount = 0
	const dataSet: SignalDataSet = {}
	for (const [category, entries] of Object.entries(parsed.keysByCategory)) {
		const count = Object.keys(entries).length
		if (count > 0) {
			;(dataSet as Record<string, unknown>)[category] = entries
			restoredKeyCount += count
		}
	}

	if (restoredKeyCount > 0) {
		await options.targetState.keys.set(dataSet)
	}

	return {
		createdAt: parsed.createdAt,
		engineVersion: parsed.engineVersion,
		restoredKeyCount,
		extraState: parsed.extraState
	}
}
