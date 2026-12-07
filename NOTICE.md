# Attribution & License Notice

`@wiersect/wacore` is a restructured and extended WhatsApp Multi-Device TypeScript engine distributed under the **MIT License**.

## Upstream Attribution
The underlying WhatsApp Web socket transport, Noise handshake, Signal session integration, and WABinary codec layers are derived from **WhiskeySockets/Baileys** (`v7.1.1`), copyright (c) Rajeh Taher / WhiskeySockets and original contributors, licensed under the MIT License (see `LICENSE`).

## `@wiersect/wacore` Architecture & Original Extensions
On top of the upstream transport layer, `@wiersect/wacore` introduces its own modular architecture and features:
- `src/Branding/`: `@wiersect/wacore` identity, ANSI banners, structured engine logger, and `Browsers.wiersect`.
- `src/Interactive/`: Modular Interactive UI builders (`interactiveButtons`, `nativeFlow`, `buttons`, `sections`, `templateButtons`, `cards`), fluent declarative builders (`Buttons`, `createSections`, `createInteractive`, `createCarousel`), `<biz>` / `<bot biz_bot="1">` stanza helpers, and normalized `getButtonResponse()` parser.
- `src/Media/`: Multi-item `sendAlbum` (`MEDIA_ALBUM` association), `sendStatusMention` (private & group status mentions), and pure zero-dependency WebP Sticker EXIF engine (`src/Media/sticker.ts`).
- `src/Pairing/`: Phone number normalization and 8-character custom pairing code formatter & terminal box.
- `src/Queue/`: Anti-spam rate-limited send queue with random jitter and typing presence simulation.
- `src/Store/`: Bounded in-memory and atomic JSON file store with `getMessage` & `cachedGroupMetadata` auto-wiring.
- `src/Collector/`: Async `awaitMessage`, `awaitButton`, `awaitPollVote`, `parsePollVotes`, and `createMessageCollector` primitives.
- `src/Lifecycle/`: Configurable exponential-backoff `createSmartReconnectPolicy`.
- `src/Serializer/`: `serializeMessage`, `unwrapMessageContent`, and `extractMessageText` with bound message actions.
- `src/Router/`: Composable `WiersectRouter` with middleware pipelines, `command`, `action`, `hears`, `onMedia`, and built-in `Filters`.
- `src/Session/`: Unified `useWiersectAuthState` supporting `:memory:`, multi-file folder, WAL-mode SQLite, and AES-256-GCM Encrypted Session Vault with auto-migration.
- `src/Vault/`: Pure `node:crypto` `scrypt` + `AES-256-GCM` authenticated session vault with header AAD binding, atomic writes, and passphrase rotation.
- `src/Store/`: Bounded in-memory JSON store (`WiersectMemoryStore`) and WAL-mode SQLite store (`WiersectSqliteStore`) with indexed message search.
- `src/Scenes/`: Multi-step conversational Wizard & Stage engine with per-user TTL sessions and cancel escapes.
- `src/Scheduler/`: Zero-dependency 5-field Cron scheduler, delayed message jobs, and paced broadcaster.
- `src/Plugins/`: Composable plugin system with built-in `antiCallPlugin`, `moderationPlugin`, and `autoReadPlugin`.
- `src/Bridge/`: HMAC-SHA256 signed Webhook dispatcher (`timingSafeEqual` verification) and embedded `node:http` REST/Health/Metrics server.
- `src/Fleet/`: Multi-account WhatsApp bot cluster manager with aggregated event bus, load balancing, and automatic failover.
- `src/Telemetry/`: Real-time latency histograms, counters, and Prometheus exposition exporter.
- `src/Client/`: Unified `createWiersectClient` and `connectWiersect` factories composing all modules cleanly.
