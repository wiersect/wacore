# Changelog

## 4.1.0 (2026-12-08)

### 100% Opt-In SentinelX Tools Ecosystem (`@wiersect/wacore/sentinelx` — 45 Subpath Exports)

* **Zero-Dep Opt-In SentinelX Tools SDK (`@wiersect/wacore/sentinelx`)**: Strictly opt-in (zero module-load side effects, zero network calls, and `client.sentinelx === undefined` unless configured) client (`WiersectSentinelXClient`, `createSentinelXClient`) for `https://tools.sentinelx.me`:
  * Supports **Developer API** (`/api/v1`), **Free API** (`/api/v1/free`), and scoped **Account Management API** (`/api/account/v1` with `X-Account-Key: sxa_...` for profile, quota, packages, purchase, transactions, IP whitelist, and token revocation).
  * Defaults to `X-API-Key` header auth (with optional `?apikey=` query mode and Free API session cookie), per-request `AbortController` timeouts, and structured `SentinelXApiError` (`statusCode`, `reason`, `quotaRefunded`).
  * **Automatic Multipart Buffer Upload (`POST /upload`)**: Pass raw `Buffer` / `Uint8Array` (e.g. from `await ctx.download()`) directly into `[Upload]` tools (`remini`, `removebg`, `ocr`, `qc`, `smeme`, `welcome`, `blur`, `colorize`, etc.) with automatic MIME detection via `inspectMediaBuffer`.
  * **Transparent Async `202` Job Polling (`GET /job-status`)**: Automatically polls long-running async jobs (`tools/remini`, `tools/removebg`, `downloader/ytmp4`, etc.) until `200` completion or `502` failure (surfacing `quotaRefunded`), plus origin-scoped `downloadResult()` enforcing `maxResponseBytes` without leaking credentials cross-origin.
  * **All 18 Tool Categories + Generic Escape Hatch**: Typed domain namespaces (`ai`, `downloader`, `maker`, `tools`, `convert`, `games`, `islami`, `info`, `news`, `stalker`, `search`, `primbon`, `random`, `anime`, `sound`, `text`, `textpro`, `database`) plus `invoke(method, path, params)` covering all 230 documented endpoints and future additions.
* **Opt-In Ecosystem Bridges**:
  * **`sentinelxAiProvider()`**: Adapts SentinelX AI endpoints (`/ai`, `/gpt-5.5`, `/gpt-nano`, `/claude-sonnet`, `/math`, `/simi`) directly into `WiersectAiAgent` (`@wiersect/wacore/ai`).
  * **`sentinelxPlugin()`**: Selectable bot command pack (`maker`, `tools`, `downloader`, `ai`, `info`, `islami`, `games`) with clean `client.unregister('wiersect:sentinelx')` command teardown.
  * **Client & MCP Integration**: Optional `WiersectClientConfig.sentinelx` attaches `client.sentinelx` and (when `mcp` is also enabled) registers `wacore_sentinelx_quota`, `wacore_sentinelx_list_tools`, and `wacore_sentinelx_invoke` on `WiersectMcpServer`.
  * **Opt-In CLI Scaffolder Flag**: `wacore init <dir> [--template ...] --with-sentinelx` adds optional `SENTINELX_API_KEY` environment setup and opt-in plugin registration (default `wacore init` without the flag remains 100% unchanged).

---

## 4.0.1 (2026-12-07)

### Comprehensive Security, Protocol, ISO/IEC 18004 QR, Storage, Engine & Build Audit Release

