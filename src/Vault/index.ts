import { Boom } from '@hapi/boom'
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, type ScryptOptions } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type { AuthenticationCreds, AuthenticationState, SignalDataSet, SignalDataTypeMap } from '../Types'
import { initAuthCreds } from '../Utils/auth-utils'
import { BufferJSON } from '../Utils/generics'

const VAULT_MAGIC = Buffer.from('WVAC', 'ascii')
const VAULT_VERSION = 2
const HEADER_LEN = 40 // 4 magic + 1 ver + 1 log2N + 1 r + 1 p + 32 salt
const IV_LEN = 12
const TAG_LEN = 16
const MIN_VAULT_BYTES = HEADER_LEN + IV_LEN + TAG_LEN

export type VaultKdfOptions = {
	/** CPU/memory cost power-of-two exponent (default: 14 -> N = 16384) */
	costLog2?: number
	/** scrypt block size parameter r (default: 8) */
	blockSize?: number
	/** scrypt parallelization parameter p (default: 1) */
	parallelization?: number
}

export type EncryptedVaultAuthOptions = {
	/** Destination path for the encrypted `.vault` binary file */
	filePath: string
	/** Secret passphrase or key material used to derive the AES-256-GCM key via scrypt */
	passphrase: string | Buffer
	/** Coalesce rapid Signal key updates before writing to disk in ms (default: 25) */
	flushDebounceMs?: number
	/** Optional scrypt KDF tuning parameters */
	kdf?: VaultKdfOptions
}

export type EncryptedVaultAuthHandle = {
	state: AuthenticationState
	saveCreds: () => Promise<void>
	flush: () => Promise<void>
	close: () => Promise<void>
}

type PersistedVaultData = {
	creds: AuthenticationCreds
	keys: Record<string, Record<string, unknown>>
}

const deriveKey = (
	passphrase: string | Buffer,
	salt: Buffer,
	options: { N: number; r: number; p: number }
): Promise<Buffer> => {
	return new Promise((resolve, reject) => {
		const scryptOpts: ScryptOptions = {
			N: options.N,
			r: options.r,
			p: options.p,
			maxmem: Math.max(64 * 1024 * 1024, 256 * options.N * options.r)
		}
		scryptCb(passphrase, salt, 32, scryptOpts, (err, key) => {
			if (err) {
				reject(err)
			} else {
				resolve(key)
			}
		})
	})
}

const assertPassphrase = (passphrase: string | Buffer): void => {
	if (typeof passphrase === 'string' && passphrase.length === 0) {
		throw new Boom('Vault passphrase must not be empty', { statusCode: 400 })
	}

	if (Buffer.isBuffer(passphrase) && passphrase.length === 0) {
		throw new Boom('Vault passphrase buffer must not be empty', { statusCode: 400 })
	}
}

/**
 * Encrypts a plaintext payload into a versioned `WVAC` v2 binary container using
 * `scrypt` key derivation and `AES-256-GCM` with the full 40-byte header bound as AAD.
 */
export const encryptVaultPayload = async (
	plaintext: Buffer,
	passphrase: string | Buffer,
	kdf: VaultKdfOptions = {}
): Promise<Buffer> => {
	assertPassphrase(passphrase)
	const costLog2 = Math.min(20, Math.max(10, kdf.costLog2 ?? 14))
	const r = Math.min(32, Math.max(1, kdf.blockSize ?? 8))
	const p = Math.min(16, Math.max(1, kdf.parallelization ?? 1))
	const salt = randomBytes(32)
	const iv = randomBytes(IV_LEN)

	const header = Buffer.alloc(HEADER_LEN)
	VAULT_MAGIC.copy(header, 0)
	header[4] = VAULT_VERSION
	header[5] = costLog2
	header[6] = r
	header[7] = p
	salt.copy(header, 8)

	const key = await deriveKey(passphrase, salt, { N: 1 << costLog2, r, p })
	try {
		const cipher = createCipheriv('aes-256-gcm', key, iv)
		cipher.setAAD(header)
		const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
		const tag = cipher.getAuthTag()
		return Buffer.concat([header, iv, tag, ciphertext])
	} finally {
		key.fill(0)
	}
}

