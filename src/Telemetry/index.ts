import { getButtonResponse } from '../Interactive/parser'
import { unwrapMessageContent } from '../Serializer'
import type { BaileysEventEmitter, BaileysEventMap } from '../Types'
import { getContentType } from '../Utils/messages'

export type TelemetryExtraContext = {
	queueSize?: number
	queuePending?: number
	connectionStatus?: string
}

export type LatencySummary = {
	count: number
	avgMs: number
	p50Ms: number
	p95Ms: number
	maxMs: number
}

export type WiersectTelemetrySnapshot = {
	startedAt: string
	uptimeSec: number
	messagesReceived: number
	messagesSent: number
	messagesByType: Record<string, number>
	buttonClicks: number
	commandsExecuted: number
	commandErrors: number
	reconnectCount: number
	callsReceived: number
	commandLatency: LatencySummary
	memoryRssBytes: number
	heapUsedBytes: number
	queueSize: number
	queuePending: number
	connectionStatus: string
}

const MAX_LATENCY_SAMPLES = 512

const computeLatencySummary = (samples: number[]): LatencySummary => {
	if (samples.length === 0) {
		return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 }
	}

	const sorted = [...samples].sort((a, b) => a - b)
	const sum = sorted.reduce((acc, v) => acc + v, 0)
	const pickPercentile = (p: number) => {
		const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))
		return Number(sorted[idx]!.toFixed(2))
	}

	return {
		count: sorted.length,
		avgMs: Number((sum / sorted.length).toFixed(2)),
		p50Ms: pickPercentile(0.5),
		p95Ms: pickPercentile(0.95),
		maxMs: Number(sorted[sorted.length - 1]!.toFixed(2))
	}
}

/**
 * Real-time metrics collector & Prometheus exporter for `@wiersect/wacore`.
 */
export class WiersectTelemetry {
	readonly startedAt = new Date()
	private messagesReceived = 0
	private messagesSent = 0
	private buttonClicks = 0
	private commandsExecuted = 0
	private commandErrors = 0
	private reconnectCount = 0
	private callsReceived = 0
	private lastConnectionStatus = 'closed'
	private readonly messagesByType: Record<string, number> = {}
	private readonly latencySamples: number[] = []

	recordOutgoing(count = 1): void {
		this.messagesSent += count
	}

	recordCommandLatency(durationMs: number): void {
		this.commandsExecuted++
		if (this.latencySamples.length >= MAX_LATENCY_SAMPLES) {
			this.latencySamples.shift()
		}

		this.latencySamples.push(Math.max(0, durationMs))
	}

	recordError(): void {
		this.commandErrors++
	}

	recordReconnect(): void {
		this.reconnectCount++
	}

	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onUpsert = ({ messages, type }: BaileysEventMap['messages.upsert']) => {
			if (type !== 'notify') {
				return
			}

			for (const msg of messages) {
				if (!msg.message || msg.key.fromMe) {
					continue
				}

				this.messagesReceived++
				const unwrapped = unwrapMessageContent(msg.message).content
				const msgType = getContentType(unwrapped) ?? 'unknown'
				this.messagesByType[msgType] = (this.messagesByType[msgType] ?? 0) + 1

				if (getButtonResponse(msg.message)) {
					this.buttonClicks++
				}
			}
		}

		const onConnection = (update: BaileysEventMap['connection.update']) => {
			if (update.connection) {
				if (update.connection === 'connecting' && this.lastConnectionStatus === 'close') {
					this.reconnectCount++
				}

				this.lastConnectionStatus = update.connection
			}
		}

		const onCall = (calls: BaileysEventMap['call']) => {
			this.callsReceived += calls.length
		}

		ev.on('messages.upsert', onUpsert)
		ev.on('connection.update', onConnection)
		ev.on('call', onCall)

