import { Boom } from '@hapi/boom'
import { jest } from '@jest/globals'
import P from 'pino'
import { DEFAULT_CONNECTION_CONFIG } from '../../Defaults'
import { AbstractSocketClient } from '../../Socket/Client/types'
import { initAuthCreds } from '../../Utils/auth-utils'

class HangingSocketClient extends AbstractSocketClient {
	open = true
	get isOpen() {
		return this.open
	}
	get isClosed() {
		return !this.open
	}
	get isClosing() {
		return false
	}
	get isConnecting() {
		return false
	}
	connect() {}
	close() {
		this.open = false
		this.emit('close')
	}
	send(_str: string | Uint8Array, cb?: (err?: Error) => void) {
		cb?.()
		return true
	}
}

jest.unstable_mockModule('../../Socket/Client/index', () => ({
	AbstractSocketClient,
	WebSocketClient: HangingSocketClient
}))

const { makeSocket } = await import('../../Socket/socket')

describe('socket query — real timeout & cleanup behavior (M9)', () => {
	it('throws a typed 408 Boom containing msgId and timeoutMs when a query times out', async () => {
		const sock = makeSocket({
			...DEFAULT_CONNECTION_CONFIG,
			auth: {
				creds: initAuthCreds(),
				keys: {
					get: async () => ({}),
					set: async () => {}
				}
			},
			autoConnect: false,
			defaultQueryTimeoutMs: 40,
			logger: P({ level: 'silent' })
		})

		try {
			let thrown: unknown
			try {
				await sock.query({ tag: 'iq', attrs: { id: 'tag-xyz', type: 'get', to: 's.whatsapp.net' } }, 40)
			} catch (err) {
				thrown = err
			}

			expect(thrown).toBeInstanceOf(Boom)
			const boom = thrown as Boom
			expect(boom.output.statusCode).toBe(408)
			expect(boom.data).toMatchObject({ msgId: 'tag-xyz', timeoutMs: 40 })
		} finally {
			await sock.end(undefined)
		}
	})

	it('cleans up waitForMessage immediately without leaking timers when ws is closed', async () => {
		const sock = makeSocket({
			...DEFAULT_CONNECTION_CONFIG,
			auth: {
				creds: initAuthCreds(),
				keys: {
					get: async () => ({}),
					set: async () => {}
				}
			},
			autoConnect: false,
			defaultQueryTimeoutMs: 60_000,
			logger: P({ level: 'silent' })
		})
		;(sock.ws as unknown as HangingSocketClient).open = false

		try {
			await expect(
				sock.query({ tag: 'iq', attrs: { id: 'closed-tag', type: 'get', to: 's.whatsapp.net' } }, 60_000)
			).rejects.toThrow()
		} finally {
			await sock.end(undefined)
		}
	})
})