* **ISO/IEC 18004 QR Code Compliance (`@wiersect/wacore/qr`)**: Fixed format-information Copy 1/Copy 2 coordinates (bits 0..14), Dark Module preservation, and `[8, size - 8]` reservation so generated QR matrices decode bit-for-bit with zero Reed-Solomon errors on every scanner across Versions 1..12; added strict XML attribute escaping for SVG output.
* **Cryptography, Binary Protocol & Reporting Security (`src/Utils`, `src/WABinary`, `src/WAM`, `src/WAUSync`)**:
  * Hardened `aesDecryptGCM` with minimum 16-byte ciphertext validation and explicit `{ authTagLength: 16 }` to prevent short-tag forgery.
  * Fixed unsigned 32-bit `readInt` in `WABinary/decode.ts` (eliminating negative `BINARY_32` cursor-rewind DoS) and added a 32 MiB `maxOutputLength` cap on zlib decompression.
  * Replaced 32-bit bitwise varint decoding in `reporting-utils.ts` with `BigInt`-safe `decodeVarint` (preventing infinite loops on crafted 5-byte varints) and fixed `BufferJSON.reviver` so numeric JID maps are never corrupted into `Buffer` instances.
  * Tightened `jidDecode` to validate known WhatsApp server domains (preserving email/URL strings containing `@`) and fixed `areJidsSameUser(undefined, undefined)` returning `false`.
  * Fixed `WAM/encode.ts` non-final field flag (`FLAG_FIELD`), nullish event property filtering, 64-bit safe integers, `validate-connection.ts` hosted-device signature prefix & `timingSafeEqual`, and exported `UsyncBotProfileProtocol` + `UsyncLIDProtocol`.
* **Socket, Signal & Media Pipeline Hardening (`src/Socket`, `src/Signal`, `src/Utils/messages*.ts`)**:
  * Fixed WebSocket edge-routing `wss:` scheme, closed-socket query timer leaks, `uploadPreKeys` timeout cleanup, unconditional `ev.flush()` on `end()`, transactional `CB:success` device-list merging, group `senderKeyRecipients` own-device exclusion, and PN fallback in `assertSessions`.
  * Fixed `messages-media.ts` first-chunk `< 16`-byte AES-CBC guard, `maxContentLength` double-counting, and `ffmpeg` execution timeout (`30s`), plus poll/event aggregation and `statusMentionMessage` unwrapping in `messages.ts`.
* **Storage, Durable Outbox, Backup, Vault & Redis (`@wiersect/wacore/adapters`, `outbox`, `redis`, `backup`, `vault`, `persistence`)**:
  * Fixed MySQL `LONGTEXT` column sizing, `AppStateSyncKeyData.fromObject` restoration across SQL/Document/Redis/Backup backends, SQLite keyset pagination & `creds.json*` preservation on `clear()`.
  * Fixed `WiersectDurableOutbox` concurrent `processDue()` duplicate sends, startup crash recovery for stuck `'processing'` jobs, dead-letter `idempotencyKey` reuse, and `CircuitBreakerOpenError` half-open gating.
  * Fixed `WiersectRespClient` IPv6 bracket stripping, full-frame consumption on RESP2 array errors, and `AUTH`/`SELECT` handshake ordering before concurrent commands.
  * Added pre-`scrypt` KDF parameter caps and 256 MiB `gunzipSync` / 512 MiB payload limits in `Backup` and atomic retryable flush/temp-file writes in `Vault` and `WriteBehind`.
* **HTTP Bridge, Dashboard, MCP, Client & Fleet (`@wiersect/wacore/bridge`, `dashboard`, `mcp`, `client`, `fleet`)**:
  * Blocked local-file and private-IP SSRF vectors recursively on `POST /send/interactive`, enforced `Content-Type: application/json` (`415`) and SHA-256 `timingSafeEqual` auth, fixed `/mcp` auth delegation, and added `HttpOnly` cookie sessions + `Cache-Control: no-store` on `/dashboard`.
  * Eliminated inline `onclick` XSS in Dashboard dead-letter rendering via `data-job-id` delegated listeners, wired real `sessionId` SSE streaming & JSON-RPC 2.0 batch/notification compliance in `WiersectMcpServer`, and centralized ingress dedup + firewall inspection across Router, Webhook, `onMessage`, and Fleet.
