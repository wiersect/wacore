# Changelog

## 1.0.0 (2026-12-07)

### Initial Release — `@wiersect/wacore`

* **Modular Engine Architecture**: Clean standalone package with 13 ESM subpath exports (`@wiersect/wacore`, `/client`, `/branding`, `/interactive`, `/media`, `/pairing`, `/queue`, `/store`, `/collector`, `/lifecycle`, `/serializer`, `/router`, `/session`).
* **Interactive Messaging & Fluent Builders**: Native Flow, Legacy Buttons, List Messages, Carousel Cards, Template Buttons, `<biz>` / `<bot biz_bot="1">` stanza injection, `getButtonResponse` parser, plus declarative `Buttons`, `createSections`, `createInteractive`, and `createCarousel`.
* **Rich Media Suite**: Multi-item photo/video albums (`sendAlbumMessage` & `sendMessage({ album: [...] })`), private & group Status Mentions (`sendStatusMentionMessage`), and pure zero-dependency WebP Sticker EXIF injection/extraction + optional `sharp` image conversion (`sendStickerMessage`).
* **Message Serializer & Command Router**: `serializeMessage` (`m.reply`, `m.react`, `m.edit`, `m.delete`, `m.pin`, `m.unpin`, `m.download`, `m.quoted`) and `WiersectRouter` with middleware pipelines, `command`, `action`, `hears`, `onMedia`, and built-in `Filters` (`groupOnly`, `privateOnly`, `fromUsers`, `cooldown`).
* **Unified Session & Lifecycle**: `useWiersectAuthState` / `connectWiersect` supporting `:memory:`, multi-file folder, and single-file WAL SQLite (with automatic folder migration), `createSmartReconnectPolicy`, `WiersectSendQueue` anti-spam pacing + typing simulation, `createWiersectStore`, and async collectors (`awaitMessage`, `awaitButton`, `awaitPollVote`).
* **Branding & Custom Pairing**: `@wiersect/wacore` terminal banners, structured Pino engine logger, pairing-safe `Browsers.wiersect('Chrome')`, and 8-character custom pairing code normalization.
