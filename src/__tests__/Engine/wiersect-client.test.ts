import { jest } from '@jest/globals'
import P from 'pino'
import { AbstractSocketClient } from '../../Socket/Client/types'

class FakeSocketClient extends AbstractSocketClient {
	sent: Uint8Array[] = []
	get isOpen() {
		return true
	}
	get isClosed() {
		return false
	}
	get isClosing() {
		return false
	}
	get isConnecting() {
		return false
	}
	connect() {}
	close() {}
	send(data: Uint8Array | string, cb?: (err?: Error) => void) {
		this.sent.push(typeof data === 'string' ? Buffer.from(data) : data)
		cb?.()
		return true
	}
}

jest.unstable_mockModule('../../Socket/Client/index', () => ({
	AbstractSocketClient,
	WebSocketClient: FakeSocketClient
}))

const { default: createWiersectClient } = await import('../../Client')
const { makeSession } = await import('../TestUtils/session')

const ME_ID = '1234567890:1@s.whatsapp.net'
const PEER_ID = '6281234567890@s.whatsapp.net'

describe('createWiersectClient integration', () => {
	it('auto-wires built-in store, antiSpam queue, collectors, and custom pairing code', async () => {
		const { state, clear } = await makeSession()
		state.creds.me = { id: ME_ID, name: 'Wiersect Bot' }

		const client = createWiersectClient({
			auth: state,
			autoConnect: false,
			markOnlineOnConnect: false,
			logger: P({ level: 'silent' }),
			store: { maxMessagesPerChat: 50 },
			antiSpam: { minDelayMs: 25, jitterMs: 0, simulateTypingMs: 10 }
		})

		expect(client.store).toBeDefined()
		expect(client.sendQueue.enabled).toBe(true)
		expect(client.sendQueue.simulateTypingMs).toBe(10)
		expect(client.user?.id).toBe(ME_ID)
		expect(typeof client.sendAlbum).toBe('function')
		expect(typeof client.sendStatusMention).toBe('function')
		expect(typeof client.requestCustomPairingCode).toBe('function')
		expect(typeof client.awaitMessage).toBe('function')
		expect(typeof client.awaitButton).toBe('function')

		// Store auto-bound to client.ev
		const waitBtn = client.awaitButton(PEER_ID, { allowedIds: ['go_1'], timeoutMs: 2000 })
		client.ev.emit('messages.upsert', {
			type: 'notify',
			messages: [
				{
					key: { remoteJid: PEER_ID, id: 'BTN_MSG_1', fromMe: false },
					message: {
						buttonsResponseMessage: {
							selectedButtonId: 'go_1',
							selectedDisplayText: 'Mulai'
						}
					}
				}
			]
		})

		const { button } = await waitBtn
		expect(button).toEqual({ type: 'buttons', id: 'go_1', text: 'Mulai' })
		expect(
			(await client.store?.getMessage({ remoteJid: PEER_ID, id: 'BTN_MSG_1' }))?.buttonsResponseMessage
				?.selectedButtonId
		).toBe('go_1')

		// Custom pairing code formats cleanly through the live client
		const pairRes = await client.requestCustomPairingCode('+62 812-3456-7890', 'wier-sect')
		expect(pairRes.code).toBe('WIERSECT')
		expect(pairRes.formatted).toBe('WIER-SECT')
		expect(pairRes.phoneNumber).toBe('6281234567890')

		await client.destroy()
		await clear()
	})
})