* **Bot Engines, AI Hub, Loader, Scheduler, CLI & Build (`@wiersect/wacore/ai`, `loader`, `scheduler`, `commerce`, `rbac`, `economy`, `guard`, `workflows`, `crm`, `campaigns`, `i18n`, `cli`)**:
  * Fixed `WiersectScheduler` 32-bit `setTimeout` overflow (>24.85 days) and strict POSIX cron parsing; fixed `WiersectPluginLoader` bare-specifier (`node:*`) and `import.meta` hot-reloading.
  * Fixed `WiersectAiAgent` multi-turn leading `user` role retention, Anthropic & Gemini consecutive tool-result coalescing, and concurrency serialization; hardened Commerce stock/quantity validation, RBAC ban precedence, Economy `NaN`/negative guards, Guard URL/PII detection, and Workflow/CRM/Campaign/i18n edge cases.
  * Pinned `"rootDir": "./src"` in `tsconfig.build.json` (ensuring compiled output lands cleanly in `lib/index.js` instead of `lib/src/`), fixed `wacore init` / `wacore mcp` / `wacore doctor` / `wacore vault inspect` CLI behavior, removed `.npmignore`, synced `package-lock.json` & `typedoc.json`, and resolved all Jest open-handle leaks across the full 98-suite test runner.

---

## 4.0.0 (2026-12-07)

### Ultra-Wide Omnichannel, Automation, Security & Bot Ecosystem (44 Subpath Exports)

* **Zero-Dep ISO 18004 QR Code & PNG/SVG/Terminal Engine (`@wiersect/wacore/qr`)**: Pure TypeScript Reed-Solomon GF(256) QR encoder (Versions 1..12, up to 367 bytes) with Unicode half-block `renderQrTerminal`, vector `renderQrSvg`, pure-JS `zlib` `renderQrPng` (`Buffer`), live `/qr.svg` + `/qr.png` endpoints & Pairing QR card in `GET /dashboard`, plus `wacore qr <text>` CLI.
* **Pure-JS Media Inspector & Safe FFmpeg Transcoder (`@wiersect/wacore/transcode`)**: Zero-dep binary sniffer & image dimension parser (`inspectMediaBuffer` for PNG, JPEG, GIF, animated WebP `VP8X`/`ANIM`, WAV, Ogg, MP3, MP4, PDF) + safe `execFile` FFmpeg pipelines (`transcodeToAnimatedWebp`, `transcodeToOpusPtt`).
* **RBAC, Expiring VIP Subscriptions, Credit Wallet & Daily Quotas (`@wiersect/wacore/rbac`)**: 8-tier role hierarchy (`owner` -> `banned`), wildcard permissions (`admin.*`), expiring VIP grants, UTC-daily quota tracking, JSON snapshots, and 1-line `WiersectRouter` middlewares.
* **AI Prompt-Injection Firewall, PII Masker & Phishing Guard (`@wiersect/wacore/guard`)**: `detectPromptInjection`, Luhn-validated payment-card/API-token/JWT `maskPiiText`, raw-IP/punycode/`.apk` `analyzeUrls`, and `WiersectContentGuard` adapters for `WiersectRouter` & `WiersectInspector`.
* **Helpdesk CRM, Live-Agent Takeover Handoff & CSAT Analytics (`@wiersect/wacore/crm`)**: Least-loaded agent ticket assignment, `handoffMiddleware()` pausing automated bot replies during human CS sessions with message relaying, SLA breach detection, and 1–5 star CSAT tracking.
* **No-Code JSON DAG Workflow & Funnel Engine (`@wiersect/wacore/workflows`)**: JSON-serializable multi-turn automation graphs (`send_text`, `send_interactive`, `ask_input` regex validation, `condition`, `set_var`, `http_request`, `custom_action`).
* **Multi-Language i18n & Phone-Prefix Locale Detection (`@wiersect/wacore/i18n`)**: Automatic ITU calling-code locale inference (`detectLocaleFromJid`), nested keys, `zero | one | other` pluralization, per-user overrides, and router middleware.
* **Gamification, Economy, XP Leveling & Live Trivia Engine (`@wiersect/wacore/economy`)**: Wallets, bank, transfers with tax, quadratic XP/level curves, 24h daily streaks, leaderboards, and interactive trivia rounds.
* **Audience Segmentation, Opt-Out Compliance & Spintax Campaigns (`@wiersect/wacore/campaigns`)**: Contact tagging, automatic `STOP`/`BERHENTI` suppression (`optOutMiddleware`), `{A|B}` spintax + `{{var}}` personalization, and A/B broadcast analytics.
* **Portable Compressed & Encrypted Session Backup (`@wiersect/wacore/backup`)**: `gzip` + `AES-256-GCM` + `scrypt` + SHA-256 manifest `WBKP` v1 cross-backend archive (`createEncryptedBackup`, `restoreEncryptedBackup`, `inspectBackupHeader`, `wacore backup inspect`).
* **44 Modular ESM Subpath Exports**: 100% backwards-compatible with v1–v3 and zero new runtime npm dependencies.

