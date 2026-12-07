import WebSocket from 'ws'
import { DEFAULT_ORIGIN } from '../../Defaults'
import { AbstractSocketClient } from './types'

export class WebSocketClient extends AbstractSocketClient {
	protected socket: WebSocket | null = null

	get isOpen(): boolean {
		return this.socket?.readyState === WebSocket.OPEN
	}
	get isClosed(): boolean {
		return this.socket === null || this.socket?.readyState === WebSocket.CLOSED
	}
	get isClosing(): boolean {
		return this.socket?.readyState === WebSocket.CLOSING
	}
	get isConnecting(): boolean {
		return this.socket?.readyState === WebSocket.CONNECTING
	}

	connect() {
		if (this.socket && this.socket.readyState !== WebSocket.CLOSED) {
			return
		}

		// a previous connection that already closed: stop forwarding its events
		this.socket?.removeAllListeners()

		this.socket = new WebSocket(this.url, {
			origin: DEFAULT_ORIGIN,
			headers: this.config.options?.headers as {},
			handshakeTimeout: this.config.connectTimeoutMs,
			timeout: this.config.connectTimeoutMs,
			agent: this.config.agent
		})

		this.socket.setMaxListeners(0)

		// 'unexpected-response' is deliberately not forwarded: ws only aborts the handshake
		// (and emits 'error' + 'close') when nothing listens to it, so re-emitting it would
		// leave a non-101 upgrade stuck in CONNECTING forever
		const events = ['close', 'error', 'upgrade', 'message', 'open', 'ping', 'pong']

		for (const event of events) {
			this.socket?.on(event, (...args: any[]) => this.emit(event, ...args))
		}
	}

	async close() {
		const sock = this.socket
		if (!sock) {
			return
		}

		if (sock.readyState === WebSocket.CLOSED) {
			if (this.socket === sock) {
				this.socket = null
			}

			return
		}

		if (sock.listenerCount('error') === 0) {
			sock.on('error', () => {})
		}

		let timer: NodeJS.Timeout | undefined
		let onClose: (() => void) | undefined
		const closePromise = new Promise<void>(resolve => {
			onClose = () => resolve()
			sock.once('close', onClose)
			timer = setTimeout(() => {
				try {
					sock.terminate()
				} catch {
					// ignore terminate errors on closing socket
				}

				resolve()
			}, 1500)
			timer.unref?.()
		})

		try {
			sock.close()
			await closePromise
		} finally {
			if (timer) {
				clearTimeout(timer)
			}

			if (onClose) {
				sock.off('close', onClose)
			}

			if (this.socket === sock) {
				this.socket = null
			}
		}
	}
	send(str: string | Uint8Array, cb?: (err?: Error) => void): boolean {
		if (!this.isOpen || !this.socket) {
			cb?.(new Error('WebSocket is not open'))
			return false
		}

		this.socket.send(str, cb)
		return true
	}
}
