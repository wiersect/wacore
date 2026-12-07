# @wiersect/wacore

Modular, zero-backdoor **WhatsApp Multi-Device TypeScript Platform (v2.1.0)** — built for production bots, multi-account fleets, and automation backends with **24 ESM subpath exports** and zero bloat.

> Distributed under the **MIT License**. See [LICENSE](./LICENSE).

---

## What's Inside (v2.1.0)

- **Domain Coordinators (`@wiersect/wacore/coordinators`)**: Ergonomic domain-separated namespaces (`client.messages`, `client.groups`, `client.newsletters`, `client.communities`, `client.profile`, `client.privacy`, `client.presence`, `client.statusCoordinator`, `client.business`) built directly into `WiersectClient`.
- **Zero-Dep RESP2 TCP/TLS Redis (`@wiersect/wacore/redis`)**: Built-in `WiersectRespClient` over `node:net`/`node:tls`, multi-tenant `useRedisAuthState`, and L1-cached `WiersectRedisStore` with automatic `redis://` & `rediss://` routing in `connectWiersect()`.
- **Write-Behind & Composite Multi-Backend Persistence (`@wiersect/wacore/persistence`)**: `createWriteBehindAuthState` (read-through hot cache + coalesced async flush) and `createCompositeAuthState` (route sensitive keys to AES-256-GCM Vault and high-churn keys to Redis/SQLite).
- **In-Process Offline Test Harness (`@wiersect/wacore/testing`)**: `createWiersectTestHarness` for deterministic testing of routers, scenes, interactive buttons, polls, anti-call, and moderation plugins with zero network calls.
- **Encrypted Session Vault (`@wiersect/wacore/vault`)**: Zero-dependency `scrypt` + `AES-256-GCM` authenticated binary vault (`WVAC` v2 with header AAD binding, atomic writes, key zeroization, passphrase rotation & folder migration).
- **SQLite Persistent Store (`@wiersect/wacore/store`)**: Both bounded JSON `WiersectMemoryStore` and WAL-mode `WiersectSqliteStore` (`searchMessages`, `getChatHistory`, `getStats`, `getMessage` retry decryption).
- **Conversational Wizard Scenes (`@wiersect/wacore/scenes`)**: Multi-step `createWizardScene` + `createWiersectStage` with per-user state, TTL expiration, cancel escapes, and seamless router integration.
- **Multi-Account Fleet (`@wiersect/wacore/fleet`)**: Run & orchestrate multiple WhatsApp numbers in one process with a unified event bus, `round-robin` / `least-busy` load balancing, and automatic failover.
- **Signed Webhooks & Embedded REST Bridge (`@wiersect/wacore/bridge`)**: `HMAC-SHA256` signed outbound webhooks (`timingSafeEqual` verification, retries, dead-letter) + zero-dep `node:http` REST/Health/Prometheus server (`/health`, `/metrics`, `/send/text`, `/send/interactive`, `/send/sticker`).
- **Plugin System & Shield Plugins (`@wiersect/wacore/plugins`)**: `defineWiersectPlugin` + built-in `antiCallPlugin`, `moderationPlugin` (anti-group-link, banned regex, sliding-window anti-flood with delete/warn/kick), and `autoReadPlugin`.
- **5-Field Cron & Broadcast Scheduler (`@wiersect/wacore/scheduler`)**: Pure zero-dep cron matcher (`scheduleCron`, `scheduleOnce`, `scheduleMessage`) and safe jitter-paced `client.broadcast()`.
- **Priority Anti-Spam Queue & Prometheus Telemetry (`@wiersect/wacore/queue`, `@wiersect/wacore/telemetry`)**: `high`/`normal`/`low` lanes, per-chat cooldowns, exponential retry backoff, latency percentiles (`p50`/`p95`), and `toPrometheusText()`.
- **Interactive UI, Fluent Builders, Sticker EXIF, Albums & Status Mentions**: `Buttons`, `createSections`, `createInteractive`, `createCarousel`, pure Buffer RIFF/WebP Sticker EXIF engine (`sendSticker`), `sendAlbum`, `sendStatusMention`, `serializeMessage`, `WiersectRouter`, 8-char custom pairing, and `awaitMessage`/`awaitButton`/`awaitPollVote`.