---

## 3.1.0 (2026-12-07)

### Full Developer & Bot Ecosystem Expansion

* **Official `wacore` CLI & Project Scaffolder (`@wiersect/wacore/cli`, `bin/wacore.js`)**: Zero-dep `npx wacore` binary with `wacore init <dir> --template basic|group-admin|store-bot|ai-agent|gateway` (generates full TypeScript project + Dockerfile + `.env.example`), `wacore doctor [--json]` (checks Node, SQLite, `sharp`, `ffmpeg`), `wacore vault inspect <file>`, and headless `wacore mcp`.
* **Embedded Dark-Mode Web Admin Dashboard & Live SSE Hub (`@wiersect/wacore/dashboard`)**: Zero-dependency HTML5 Control Plane mounted at `GET /dashboard`, live Server-Sent Events stream (`GET /events`), and Outbox DLQ management (`GET /outbox`, `POST /outbox/retry`) directly inside `WiersectHttpBridge`.
* **Zero-Dep Multi-LLM AI Hub (`@wiersect/wacore/ai`)**: Built-in `openaiCompatibleProvider` (OpenAI, Groq, DeepSeek, OpenRouter, Ollama), `geminiProvider` (text + multimodal vision), `anthropicProvider`, bounded sliding-window `WiersectConversationMemory`, multi-round tool/function calling loop, and 1-line `WiersectAiAgent.middleware()` / `commandHandler()`.
* **Hot-Reload Directory Loader & 6 New Official Bot Plugins (`@wiersect/wacore/loader`, `@wiersect/wacore/plugins`)**: `WiersectPluginLoader` (`createPluginLoader`, `defineCommand`, `WiersectRouter.removeCommand()`) for debounced `fs.watch` live reloading without restarting WhatsApp, plus **6 new built-in plugins** (`welcomePlugin`, `antiDeletePlugin`, `antiViewOncePlugin`, `afkPlugin`, `autoStickerPlugin`, `rateLimitPlugin` — **9 official plugins total**).
* **Commerce, Cart, Invoice & Payment Webhook Toolkit (`@wiersect/wacore/commerce`)**: `WiersectCartManager`, `formatCurrency`, `formatReceiptText`, `buildCatalogCarousel`, `buildCheckoutInteractive`, and constant-time HMAC `verifyPaymentSignature`.
* **34 Modular ESM Subpath Exports + Showcase Bot Archetypes**: Added runnable [Example/example-ai-bot.ts](./Example/example-ai-bot.ts) and [Example/example-store-bot.ts](./Example/example-store-bot.ts) with zero new runtime npm dependencies.

---

## 3.0.0 (2026-12-07)

### Enterprise Platform, Embedded MCP Server, 9-Backend Storage & Resilience Engine

