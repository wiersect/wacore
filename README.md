# @wiersect/wacore

Modular, zero-backdoor **WhatsApp Multi-Device Enterprise Ecosystem (v3.1.0)** — complete with an official `wacore` CLI scaffolder, embedded Web Admin Dashboard & SSE stream, Multi-LLM AI Hub, hot-reload plugin loader + 9 built-in bot plugins, Commerce/Cart toolkit, Embedded MCP Server, 9 session backends, and **34 ESM subpath exports** with zero added runtime bloat.

> Distributed under the **MIT License**. See [LICENSE](./LICENSE).

---

## What's Inside (v3.1.0)

- **Official `wacore` CLI & Scaffolder (`@wiersect/wacore/cli`, `npx wacore`)**: `wacore init <dir> --template basic|group-admin|store-bot|ai-agent|gateway`, `wacore doctor`, `wacore vault inspect <file>`, and `wacore mcp`.
- **Embedded Web Admin Dashboard & Live SSE (`@wiersect/wacore/dashboard`, `@wiersect/wacore/bridge`)**: Dark-mode Control Plane (`GET /dashboard`), live SSE event stream (`GET /events`), Dead-Letter Outbox UI (`GET /outbox`, `POST /outbox/retry`), `/health`, `/metrics` (JSON & Prometheus), `/diagnostics`, and `/mcp`.
- **Zero-Dep Multi-LLM AI Agent Hub (`@wiersect/wacore/ai`)**: Pure `fetch` adapters for **OpenAI / Groq / DeepSeek / OpenRouter / Ollama**, **Google Gemini (Text + Vision)**, and **Anthropic Claude** with sliding-window per-chat memory and multi-round tool/function calling.
- **Hot-Reload Command Loader & 9 Built-in Bot Plugins (`@wiersect/wacore/loader`, `@wiersect/wacore/plugins`)**: Live `fs.watch` command reloading (`createPluginLoader`, `defineCommand`) plus `antiCallPlugin`, `moderationPlugin`, `autoReadPlugin`, `welcomePlugin`, `antiDeletePlugin`, `antiViewOncePlugin`, `afkPlugin`, `autoStickerPlugin`, and `rateLimitPlugin`.
- **Commerce, Cart, Receipt & Payment Webhook Toolkit (`@wiersect/wacore/commerce`)**: `createCartManager`, `buildCatalogCarousel`, `buildCheckoutInteractive`, `formatReceiptText`, and constant-time HMAC `verifyPaymentSignature`.
- **Embedded Zero-Dep MCP Server (`@wiersect/wacore/mcp`)**: Model Context Protocol JSON-RPC 2.0 server exposing 9 WhatsApp tools, resources, and prompts over `stdio` or Streamable HTTP/SSE.
- **9 Unified Session Backends & Multi-DB Store Suite (`@wiersect/wacore/adapters`, `@wiersect/wacore/redis`, `@wiersect/wacore/vault`, `@wiersect/wacore/persistence`)**: `:memory:`, atomic folder, WAL SQLite, `AES-256-GCM` Encrypted Vault, zero-dep RESP2 Redis, PostgreSQL, MySQL/MariaDB, MongoDB/Document, and Edge HTTP KV, plus Write-Behind & Composite routing.
- **Crash-Safe Durable Outbox, Circuit Breaker, Flight Recorder & Chaos Testing (`@wiersect/wacore/outbox`, `@wiersect/wacore/inspector`, `@wiersect/wacore/testing`)**: WAL SQLite transactional outbox (`Idempotency-Key` + DLQ), 3-state circuit breaker, inbound dedup guard, secret-redacting blackbox inspector, policy firewall guards, chaos fault injection & loopback WebSocket mock server.
- **Domain Coordinators, Rich UI, Pure-JS Waveform & vCard 3.0 (`@wiersect/wacore/coordinators`, `@wiersect/wacore/interactive`, `@wiersect/wacore/media`, `@wiersect/wacore/contacts`)**: 9 domain coordinators, Interactive Buttons, Carousel Cards, WhatsApp Flows (`Buttons.flow`), pure-JS 64-bar PTT audio waveform, WebP Sticker EXIF, Albums, Status Mentions, and RFC 2426 vCard 3.0.

---

## Installation & Quick CLI Start

```bash
# Install directly from the GitHub Release tarball (recommended)
npm install https://github.com/wiersect/wacore/releases/download/v3.1.0/wiersect-wacore-3.1.0.tgz

# Scaffold a new bot project in seconds (basic | group-admin | store-bot | ai-agent | gateway)
npx wacore init my-bot --template store-bot

# Check host runtime & optional media tools (Node, SQLite, sharp, ffmpeg)
npx wacore doctor
```

---

## Modular Subpath Exports (34 Entrypoints)

| Import Path | Highlights |
| --- | --- |
| `@wiersect/wacore` | Full ecosystem API + `connectWiersect`, `createWiersectClient`, `makeWASocket` |
| `@wiersect/wacore/client` | `connectWiersect`, `createWiersectClient`, `WiersectClient` |
| `@wiersect/wacore/cli` | `runWiersectCli`, `scaffoldWiersectProject`, `runDoctorCheck`, `inspectVaultFile` |
| `@wiersect/wacore/dashboard` | `renderWiersectDashboardHtml`, `WiersectSseHub`, `createSseHub` |
| `@wiersect/wacore/ai` | `createWiersectAiAgent`, `openaiCompatibleProvider`, `geminiProvider`, `anthropicProvider`, `WiersectConversationMemory` |
| `@wiersect/wacore/loader` | `createPluginLoader`, `WiersectPluginLoader`, `defineCommand` (hot-reload directory loader) |
| `@wiersect/wacore/commerce` | `createCartManager`, `buildCatalogCarousel`, `buildCheckoutInteractive`, `formatReceiptText`, `verifyPaymentSignature` |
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
| `@wiersect/wacore/bridge` | `WiersectWebhookDispatcher`, `WiersectHttpBridge` (`/dashboard`, `/events`, `/outbox`, `/health`, `/metrics`, `/diagnostics`, `/mcp`, `/send/*`) |
| `@wiersect/wacore/plugins` | 9 official plugins (`antiCall`, `moderation`, `autoRead`, `welcome`, `antiDelete`, `antiViewOnce`, `afk`, `autoSticker`, `rateLimit`) |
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

## Development & Verification

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

See runnable examples in [Example/example-wiersect.ts](./Example/example-wiersect.ts), [Example/example-ai-bot.ts](./Example/example-ai-bot.ts), and [Example/example-store-bot.ts](./Example/example-store-bot.ts).