---

## Installation

```bash
# Install directly from the GitHub Release tarball (recommended)
npm install https://github.com/wiersect/wacore/releases/download/v2.1.0/wiersect-wacore-2.1.0.tgz

# Or from npm (once published)
npm install @wiersect/wacore
```

---

## Modular Subpath Exports (24 Entrypoints)

| Import Path | Highlights |
| --- | --- |
| `@wiersect/wacore` | Full platform API + `connectWiersect`, `createWiersectClient`, `makeWASocket` |
| `@wiersect/wacore/client` | `connectWiersect`, `createWiersectClient`, `WiersectClient` |
| `@wiersect/wacore/coordinators` | `createWiersectCoordinators` (`messages`, `groups`, `newsletters`, `communities`, `profile`, `privacy`, `presence`, `status`, `business`) |
| `@wiersect/wacore/redis` | Zero-dep `WiersectRespClient`, `createRespRedisClient`, `useRedisAuthState`, `WiersectRedisStore` |
| `@wiersect/wacore/persistence` | `createWriteBehindAuthState`, `createCompositeAuthState` |
| `@wiersect/wacore/testing` | `createWiersectTestHarness` (in-process offline test harness) |
| `@wiersect/wacore/vault` | `useEncryptedVaultAuthState`, `encryptVaultPayload`, `decryptVaultPayload`, `rotateVaultPassphrase` |
| `@wiersect/wacore/session` | `useWiersectAuthState` (`:memory:`, `redis://`, `.vault`, `.db` SQLite, folder), `useMemoryAuthState` |
| `@wiersect/wacore/store` | `WiersectSqliteStore`, `createWiersectSqliteStore`, `WiersectMemoryStore`, `createWiersectStore` |
| `@wiersect/wacore/scenes` | `createWizardScene`, `createWiersectStage`, `WiersectStage` |
| `@wiersect/wacore/fleet` | `WiersectFleet`, `createWiersectFleet` |
| `@wiersect/wacore/bridge` | `WiersectWebhookDispatcher`, `verifyWebhookSignature`, `WiersectHttpBridge`, `createWiersectBridge` |
| `@wiersect/wacore/plugins` | `defineWiersectPlugin`, `antiCallPlugin`, `moderationPlugin`, `autoReadPlugin` |
| `@wiersect/wacore/scheduler` | `WiersectScheduler`, `createWiersectScheduler`, `matchesCron` |
| `@wiersect/wacore/telemetry` | `WiersectTelemetry`, `createWiersectTelemetry` (JSON + Prometheus) |
| `@wiersect/wacore/serializer` | `serializeMessage`, `unwrapMessageContent`, `extractMessageText` |
| `@wiersect/wacore/router` | `WiersectRouter`, `createWiersectRouter`, `Filters` |
| `@wiersect/wacore/interactive` | `Buttons`, `createSections`, `createInteractive`, `createCarousel`, `getButtonResponse` |
| `@wiersect/wacore/media` | `sendStickerMessage`, `injectStickerExif`, `extractStickerExif`, `sendAlbumMessage`, `sendStatusMentionMessage` |
| `@wiersect/wacore/queue` | Priority `WiersectSendQueue` (`high`/`normal`/`low`, per-chat cooldown, retries) |
| `@wiersect/wacore/collector` | `createMessageCollector`, `awaitMessage`, `awaitButton`, `awaitPollVote`, `parsePollVotes` |
| `@wiersect/wacore/pairing` | `requestCustomPairingCode`, `normalizePhoneNumber`, `normalizeCustomPairingCode` |
| `@wiersect/wacore/lifecycle` | `createSmartReconnectPolicy` |
| `@wiersect/wacore/branding` | `renderWiersectBanner`, `printWiersectBanner`, `formatPairingBanner`, `createWiersectLogger` |