/**
 * Decrypts and authenticates a `WVAC` v2 binary container. Throws `Boom(401)` on wrong
 * passphrase or any tampering with ciphertext, IV, tag, or header AAD.
 */
export const decryptVaultPayload = async (blob: Buffer, passphrase: string | Buffer): Promise<Buffer> => {
	assertPassphrase(passphrase)
	if (blob.length < MIN_VAULT_BYTES) {
		throw new Boom('Invalid vault container: truncated payload', { statusCode: 400 })
	}

	if (!blob.subarray(0, 4).equals(VAULT_MAGIC)) {
		throw new Boom('Invalid vault container: unrecognized magic header', { statusCode: 400 })
	}

	const version = blob[4]
	if (version !== VAULT_VERSION) {
		throw new Boom(`Unsupported vault container version: ${version}`, { statusCode: 400 })
	}

	const costLog2 = blob[5]!
	const r = blob[6]!
	const p = blob[7]!
	if (costLog2 < 10 || costLog2 > 20 || r < 1 || p < 1) {
		throw new Boom('Invalid vault container: corrupt KDF parameters', { statusCode: 400 })
	}

	const header = blob.subarray(0, HEADER_LEN)
	const salt = blob.subarray(8, HEADER_LEN)
	const iv = blob.subarray(HEADER_LEN, HEADER_LEN + IV_LEN)
	const tag = blob.subarray(HEADER_LEN + IV_LEN, MIN_VAULT_BYTES)
	const ciphertext = blob.subarray(MIN_VAULT_BYTES)

	const key = await deriveKey(passphrase, salt, { N: 1 << costLog2, r, p })
	try {
		const decipher = createDecipheriv('aes-256-gcm', key, iv)
		decipher.setAAD(header)
		decipher.setAuthTag(tag)
		return Buffer.concat([decipher.update(ciphertext), decipher.final()])
	} catch (error) {
		throw new Boom('Failed to decrypt session vault: invalid passphrase or tampered data', {
			statusCode: 401,
			data: error
		})
	} finally {
		key.fill(0)
	}
}

const atomicWriteFile = async (filePath: string, data: Buffer): Promise<void> => {
	await fs.mkdir(dirname(filePath), { recursive: true })
	const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
	await fs.writeFile(tmpPath, data, { mode: 0o600 })
	await fs.rename(tmpPath, filePath)
}

/**
 * Re-encrypts an existing `.vault` file with a new passphrase and fresh salt/IV atomically.
 */
export const rotateVaultPassphrase = async (
	filePath: string,
	oldPassphrase: string | Buffer,
	newPassphrase: string | Buffer,
	kdf?: VaultKdfOptions
): Promise<void> => {
	const raw = await fs.readFile(filePath)
	const plaintext = await decryptVaultPayload(raw, oldPassphrase)
	const rotated = await encryptVaultPayload(plaintext, newPassphrase, kdf)
	await atomicWriteFile(filePath, rotated)
}

/**
 * Zero-dependency AES-256-GCM + scrypt encrypted single-file auth state store for `@wiersect/wacore`.
 * Protects Signal identity keys, Noise keys, and credentials at rest with atomic writes.
 */
