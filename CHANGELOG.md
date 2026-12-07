# Changelog

## 2.0.0 (2026-12-07)

### Major Platform & Security Architecture Upgrade

* **Encrypted Session Vault (`@wiersect/wacore/vault`)**: Zero-dependency `scrypt` + `AES-256-GCM` binary session vault (`WVAC` v2 container with 40-byte header bound as GCM AAD, atomic writes, key-zeroization, and `rotateVaultPassphrase`), integrated directly into `useWiersectAuthState` / `connectWiersect` with automatic folder-to-vault migration.
* **SQLite Persistent Store with Message Search (`@wiersect/wacore/store`)**: New WAL-mode `WiersectSqliteStore` (`createWiersectSqliteStore` & `connectWiersect({ store: './store.db' })`) with `searchMessages()`, `getChatHistory()`, `getStats()`, `maxMessagesPerChat` pruning, and `getMessage` Signal retry decryption.
* **Conversational Wizard & Scene Engine (`@wiersect/wacore/scenes`)**: `createWizardScene` & `createWiersectStage` with per-`(chat, sender)` isolated state, `ctx.scene.enter()`/`leave()`/`reenter()`, `ctx.wizard.next()`/`back()`/`selectStep()`, TTL expiration, and cancel escapes.
* **Multi-Account Fleet / Cluster Manager (`@wiersect/wacore/fleet`)**: `WiersectFleet` (`createWiersectFleet`) orchestrating multiple WhatsApp bots in one process with a unified event bus, `'round-robin'` / `'least-busy'` outbound routing, and automatic failover.
* **Signed Webhooks & Zero-Dep Embedded REST Bridge (`@wiersect/wacore/bridge`)**: `WiersectWebhookDispatcher` with `HMAC-SHA256` signatures (`X-Wiersect-Signature`, `verifyWebhookSignature` via `crypto.timingSafeEqual`), retries & dead-letter callbacks, plus `WiersectHttpBridge` (`GET /health`, `GET /metrics`, `POST /send/text`, `POST /send/interactive`, `POST /send/sticker`) with constant-time Bearer/API-Key auth.
* **Plugin System & Official Shield Plugins (`@wiersect/wacore/plugins`)**: `defineWiersectPlugin` + `client.register(plugin)` lifecycle management, shipping with built-in `antiCallPlugin`, `moderationPlugin` (anti-group-link, banned regex, sliding-window anti-flood with delete/warn/kick), and `autoReadPlugin`.
* **Zero-Dep 5-Field Cron & Broadcast Scheduler (`@wiersect/wacore/scheduler`)**: `matchesCron`, `WiersectScheduler` (`scheduleCron`, `scheduleOnce`, `scheduleMessage`), and paced `client.broadcast()` with jitter, progress callbacks, and `AbortSignal`.
* **Priority / Per-Chat Queue v2 & Live Telemetry (`@wiersect/wacore/queue`, `@wiersect/wacore/telemetry`)**: `high`/`normal`/`low` priority lanes, `perChatMinDelayMs` fair cooldown, exponential backoff retries, plus `WiersectTelemetry` latency percentiles (`p50`/`p95`/`avg`) and Prometheus text exposition (`toPrometheusText`).
* **20 Modular ESM Subpath Exports**: Zero additional runtime npm dependencies added.

---

## 1.0.0 (2026-12-07)

### Initial Release — `@wiersect/wacore`

* **Modular Engine Architecture**: Clean standalone package with 13 ESM subpath exports (`@wiersect/wacore`, `/client`, `/branding`, `/interactive`, `/media`, `/pairing`, `/queue`, `/store`, `/collector`, `/lifecycle`, `/serializer`, `/router`, `/session`).
* **Interactive Messaging & Fluent Builders**: Native Flow, Legacy Buttons, List Messages, Carousel Cards, Template Buttons, `<biz>` / `<bot biz_bot="1">` stanza injection, `getButtonResponse` parser, plus declarative `Buttons`, `createSections`, `createInteractive`, and `createCarousel`.
* **Rich Media Suite**: Multi-item photo/video albums (`sendAlbumMessage` & `sendMessage({ album: [...] })`), private & group Status Mentions (`sendStatusMentionMessage`), and pure zero-dependency WebP Sticker EXIF injection/extraction + optional `sharp` image conversion (`sendStickerMessage`).
* **Message Serializer & Command Router**: `serializeMessage` (`m.reply`, `m.react`, `m.edit`, `m.delete`, `m.pin`, `m.unpin`, `m.download`, `m.quoted`) and `WiersectRouter` with middleware pipelines, `command`, `action`, `hears`, `onMedia`, and built-in `Filters` (`groupOnly`, `privateOnly`, `fromUsers`, `cooldown`).
* **Unified Session & Lifecycle**: `useWiersectAuthState` / `connectWiersect` supporting `:memory:`, multi-file folder, and single-file WAL SQLite (with automatic folder migration), `createSmartReconnectPolicy`, `WiersectSendQueue` anti-spam pacing + typing simulation, `createWiersectStore`, and async collectors (`awaitMessage`, `awaitButton`, `awaitPollVote`).
* **Branding & Custom Pairing**: `@wiersect/wacore` terminal banners, structured Pino engine logger, pairing-safe `Browsers.wiersect('Chrome')`, and 8-character custom pairing code normalization.