		return () => {
			ev.off('messages.upsert', onUpsert)
			ev.off('connection.update', onConnection)
			ev.off('call', onCall)
		}
	}

	getSnapshot(extra: TelemetryExtraContext = {}): WiersectTelemetrySnapshot {
		const mem = process.memoryUsage()
		return {
			startedAt: this.startedAt.toISOString(),
			uptimeSec: Number(((Date.now() - this.startedAt.getTime()) / 1000).toFixed(2)),
			messagesReceived: this.messagesReceived,
			messagesSent: this.messagesSent,
			messagesByType: { ...this.messagesByType },
			buttonClicks: this.buttonClicks,
			commandsExecuted: this.commandsExecuted,
			commandErrors: this.commandErrors,
			reconnectCount: this.reconnectCount,
			callsReceived: this.callsReceived,
			commandLatency: computeLatencySummary(this.latencySamples),
			memoryRssBytes: mem.rss,
			heapUsedBytes: mem.heapUsed,
			queueSize: extra.queueSize ?? 0,
			queuePending: extra.queuePending ?? 0,
			connectionStatus: extra.connectionStatus ?? this.lastConnectionStatus
		}
	}

	/**
	 * Formats all live engine metrics into standard Prometheus text exposition format (`text/plain; version=0.0.4`).
	 */
	toPrometheusText(prefix = 'wiersect_wacore', extra: TelemetryExtraContext = {}): string {
		const cleanedPrefix = prefix.trim().replace(/[^a-zA-Z0-9_:]/g, '_')
		const metricPrefix = !cleanedPrefix
			? 'wiersect_wacore'
			: /^[0-9]/.test(cleanedPrefix)
				? `_${cleanedPrefix}`
				: cleanedPrefix
		const snap = this.getSnapshot(extra)
		const lines: string[] = [
			`# HELP ${metricPrefix}_uptime_seconds Engine uptime in seconds`,
			`# TYPE ${metricPrefix}_uptime_seconds gauge`,
			`${metricPrefix}_uptime_seconds ${snap.uptimeSec}`,
			`# HELP ${metricPrefix}_messages_received_total Total incoming live messages processed`,
			`# TYPE ${metricPrefix}_messages_received_total counter`,
			`${metricPrefix}_messages_received_total ${snap.messagesReceived}`,
			`# HELP ${metricPrefix}_messages_sent_total Total outgoing messages dispatched`,
			`# TYPE ${metricPrefix}_messages_sent_total counter`,
			`${metricPrefix}_messages_sent_total ${snap.messagesSent}`,
			`# HELP ${metricPrefix}_button_clicks_total Total interactive button/list replies received`,
			`# TYPE ${metricPrefix}_button_clicks_total counter`,
			`${metricPrefix}_button_clicks_total ${snap.buttonClicks}`,
			`# HELP ${metricPrefix}_commands_executed_total Total routed commands executed`,
			`# TYPE ${metricPrefix}_commands_executed_total counter`,
			`${metricPrefix}_commands_executed_total ${snap.commandsExecuted}`,
			`# HELP ${metricPrefix}_command_errors_total Total unhandled command/router errors`,
			`# TYPE ${metricPrefix}_command_errors_total counter`,
			`${metricPrefix}_command_errors_total ${snap.commandErrors}`,
			`# HELP ${metricPrefix}_command_latency_p95_ms 95th percentile command execution latency in milliseconds`,
			`# TYPE ${metricPrefix}_command_latency_p95_ms gauge`,
			`${metricPrefix}_command_latency_p95_ms ${snap.commandLatency.p95Ms}`,
			`# HELP ${metricPrefix}_reconnects_total Total reconnect attempts observed`,
			`# TYPE ${metricPrefix}_reconnects_total counter`,
			`${metricPrefix}_reconnects_total ${snap.reconnectCount}`,
			`# HELP ${metricPrefix}_calls_received_total Total incoming call events received`,
			`# TYPE ${metricPrefix}_calls_received_total counter`,
			`${metricPrefix}_calls_received_total ${snap.callsReceived}`,
			`# HELP ${metricPrefix}_queue_size Current number of queued outgoing messages`,
			`# TYPE ${metricPrefix}_queue_size gauge`,
			`${metricPrefix}_queue_size ${snap.queueSize}`,
			`# HELP ${metricPrefix}_memory_rss_bytes Resident set size in bytes`,
			`# TYPE ${metricPrefix}_memory_rss_bytes gauge`,
			`${metricPrefix}_memory_rss_bytes ${snap.memoryRssBytes}`,
			`# HELP ${metricPrefix}_messages_by_type_total Total incoming live messages processed by content type`,
			`# TYPE ${metricPrefix}_messages_by_type_total counter`
		]

		for (const [type, count] of Object.entries(snap.messagesByType)) {
			const safeType = type.replace(/[^a-zA-Z0-9_]/g, '_')
			lines.push(`${metricPrefix}_messages_by_type_total{type="${safeType}"} ${count}`)
		}

		return `${lines.join('\n')}\n`
	}
}

export const createWiersectTelemetry = (): WiersectTelemetry => new WiersectTelemetry()