---

## Quick Start (v2.1.0)

```ts
import {
	antiCallPlugin,
	connectWiersect,
	createInteractive,
	createWiersectStage,
	createWizardScene,
	moderationPlugin
} from '@wiersect/wacore'

// Multi-step conversational onboarding wizard
const onboarding = createWizardScene(
	'onboarding',
	async ctx => {
		await ctx.reply('Siapa nama kamu?')
		ctx.wizard.next()
	},
	async ctx => {
		ctx.wizard.state.name = ctx.text
		await ctx.reply(`Halo ${ctx.text}! Selamat datang di @wiersect/wacore v2.1.`)
		ctx.scene.leave()
	}
)

const stage = createWiersectStage([onboarding], { ttlMs: 120_000 })

const client = await connectWiersect({
	// Supports AES-256-GCM Vault, 'redis://...', './session.db' (SQLite), folder, or ':memory:'
	session: {
		type: 'vault',
		filePath: './wiersect.vault',
		passphrase: process.env.VAULT_PASSPHRASE || 'change-me-in-prod'
	},
	// Supports './store.db' (SQLite), 'redis://...' (Redis), or in-memory/JSON store
	store: './wiersect-store.db',
	stage,
	showBanner: true,
	antiSpam: { minDelayMs: 500, jitterMs: 250, perChatMinDelayMs: 800, maxRetries: 2 },
	autoReconnect: { maxAttempts: 10, baseDelayMs: 1_500 },
	plugins: [
		antiCallPlugin({ replyMessage: 'Maaf, nomor bot tidak menerima panggilan.' }),
		moderationPlugin({ antiGroupLink: true, maxMessagesInWindow: 6, windowMs: 5_000, action: 'delete' })
	],
	bridge: { apiKey: process.env.BRIDGE_API_KEY, port: 3000 }
})

client.router.command('daftar', async ctx => {
	await (ctx as { scene?: { enter: (id: string) => Promise<void> } }).scene?.enter('onboarding')
})

client.router.command('menu', async ctx => {
	await client.presence.simulateTyping(ctx.chat, 300)
	const menu = createInteractive()
		.title('@wiersect/wacore v2.1.0')
		.body('Pilih fitur:')
		.quickReply('Daftar Wizard', 'btn_register')
		.copy('Salin Package', '@wiersect/wacore')
	await client.messages.sendInteractive(ctx.chat, menu, { quoted: ctx.raw })
})

// Start embedded /health, /metrics (Prometheus), and /send/* REST bridge
await client.bridge?.start()
```

### Composite Multi-Backend Persistence & Offline Test Harness

```ts
import {
	createCompositeAuthState,
	createWiersectTestHarness,
	createWriteBehindAuthState,
	useWiersectAuthState
} from '@wiersect/wacore'

// Split sensitive Signal keys (Vault) from high-churn caches (Redis + Write-Behind)
const vaultAuth = await useWiersectAuthState({ type: 'vault', filePath: './creds.vault', passphrase: 'secret' })
const redisAuth = createWriteBehindAuthState(await useWiersectAuthState('redis://127.0.0.1:6379/0'))
const composite = createCompositeAuthState({
	credsBackend: vaultAuth,
	defaultKeysBackend: redisAuth,
	routes: { session: vaultAuth, 'identity-key': vaultAuth }
})

// Deterministic offline testing without connecting to WhatsApp servers
const harness = createWiersectTestHarness()
harness.client.router.command('ping', ctx => ctx.reply('Pong!'))
await harness.injectText('628111111111@s.whatsapp.net', '!ping')
console.log(harness.lastSent()?.content) // { text: 'Pong!' }
await harness.close()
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
