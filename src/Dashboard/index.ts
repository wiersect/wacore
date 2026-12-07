import type { IncomingMessage, ServerResponse } from 'node:http'
import { WIERSECT_NAME, WIERSECT_VERSION } from '../Branding'
import type { InspectorEntry } from '../Inspector'
import type { OutboxRecord } from '../Outbox'
import type { BaileysEventEmitter, BaileysEventMap, SocketStatus } from '../Types'

export type DashboardSnapshot = {
	status: SocketStatus | 'unknown'
	user?: { id?: string; name?: string; lid?: string } | null
	uptimeSec: number
	queueSize: number
	queuePending: number
	metrics?: {
		messagesIn?: number
		messagesOut?: number
		errors?: number
		latencyP50Ms?: number
		latencyP95Ms?: number
	}
	outboxStats?: { pending: number; sent: number; dead: number }
	deadLetters?: OutboxRecord[]
	recentEntries?: InspectorEntry[]
	apiTokenQuery?: string
	/** Optional live QR SVG markup rendered when awaiting WhatsApp pairing */
	qrSvg?: string
}

const escapeHtml = (input: string): string =>
	input
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')

/**
 * Renders a self-contained, zero-dependency Dark-Mode Web Admin Control Panel HTML5 page
 * for `@wiersect/wacore`, wired directly to `/events` (SSE), `/send/text`, and `/outbox/retry`.
 */
