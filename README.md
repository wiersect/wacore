# @wiersect/wacore

Modular WhatsApp Multi-Device WebSocket engine built for modern bots and automation — combining a clean core protocol with Interactive UI + Fluent Builders, Albums, Zero-Dependency Sticker EXIF, Status Mentions, Custom 8-Char Pairing Codes, Unified SQLite/Folder/Memory Sessions, Message Serializer, Middleware/Command Router, Anti-Spam Send Queue, Bounded Memory/File Store, Smart Reconnect, and Async Collectors.

> Built with respect for open-source licensing. See [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md) for full MIT attribution.

---

## Highlights

- **Zero Backdoors / Clean Source**: No hidden channel auto-follow calls, no obfuscated payloads, no external promo hooks.
- **Unified Session & One-Liner Boot (`connectWiersect`)**: Pass `':memory:'`, `'./session.db'` (single-file WAL SQLite with automatic multi-file migration), or `'./session'` (folder) — auto-wires `creds.update` and clean teardown.
- **Message Serializer (`@wiersect/wacore/serializer`)**: Unwraps `ephemeral`, `viewOnce`, and `edited` wrappers into `m.text`, `m.sender`, `m.quoted`, `m.buttonId`, `m.reply()`, `m.react()`, `m.edit()`, `m.delete()`, `m.pin()`, `m.unpin()`, and `m.download()`.
- **Composable Router (`@wiersect/wacore/router`)**: Built-in `WiersectRouter` supporting `use(middleware)`, `command()`, `action()` (button click routing), `hears()`, `onMedia()`, `onError()`, `generateHelpText()`, and `Filters` (`groupOnly`, `privateOnly`, `fromUsers`, `cooldown`).
- **Complete Interactive Engine (`@wiersect/wacore/interactive`)**: Native Flow, Legacy Buttons, List Messages, Carousel Cards, Template Buttons, `<biz>` / `<bot biz_bot="1">` stanza injection, `getButtonResponse`, plus declarative `Buttons`, `createSections`, `createInteractive`, and `createCarousel`.
- **Rich Media Suite (`@wiersect/wacore/media`)**:
  - **Sticker & EXIF Engine**: Pure Buffer RIFF/WebP `EXIF` injection & extraction (zero native muxer deps) + optional `sharp` raster-to-512x512 WebP conversion (`client.sendSticker`).
  - **Multi-Item Albums**: `client.sendAlbum` or `client.sendMessage(jid, { album: [...] })`.
  - **Status Mentions**: `client.sendStatusMention` for private chats and groups.
- **8-Char Custom Pairing & Branding**: `Browsers.wiersect('Chrome')` (pairing-safe companion platform ID), `requestCustomPairingCode`, ASCII startup banner, and structured Pino engine logger.
- **Anti-Spam Queue, Store, Smart Reconnect & Collectors**: `WiersectSendQueue` pacing + typing simulation, bounded `WiersectMemoryStore` with atomic JSON persistence, `createSmartReconnectPolicy` (instant `515` retry + exponential backoff), and `awaitMessage` / `awaitButton` / `awaitPollVote`.

---

## Modular Subpath Exports

| Import Path | Contents |
| --- | --- |
| `@wiersect/wacore` | Full API + `createWiersectClient`, `connectWiersect`, `makeWASocket` (alias) |
| `@wiersect/wacore/client` | `createWiersectClient`, `connectWiersect`, `WiersectClient` |
| `@wiersect/wacore/session` | `useWiersectAuthState`, `useMemoryAuthState` |
| `@wiersect/wacore/serializer` | `serializeMessage`, `unwrapMessageContent`, `extractMessageText` |
| `@wiersect/wacore/router` | `WiersectRouter`, `createWiersectRouter`, `Filters` |
| `@wiersect/wacore/interactive` | `Buttons`, `createSections`, `createInteractive`, `createCarousel`, `getButtonResponse` |
| `@wiersect/wacore/media` | `sendAlbumMessage`, `sendStatusMentionMessage`, `sendStickerMessage`, `injectStickerExif`, `extractStickerExif` |
| `@wiersect/wacore/branding` | `renderWiersectBanner`, `printWiersectBanner`, `formatPairingBanner`, `createWiersectLogger` |
| `@wiersect/wacore/pairing` | `requestCustomPairingCode`, `normalizePhoneNumber`, `normalizeCustomPairingCode` |
| `@wiersect/wacore/queue` | `WiersectSendQueue` |
| `@wiersect/wacore/store` | `WiersectMemoryStore`, `createWiersectStore` |
| `@wiersect/wacore/collector` | `createMessageCollector`, `awaitMessage`, `awaitButton`, `awaitPollVote`, `parsePollVotes` |
| `@wiersect/wacore/lifecycle` | `createSmartReconnectPolicy` |

---

## Installation

```bash
# Install directly from the GitHub Release tarball (recommended)
npm install https://github.com/wiersect/wacore/releases/download/v1.0.0/wiersect-wacore-1.0.0.tgz

# Or from npm (once published)
npm install @wiersect/wacore
```

---

## Quick Start

```ts
import {
	connectWiersect,
	createInteractive,
	createSections,
	Filters
} from '@wiersect/wacore'

const client = await connectWiersect({
	session: './wiersect-session.db', // single-file WAL SQLite (or './session' folder, or ':memory:')
	showBanner: true,
	store: { filePath: './wiersect-store.json', autoSaveMs: 30_000 },
	antiSpam: { minDelayMs: 600, jitterMs: 250, simulateTypingMs: 350 },
	autoReconnect: { maxAttempts: 10, baseDelayMs: 1_500 }
})

// Optional custom 8-character pairing code
if (!client.authState.creds.registered) {
	const code = await client.requestCustomPairingCode('+62 812-3456-7890', 'WIERSECT')
	console.log('Pairing code:', code)
}

client.router.command(
	['menu', 'help'],
	async ctx => {
		const sections = createSections()
			.section('Engine Features', s =>
				s.row('Send Album', 'demo_album', 'Multi-media photo/video album').row('Help List', 'demo_help', 'All commands')
			)
			.build()

		const payload = createInteractive()
			.title('Wiersect Engine')
			.body('Pilih fitur yang ingin dicoba:')
			.footer('@wiersect/wacore')
			.quickReply('Ping Bot', 'btn_ping')
			.singleSelect('Menu Fitur', sections)
			.copy('Salin Package', '@wiersect/wacore')
			.build()

		await ctx.reply(payload)
	},
	{ description: 'Tampilkan menu interaktif', category: 'Core' }
)

client.router.action('btn_ping', async ctx => {
	await ctx.react('⚡')
	await ctx.reply('Pong dari @wiersect/wacore!')
})

client.router.command(
	'groupinfo',
	async ctx => {
		await ctx.reply(`Group JID: ${ctx.chat}`)
	},
	{
		category: 'Group',
		middlewares: [Filters.groupOnly(ctx => ctx.reply('Perintah ini hanya untuk grup.'))]
	}
)
```

---

## Development & Verification

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

See [Example/example-wiersect.ts](./Example/example-wiersect.ts) for a complete runnable example.