* **Embedded Zero-Dep MCP JSON-RPC 2.0 Server (`@wiersect/wacore/mcp`)**: Built-in `WiersectMcpServer` (`createWiersectMcpServer`, `client.mcp`) exposing 9 WhatsApp AI agent tools (`wacore_get_status`, `wacore_send_text`, `wacore_send_interactive`, `wacore_send_poll`, `wacore_react`, `wacore_send_contact`, `wacore_group_participants`, `wacore_search_messages`, `wacore_get_chat_history`), live resources (`wacore://status`, `wacore://metrics`, `wacore://diagnostics`), and prompts over programmatic dispatch, `stdio`, standalone `node:http` Streamable HTTP/SSE, or unified `/mcp` on `WiersectHttpBridge`.
* **Multi-Database Enterprise Persistence Suite (`@wiersect/wacore/adapters`)**: Zero-lock-in PostgreSQL (`$1`, `ON CONFLICT`) & MySQL/MariaDB (`?`, `ON DUPLICATE KEY UPDATE`) `useSqlAuthState` + `WiersectSqlStore`, Document/MongoDB `useDocumentAuthState` + `WiersectDocumentStore`, and Edge/Serverless REST `useHttpKvAuthState` — expanding `useWiersectAuthState()` to **9 unified session backends** (`memory`, `folder`, `sqlite`, `vault`, `redis`, `postgres`, `mysql`, `mongo`, `http-kv`).
* **Crash-Safe Durable Transactional Outbox, Circuit Breaker & Dedup Guard (`@wiersect/wacore/outbox`)**: `WiersectDurableOutbox` (in-memory & WAL SQLite disk storage surviving crashes, `Idempotency-Key` deduplication in `client.sendDurable()` & `WiersectHttpBridge`, exponential retry backoff, and Dead-Letter Queue inspection/replay), 3-state `WiersectCircuitBreaker`, and bounded LRU+TTL `WiersectDedupGuard`.
* **Blackbox Flight Recorder & Wire Firewall Inspector (`@wiersect/wacore/inspector`)**: Bounded ring-buffer `WiersectInspector` with automatic PII/secret redaction, pre-send & pre-receive policy firewall guards, and 1-click JSON `exportDiagnosticBundle()` exposed on `GET /diagnostics`.
* **Pure-JS 64-Bar PTT Waveform, vCard 3.0 Contacts & WhatsApp Flows (`@wiersect/wacore/media`, `@wiersect/wacore/contacts`, `@wiersect/wacore/interactive`)**: Zero-dependency RIFF/WAVE PCM + OggS + MP3 64-bar voice-note waveform generator (wired automatically into `getAudioWaveform`), RFC 2426 `createVCard` / `buildVCard` / `parseVCard` with `waid` JID extraction + `client.messages.sendContact()`, and `Buttons.flow()` (`galaxy_message`) + `Buttons.callPermission()`.
* **Sticky-JID / Weighted Multi-Tenant Fleet & Chaos / Wire WebSocket Testing (`@wiersect/wacore/fleet`, `@wiersect/wacore/testing`)**: Consistent FNV-1a `'sticky-jid'` affinity, `'weighted'` warm-up routing, tag filtering, deterministic chaos fault injection (`failNextCount`, `latencyMs`, `duplicateIncoming`), and real loopback `createWiersectMockWsServer()`.
* **29 Modular ESM Subpath Exports**: 100% backwards-compatible with v1.x/v2.x and zero added runtime npm dependencies.

---

## 2.1.0 (2026-12-07)

### Architecture, Distributed Persistence & Offline Testing Upgrade

* **Domain Coordinators (`@wiersect/wacore/coordinators`)**: Clean domain-separated coordinators (`messages`, `groups`, `newsletters`, `communities`, `profile`, `privacy`, `presence`, `status`, `business`) mounted directly on `WiersectClient` (`client.coordinators`, `client.messages`, `client.groups`, `client.newsletters`, `client.communities`, `client.profile`, `client.privacy`, `client.presence`, `client.statusCoordinator`, `client.business`).
* **Zero-Dep RESP2 TCP/TLS Redis Client, Auth & Store (`@wiersect/wacore/redis`)**: Pure Node.js (`node:net` + `node:tls`) Redis client (`WiersectRespClient`, `createRespRedisClient`, `parseRedisUrl`, `encodeRespCommand`, `tryParseRespFrame`), multi-tenant `useRedisAuthState`, bounded-L1 `WiersectRedisStore`, and automatic `redis://`/`rediss://` detection in `useWiersectAuthState()` and `connectWiersect()`.
* **Write-Behind & Composite Multi-Backend Persistence (`@wiersect/wacore/persistence`)**: `createWriteBehindAuthState` (read-through hot cache + coalesced async batch flush for bursty Signal key writes) and `createCompositeAuthState` (per-`SignalDataTypeMap`-category routing across specialized storage backends such as AES-256-GCM Vault + Redis/SQLite).
* **In-Process Offline Test Harness (`@wiersect/wacore/testing`)**: `createWiersectTestHarness` for deterministic end-to-end testing of command routers, interactive button clicks, wizard scenes, moderation plugins, anti-call guards, polls, and coordinators without connecting to live WhatsApp servers.
* **24 Modular ESM Subpath Exports**: Zero additional runtime npm dependencies added.

---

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
