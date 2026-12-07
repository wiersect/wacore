# @wiersect/wacore

Modular, zero-backdoor **WhatsApp Multi-Device Enterprise TypeScript Platform (v3.0.0)** — built for AI agent integrations, high-throughput multi-tenant fleets, and crash-safe automation backends with **29 ESM subpath exports** and zero added runtime bloat.

> Distributed under the **MIT License**. See [LICENSE](./LICENSE).

---

## What's Inside (v3.0.0)

- **Embedded Zero-Dep MCP Server (`@wiersect/wacore/mcp`)**: Native Model Context Protocol JSON-RPC 2.0 server (`WiersectMcpServer`) exposing WhatsApp tools, telemetry/diagnostic resources, and prompts over `stdio`, Streamable HTTP + SSE, or unified `/mcp` on `WiersectHttpBridge`.
- **9 Unified Session Backends & Multi-DB Store Suite (`@wiersect/wacore/adapters`, `@wiersect/wacore/redis`, `@wiersect/wacore/vault`, `@wiersect/wacore/session`)**: `:memory:`, atomic folder, WAL SQLite, `AES-256-GCM` + `scrypt` Encrypted Vault, zero-dep RESP2 TCP/TLS Redis, PostgreSQL, MySQL/MariaDB, MongoDB/Document, and Edge HTTP KV — plus Write-Behind & Composite multi-backend routing (`@wiersect/wacore/persistence`).
- **Crash-Safe Durable Outbox, Circuit Breaker & Dedup Guard (`@wiersect/wacore/outbox`)**: WAL SQLite / in-memory transactional outbox (`client.sendDurable`, `Idempotency-Key` header in REST Bridge, Dead-Letter Queue replay), 3-state sliding `WiersectCircuitBreaker`, and bounded LRU+TTL inbound `WiersectDedupGuard`.
- **Blackbox Flight Recorder & Firewall Inspector (`@wiersect/wacore/inspector`)**: Bounded ring-buffer event recorder with automatic secret redaction, outbound/inbound DLP policy firewall guards, and `exportDiagnosticBundle()` (`GET /diagnostics`).
- **Domain Coordinators & Fluent Rich UI (`@wiersect/wacore/coordinators`, `@wiersect/wacore/interactive`, `@wiersect/wacore/contacts`)**: 9 domain coordinators (`messages`, `groups`, `newsletters`, `communities`, `profile`, `privacy`, `presence`, `status`, `business`), Interactive Buttons, Carousel Cards, WhatsApp Flows (`Buttons.flow`), Call Permission requests, and RFC 2426 vCard 3.0 Builder/Parser (`createVCard`, `parseVCard`).
- **Zero-Dep Media Engine (`@wiersect/wacore/media`)**: Pure-JS 64-bar PTT audio waveform generator (WAV PCM/Float, OggS, MP3), zero-dep WebP Sticker EXIF engine (`sendSticker`), multi-item Albums (`sendAlbum`), and Status Mentions (`sendStatusMention`).
- **Multi-Tenant Fleet, Scenes, Router, Shield Plugins, Cron & Chaos Test Harness (`@wiersect/wacore/fleet`, `@wiersect/wacore/testing`)**: `'round-robin'`, `'least-busy'`, `'sticky-jid'` consistent-hash affinity, and `'weighted'` fleet dispatch with automatic failover; Conversational Wizard Scenes; Command Router; Signed `HMAC-SHA256` Webhooks; Prometheus Telemetry; Chaos Fault Injection & loopback `createWiersectMockWsServer()`.

---

## Installation

```bash
# Install directly from the GitHub Release tarball (recommended)
npm install https://github.com/wiersect/wacore/releases/download/v3.0.0/wiersect-wacore-3.0.0.tgz

# Or from npm (once published)
npm install @wiersect/wacore
```

---

## Modular Subpath Exports (29 Entrypoints)