export const renderWiersectDashboardHtml = (snap: DashboardSnapshot): string => {
	const mem = process.memoryUsage()
	const heapMb = (mem.heapUsed / (1024 * 1024)).toFixed(1)
	const rssMb = (mem.rss / (1024 * 1024)).toFixed(1)
	const tokenParam = snap.apiTokenQuery ? `?token=${encodeURIComponent(snap.apiTokenQuery)}` : ''
	const statusStr = String(snap.status ?? 'unknown')
	const statusColor = statusStr === 'open' ? '#22c55e' : statusStr === 'connecting' ? '#f59e0b' : '#ef4444'
	const userLabel = snap.user?.id ? `${snap.user.name ? `${snap.user.name} · ` : ''}${snap.user.id}` : 'Not Paired'

	const entriesHtml = (snap.recentEntries ?? [])
		.slice(-20)
		.reverse()
		.map(
			e =>
				`<tr><td>#${e.seq}</td><td><span class="tag">${escapeHtml(e.kind)}</span></td><td>${escapeHtml(e.jid ?? '-')}</td><td>${escapeHtml(e.summary)}</td></tr>`
		)
		.join('')

	const dlqHtml = (snap.deadLetters ?? [])
		.slice(0, 10)
		.map(
			job =>
				`<tr><td><code>${escapeHtml(job.id)}</code></td><td>${escapeHtml(job.jid)}</td><td>${escapeHtml(job.lastError ?? '-')}</td><td><button class="btn-sm js-retry-btn" data-job-id="${escapeHtml(job.id)}">Retry</button></td></tr>`
		)
		.join('')

	const qrCardHtml = snap.qrSvg
		? `<div class="card" style="margin-bottom:16px;text-align:center"><h3 style="margin-top:0">Scan Pairing QR</h3><div style="display:inline-block;background:#fff;padding:12px;border-radius:10px"><img src="/qr.svg${escapeHtml(tokenParam)}" alt="Pairing QR" style="display:block;max-width:260px;height:auto" /></div><div style="font-size:12px;color:var(--muted);margin-top:8px">Endpoints: <code>/qr.svg</code> · <code>/qr.png</code></div></div>`
		: ''

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(WIERSECT_NAME)} v${escapeHtml(WIERSECT_VERSION)} — Control Plane</title>
<style>
:root{color-scheme:dark;--bg:#0b1020;--card:#131a2e;--border:#233052;--text:#e5ecff;--muted:#94a3b8;--accent:#38bdf8;}
*{box-sizing:border-box;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;}
body{margin:0;background:var(--bg);color:var(--text);padding:24px;line-height:1.5;}
.wrap{max-width:1120px;margin:0 auto;}
.header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px;border-bottom:1px solid var(--border);padding-bottom:16px;}
.badge{display:inline-flex;align-items:center;gap:8px;padding:6px 12px;border-radius:999px;background:var(--card);border:1px solid var(--border);font-size:13px;}
.dot{width:10px;height:10px;border-radius:50%;background:${statusColor};display:inline-block;}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:12px;margin-bottom:20px;}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px;}
.kpi-label{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;}
.kpi-val{font-size:24px;font-weight:700;margin-top:4px;}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px;}
@media(max-width:860px){.cols{grid-template-columns:1fr;}}
input,textarea{width:100%;padding:10px;border-radius:8px;border:1px solid var(--border);background:#0c1326;color:var(--text);margin-top:6px;margin-bottom:10px;}
button{background:var(--accent);color:#04101f;font-weight:700;border:none;border-radius:8px;padding:10px 16px;cursor:pointer;}
.btn-sm{padding:4px 10px;font-size:12px;}
table{width:100%;border-collapse:collapse;font-size:13px;}
th,td{text-align:left;padding:8px;border-bottom:1px solid var(--border);}
th{color:var(--muted);font-weight:600;}
.tag{background:#1d2b4d;color:#93c5fd;padding:2px 8px;border-radius:6px;font-size:11px;}
#sse-log{max-height:220px;overflow:auto;font-family:ui-monospace,monospace;font-size:12px;background:#080d1a;padding:10px;border-radius:8px;border:1px solid var(--border);}
</style>
</head>
<body>
<div class="wrap">
  <div class="header">
    <div>
      <h1 style="margin:0;font-size:22px;">${escapeHtml(WIERSECT_NAME)} <span style="color:var(--accent)">v${escapeHtml(WIERSECT_VERSION)}</span></h1>
      <div style="font-size:13px;color:var(--muted);margin-top:2px;">Account: ${escapeHtml(userLabel)} · Memory: ${heapMb}MB heap / ${rssMb}MB RSS · Uptime: ${snap.uptimeSec}s</div>
    </div>
    <div class="badge"><span class="dot"></span>Status: <strong>${escapeHtml(statusStr)}</strong></div>
  </div>

  <div class="grid">
    <div class="card"><div class="kpi-label">Messages In</div><div class="kpi-val">${snap.metrics?.messagesIn ?? 0}</div></div>
    <div class="card"><div class="kpi-label">Messages Out</div><div class="kpi-val">${snap.metrics?.messagesOut ?? 0}</div></div>
    <div class="card"><div class="kpi-label">Send Queue</div><div class="kpi-val">${snap.queueSize} / ${snap.queuePending}</div></div>
    <div class="card"><div class="kpi-label">Outbox (P/S/D)</div><div class="kpi-val">${snap.outboxStats?.pending ?? 0} / ${snap.outboxStats?.sent ?? 0} / ${snap.outboxStats?.dead ?? 0}</div></div>
    <div class="card"><div class="kpi-label">Errors</div><div class="kpi-val">${snap.metrics?.errors ?? 0}</div></div>
  </div>
  ${qrCardHtml}

  <div class="cols">
    <div class="card">
      <h3 style="margin-top:0">Quick Send Message</h3>
      <label class="kpi-label">Recipient JID</label>
      <input id="jid" placeholder="6281234567890@s.whatsapp.net" />
      <label class="kpi-label">Text</label>
      <textarea id="txt" rows="3" placeholder="Hello from @wiersect/wacore dashboard!"></textarea>
      <button id="send-btn" type="button">Send Text</button>
      <span id="send-res" style="margin-left:10px;font-size:13px;color:var(--muted)"></span>
    </div>
    <div class="card">
      <h3 style="margin-top:0">Live SSE Event Stream</h3>
      <div id="sse-log">Connecting to /events...</div>
    </div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <h3 style="margin-top:0">Dead-Letter Outbox Queue</h3>
    <table><thead><tr><th>Job ID</th><th>JID</th><th>Last Error</th><th>Action</th></tr></thead>
    <tbody>${dlqHtml || '<tr><td colspan="4" style="color:var(--muted)">No dead-letter jobs.</td></tr>'}</tbody></table>
  </div>

  <div class="card">
    <h3 style="margin-top:0">Flight Recorder Timeline</h3>
    <table><thead><tr><th>Seq</th><th>Kind</th><th>JID</th><th>Summary</th></tr></thead>
    <tbody>${entriesHtml || '<tr><td colspan="4" style="color:var(--muted)">No flight recorder events yet.</td></tr>'}</tbody></table>
  </div>
</div>
<script>
const tokenQuery = ${JSON.stringify(tokenParam).replace(/</g, '\\u003c')};
const logEl = document.getElementById('sse-log');
function appendLog(kind, data) {
  if (!logEl) return;
  const row = document.createElement('div');
  row.textContent = new Date().toISOString() + (kind ? ' [' + kind + '] ' : ' ') + data;
  logEl.prepend(row);
  while (logEl.children.length > 200) {
    logEl.lastElementChild.remove();
  }
}
try {
  const es = new EventSource('/events' + tokenQuery);
  es.addEventListener('message', (ev) => appendLog('message', ev.data));
  es.addEventListener('connection.update', (ev) => appendLog('connection.update', ev.data));
  es.addEventListener('call', (ev) => appendLog('call', ev.data));
  es.addEventListener('ready', () => { if (logEl) logEl.textContent = 'Connected to live SSE stream.\\n'; });
} catch {}
async function sendQuick() {
  const jid = document.getElementById('jid').value.trim();
  const text = document.getElementById('txt').value;
  const out = document.getElementById('send-res');
  const res = await fetch('/send/text' + tokenQuery, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jid, text })
  });
  const data = await res.json();
  out.textContent = data.ok ? 'Sent! ID: ' + (data.id || 'ok') : 'Error: ' + data.error;
}
async function retryJob(id) {
  await fetch('/outbox/retry' + tokenQuery, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id })
  });
  location.reload();
}
const sendBtn = document.getElementById('send-btn');
if (sendBtn) {
  sendBtn.addEventListener('click', () => { void sendQuick(); });
}
document.addEventListener('click', (ev) => {
  const target = ev.target;
  const btn = target && target.closest ? target.closest('.js-retry-btn') : null;
  if (btn && btn.dataset && btn.dataset.jobId) {
    void retryJob(btn.dataset.jobId);
  }
});
</script>
</body>
</html>`
}

/**
 * Zero-dependency Server-Sent Events (SSE) broadcaster for live dashboards and external web UIs.
 */
export class WiersectSseHub {
	private readonly clients = new Set<ServerResponse>()

	get clientCount(): number {
		return this.clients.size
	}

	subscribe(req: IncomingMessage, res: ServerResponse): void {
		res.writeHead(200, {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache',
			Connection: 'keep-alive'
		})
		res.write(`event: ready\ndata: ${JSON.stringify({ engine: WIERSECT_NAME, version: WIERSECT_VERSION })}\n\n`)
		this.clients.add(res)
		req.on('close', () => {
			this.clients.delete(res)
		})
	}

	broadcast(event: string, data: unknown): void {
		if (this.clients.size === 0) {
			return
		}

		const safeEvent = event.replace(/[\r\n]+/g, ' ').trim() || 'message'
		const frame = `event: ${safeEvent}\ndata: ${JSON.stringify(
			{ event: safeEvent, timestamp: Date.now(), data },
			(_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)
		)}\n\n`
		for (const client of this.clients) {
			try {
				client.write(frame)
			} catch {
				this.clients.delete(client)
			}
		}
	}

	bind(ev: Pick<BaileysEventEmitter, 'on' | 'off'>): () => void {
		const onConnection = (update: BaileysEventMap['connection.update']) => {
			this.broadcast('connection.update', {
				connection: update.connection,
				hasQr: Boolean(update.qr),
				isNewLogin: update.isNewLogin
			})
		}

		const onMessages = ({ type, messages }: BaileysEventMap['messages.upsert']) => {
			for (const msg of messages) {
				this.broadcast('message', {
					type,
					id: msg.key?.id,
					jid: msg.key?.remoteJid,
					fromMe: Boolean(msg.key?.fromMe)
				})
			}
		}

		const onCall = (calls: BaileysEventMap['call']) => {
			this.broadcast(
				'call',
				calls.map(c => ({ id: c.id, from: c.from, status: c.status, isVideo: Boolean(c.isVideo) }))
			)
		}

		ev.on('connection.update', onConnection)
		ev.on('messages.upsert', onMessages)
		ev.on('call', onCall)

		return () => {
			ev.off('connection.update', onConnection)
			ev.off('messages.upsert', onMessages)
			ev.off('call', onCall)
		}
	}

	closeAll(): void {
		for (const client of this.clients) {
			client.end()
		}

		this.clients.clear()
	}
}

export const createSseHub = (): WiersectSseHub => new WiersectSseHub()
