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
- `src/Session/`: Unified `useWiersectAuthState` supporting `:memory:`, multi-file folder, and WAL-mode SQLite with auto-migration.
- `src/Client/`: Unified `createWiersectClient` and `connectWiersect` factories composing all modules cleanly.