| Import Path | Highlights |
| --- | --- |
| `@wiersect/wacore` | Full platform API + `connectWiersect`, `createWiersectClient`, `makeWASocket` |
| `@wiersect/wacore/client` | `connectWiersect`, `createWiersectClient`, `WiersectClient` |
| `@wiersect/wacore/mcp` | Zero-dep `WiersectMcpServer` (`stdio`, Streamable HTTP/SSE, 9 WhatsApp tools, resources, prompts) |
| `@wiersect/wacore/adapters` | Multi-tenant PostgreSQL, MySQL, MongoDB/Document & Edge HTTP KV auth + store adapters |
| `@wiersect/wacore/outbox` | `WiersectDurableOutbox` (SQLite WAL & Memory), `WiersectCircuitBreaker`, `WiersectDedupGuard` |
| `@wiersect/wacore/inspector` | `WiersectInspector` flight recorder, secret redactor, outbound/inbound policy firewall & diagnostics |
| `@wiersect/wacore/contacts` | `createVCard`, `buildVCard`, `parseVCard` (RFC 2426 vCard 3.0 with WhatsApp `waid` JIDs) |
| `@wiersect/wacore/coordinators` | `createWiersectCoordinators` (`messages`, `groups`, `newsletters`, `communities`, `profile`, `privacy`, `presence`, `status`, `business`) |
| `@wiersect/wacore/redis` | Zero-dep `WiersectRespClient`, `createRespRedisClient`, `useRedisAuthState`, `WiersectRedisStore` |
| `@wiersect/wacore/persistence` | `createWriteBehindAuthState`, `createCompositeAuthState` |
| `@wiersect/wacore/testing` | `createWiersectTestHarness` (chaos fault injection) & `createWiersectMockWsServer` |
| `@wiersect/wacore/vault` | `useEncryptedVaultAuthState`, `encryptVaultPayload`, `decryptVaultPayload`, `rotateVaultPassphrase` |
| `@wiersect/wacore/session` | `useWiersectAuthState` (9 backends), `useMemoryAuthState` |
| `@wiersect/wacore/store` | `WiersectSqliteStore`, `createWiersectSqliteStore`, `WiersectMemoryStore`, `createWiersectStore` |
| `@wiersect/wacore/scenes` | `createWizardScene`, `createWiersectStage`, `WiersectStage` |
| `@wiersect/wacore/fleet` | `WiersectFleet` (`round-robin`, `least-busy`, `sticky-jid`, `weighted`, tag routing & failover) |
| `@wiersect/wacore/bridge` | `WiersectWebhookDispatcher`, `WiersectHttpBridge` (`/health`, `/metrics`, `/diagnostics`, `/mcp`, `/send/*`) |
| `@wiersect/wacore/plugins` | `defineWiersectPlugin`, `antiCallPlugin`, `moderationPlugin`, `autoReadPlugin` |
| `@wiersect/wacore/scheduler` | `WiersectScheduler`, `createWiersectScheduler`, `matchesCron` |
| `@wiersect/wacore/telemetry` | `WiersectTelemetry`, `createWiersectTelemetry` (JSON + Prometheus) |
| `@wiersect/wacore/serializer` | `serializeMessage`, `unwrapMessageContent`, `extractMessageText` |
| `@wiersect/wacore/router` | `WiersectRouter`, `createWiersectRouter`, `Filters` |
| `@wiersect/wacore/interactive` | `Buttons` (incl. `flow`, `callPermission`), `createSections`, `createInteractive`, `createCarousel` |
| `@wiersect/wacore/media` | Pure-JS 64-bar `computePureAudioWaveform`, `sendStickerMessage`, `injectStickerExif`, `sendAlbumMessage`, `sendStatusMentionMessage` |
| `@wiersect/wacore/queue` | Priority `WiersectSendQueue` (`high`/`normal`/`low`, per-chat cooldown, retries) |
| `@wiersect/wacore/collector` | `createMessageCollector`, `awaitMessage`, `awaitButton`, `awaitPollVote`, `parsePollVotes` |
| `@wiersect/wacore/pairing` | `requestCustomPairingCode`, `normalizePhoneNumber`, `normalizeCustomPairingCode` |
| `@wiersect/wacore/lifecycle` | `createSmartReconnectPolicy` |
| `@wiersect/wacore/branding` | `renderWiersectBanner`, `printWiersectBanner`, `formatPairingBanner`, `createWiersectLogger` |

---

## Quick Start (v3.0.0)

```ts
import {
	antiCallPlugin,
	connectWiersect,
	createInteractive,
	createSqliteOutboxStorage,
	createVCard,
	moderationPlugin
} from '@wiersect/wacore'

const client = await connectWiersect({
	session: {
		type: 'vault',
		filePath: './wiersect.vault',
		passphrase: process.env.VAULT_PASSPHRASE || 'change-me-in-prod'
	},
	store: './wiersect-store.db',
	showBanner: true,
	inspector: true,
	dedup: true,
	mcp: true,
	outbox: {
		storage: await createSqliteOutboxStorage('./wiersect-outbox.db'),
		defaultMaxAttempts: 5
	},
	antiSpam: { minDelayMs: 500, jitterMs: 250, perChatMinDelayMs: 800, maxRetries: 2 },
	autoReconnect: { maxAttempts: 10, baseDelayMs: 1_500 },
	plugins: [
		antiCallPlugin({ replyMessage: 'Maaf, nomor bot tidak menerima panggilan.' }),
		moderationPlugin({ antiGroupLink: true, maxMessagesInWindow: 6, windowMs: 5_000, action: 'delete' })
	],
	bridge: { apiKey: process.env.BRIDGE_API_KEY, port: 3000 }
})

// Outbound policy firewall guard
client.inspector?.addOutboundGuard('block-spam', ({ content }) => {
	const text = 'text' in content && typeof content.text === 'string' ? content.text : ''
	return text.includes('FORBIDDEN') ? { allowed: false, reason: 'Blocked content' } : true
})

// Crash-safe idempotent delivery
await client.sendDurable('6281234567890@s.whatsapp.net', { text: 'Order #9001 confirmed!' }, {
	idempotencyKey: 'order-9001-confirm'
})

// Rich vCard 3.0 contact card + WhatsApp Flow button
const supportCard = createVCard('Wiersect Support').organization('@wiersect/wacore').phone('+6281234567890')
await client.messages.sendContact('6281234567890@s.whatsapp.net', supportCard)

const flowCard = createInteractive()
	.title('@wiersect/wacore v3.0.0')
	.body('Buka formulir interaktif langsung di dalam WhatsApp:')
	.flow({ text: 'Isi Formulir', flowId: '1234567890', screen: 'WELCOME' })
await client.messages.sendInteractive('6281234567890@s.whatsapp.net', flowCard)

// Serves /health, /metrics, /diagnostics, /mcp (JSON-RPC 2.0 + SSE), and /send/* with Idempotency-Key
await client.bridge?.start()
```

---

## Development & Verification

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

See [Example/example-wiersect.ts](./Example/example-wiersect.ts) for a full runnable example.
