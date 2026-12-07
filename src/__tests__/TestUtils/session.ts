import { jest } from '@jest/globals'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { useMultiFileAuthState } from '../..'
import { AbstractSocketClient } from '../../Socket/Client/types'

export class FakeTestSocketClient extends AbstractSocketClient {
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
	send(_str: string | Uint8Array, cb?: (err?: Error) => void) {
		cb?.()
		return true
	}
}

/**
 * Creates a temporary, isolated authentication state for tests.
 * This prevents tests from interfering with each other or with a real session.
 * @returns An object with the authentication state and a cleanup function.
 */
export const makeSession = async () => {
	// Create a unique temporary directory for the session files
	const dir = await fs.mkdtemp(join(tmpdir(), 'wacore-test-session-'))

	// Use the multi-file auth state with the temporary directory
	const { state, saveCreds } = await useMultiFileAuthState(dir)

	return {
		state,
		saveCreds,
		/**
		 * Cleans up the temporary session files.
		 * Call this at the end of your test.
		 */
		clear: async () => {
			await fs.rm(dir, { recursive: true, force: true })
		}
	}
}

export const mockWebSocket = () => {
	jest.unstable_mockModule('../../Socket/Client/index', () => ({
		AbstractSocketClient,
		WebSocketClient: FakeTestSocketClient
	}))
}