export const useEncryptedVaultAuthState = async (
	options: EncryptedVaultAuthOptions
): Promise<EncryptedVaultAuthHandle> => {
	assertPassphrase(options.passphrase)
	const { filePath, passphrase, kdf } = options
	const flushDebounceMs = Math.max(0, options.flushDebounceMs ?? 25)

	let creds: AuthenticationCreds = initAuthCreds()
	const buckets = new Map<string, Map<string, unknown>>()

	try {
		const raw = await fs.readFile(filePath)
		const plaintext = await decryptVaultPayload(raw, passphrase)
		const parsed = JSON.parse(plaintext.toString('utf8'), BufferJSON.reviver) as PersistedVaultData
		if (parsed.creds) {
			creds = parsed.creds
		}

		if (parsed.keys && typeof parsed.keys === 'object') {
			for (const [category, entries] of Object.entries(parsed.keys)) {
				const bucket = new Map<string, unknown>()
				for (const [id, value] of Object.entries(entries)) {
					bucket.set(id, value)
				}

				buckets.set(category, bucket)
			}
		}
	} catch (error) {
		const code = (error as NodeJS.ErrnoException)?.code
		if (code !== 'ENOENT') {
			throw error
		}
	}

	let dirty = false
	let closed = false
	let debounceTimer: ReturnType<typeof setTimeout> | undefined
	let writeChain: Promise<void> = Promise.resolve()

	const serializePayload = (): Buffer => {
		const keysObj: Record<string, Record<string, unknown>> = {}
		for (const [category, bucket] of buckets.entries()) {
			if (bucket.size > 0) {
				keysObj[category] = Object.fromEntries(bucket.entries())
			}
		}

		const data: PersistedVaultData = { creds, keys: keysObj }
		return Buffer.from(JSON.stringify(data, BufferJSON.replacer), 'utf8')
	}

	const persistNow = async (): Promise<void> => {
		const payload = serializePayload()
		const encrypted = await encryptVaultPayload(payload, passphrase, kdf)
		await atomicWriteFile(filePath, encrypted)
	}

	const flush = async (): Promise<void> => {
		if (debounceTimer) {
			clearTimeout(debounceTimer)
			debounceTimer = undefined
		}

		if (!dirty) {
			await writeChain
			return
		}

		dirty = false
		writeChain = writeChain.then(
			() => persistNow(),
			() => persistNow()
		)
		await writeChain
	}

	const scheduleFlush = (): void => {
		dirty = true
		if (closed) {
			return
		}

		if (flushDebounceMs === 0) {
			void flush().catch(() => {})
			return
		}

		if (debounceTimer) {
			return
		}

		debounceTimer = setTimeout(() => {
			debounceTimer = undefined
			void flush().catch(() => {})
		}, flushDebounceMs)
		debounceTimer.unref?.()
	}

	const getBucket = (type: string): Map<string, unknown> => {
		let bucket = buckets.get(type)
		if (!bucket) {
			bucket = new Map()
			buckets.set(type, bucket)
		}

		return bucket
	}

	const keys: AuthenticationState['keys'] = {
		get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
			const bucket = buckets.get(type)
			const data: { [id: string]: SignalDataTypeMap[T] } = {}
			if (!bucket) {
				return data
			}

			for (const id of ids) {
				if (bucket.has(id)) {
					data[id] = bucket.get(id) as SignalDataTypeMap[T]
				}
			}

			return data
		},
		set: async (data: SignalDataSet) => {
			for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
				const entries = data[category]
				if (!entries) {
					continue
				}

				const bucket = getBucket(category)
				for (const [id, value] of Object.entries(entries)) {
					if (value === null || value === undefined) {
						bucket.delete(id)
					} else {
						bucket.set(id, value)
					}
				}
			}

			scheduleFlush()
		},
		async *list<T extends keyof SignalDataTypeMap>(type: T) {
			const bucket = buckets.get(type)
			if (!bucket) {
				return
			}

			for (const [id, value] of bucket.entries()) {
				yield [id, value as SignalDataTypeMap[T]] as const
			}
		},
		async *listIds(type) {
			const bucket = buckets.get(type)
			if (!bucket) {
				return
			}

			for (const id of bucket.keys()) {
				yield id
			}
		},
		clear: async () => {
			buckets.clear()
			dirty = true
			await flush()
		}
	}

	const saveCreds = async (): Promise<void> => {
		dirty = true
		await flush()
	}

	const close = async (): Promise<void> => {
		if (closed) {
			return
		}

		closed = true
		await flush()
	}

	return {
		state: { creds, keys },
		saveCreds,
		flush,
		close
	}
}
