# `@wiersect/wacore`

[![npm version](https://img.shields.io/npm/v/%40wiersect%2Fwacore?color=cb3837&logo=npm)](https://www.npmjs.com/package/@wiersect/wacore)
[![GitHub Release](https://img.shields.io/github/v/release/wiersect/wacore?color=6d28d9&logo=github)](https://github.com/wiersect/wacore/releases/latest)
[![CI](https://github.com/wiersect/wacore/actions/workflows/ci.yml/badge.svg)](https://github.com/wiersect/wacore/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-339933?logo=node.js)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-ESM%20%2B%20Types-3178c6?logo=typescript)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-10b981)](./LICENSE)

**Modular, zero-backdoor WhatsApp Multi-Device Ultra Platform (`v4.2.8`)** — a complete, production-hardened WhatsApp automation, AI agent, interactive UI, native OTP verification, Rich Interactive HTML apps, CRM, RBAC, commerce, media, security, and multi-account fleet platform shipping **47 tree-shakeable ESM subpath exports**, an official `wacore` CLI binary, **9 pluggable session backends**, an optional opt-in **SentinelX Tools** ecosystem (`@wiersect/wacore/sentinelx`), and **zero added runtime npm dependencies**.

> Distributed under the **MIT License**. See [LICENSE](./LICENSE).

---

## Table of Contents

1. [Why `@wiersect/wacore`?](#why-wiersectwacore)
2. [Platform Architecture](#platform-architecture)
3. [Installation & Optional Peer Dependencies](#installation--optional-peer-dependencies)
4. [Quick Start (`connectWiersect`)](#quick-start-connectwiersect)
   - [Single-File SQLite Bot + Terminal QR](#1-single-file-sqlite-bot--terminal-qr)
   - [First-Class Custom Crockford Base32 Phone Pairing](#2-first-class-custom-crockford-base32-phone-pairing)
5. [Routing, Middleware, Pass-Through `hears()` & `@lid` ↔ PN Resolution](#routing-middleware-pass-through-hears--lid--pn-resolution)
6. [Hot-Reload Command Loader & Built-In Plugins](#hot-reload-command-loader--built-in-plugins)
7. [Interactive UI, Carousels, Stickers, Media Transcoder & vCard 3.0](#interactive-ui-carousels-stickers-media-transcoder--vcard-30)
8. [Conversational Multi-Step Wizard Scenes](#conversational-multi-step-wizard-scenes)
9. [9 Session & Store Backends + Encrypted `WBKP` Backup](#9-session--store-backends--encrypted-wbkp-backup)
10. [Business Engines: RBAC, VIP, Quotas, Economy, Commerce, CRM, Workflows, Campaigns & i18n](#business-engines-rbac-vip-quotas-economy-commerce-crm-workflows-campaigns--i18n)
11. [AI Agent Hub, Content Safety Firewall & Embedded MCP Server](#ai-agent-hub-content-safety-firewall--embedded-mcp-server)
12. [Resilience, Multi-Account Fleet, HTTP Bridge, Web Dashboard & Chaos Testing](#resilience-multi-account-fleet-http-bridge-web-dashboard--chaos-testing)
13. [Opt-In SentinelX Tools Ecosystem (`@wiersect/wacore/sentinelx`)](#opt-in-sentinelx-tools-ecosystem-wiersectwacoresentinelx)
14. [Official `wacore` CLI (`npx wacore`)](#official-wacore-cli-npx-wacore)
15. [Complete 47 ESM Subpath Exports Reference](#complete-47-esm-subpath-exports-reference)
16. [Runnable Examples & Development](#runnable-examples--development)

---

## Why `@wiersect/wacore`?

| Capability | What `@wiersect/wacore` Solves Out of the Box |
| --- | --- |
| **Hardened MD Protocol** | Domain-only JID wire encoding (`JID_PAIR`), post-login keep-alive guard (no premature pre-login `<ping/>` disconnect at 30s), automatic recovery of half-paired sessions (eliminating `401 loggedOut` loops), `viewOnceMessageV2` / `V2Extension`, and `ptvMessage` support. |
| **First-Class Custom Pairing** | Built-in `connectWiersect({ pairing: { phoneNumber, customCode } })` with strict Crockford Base32 alphabet validation (`0, I, O, U` rejected early), automatic `pair-device` timing delay, and automatic re-request on pre-login reconnects. |
| **Bidirectional `@lid` ↔ PN** | Automatic `ctx.senderPn` resolution via `signalRepository.lidMapping`, group participant LID/PN sync, and automatic PN/LID matching across `Filters.fromUsers()` and `WiersectRbac`. |
| **Reliable 1:1 Interactive UI** | Native Flow buttons (`quick_reply`, `single_select`, `cta_url`, `cta_copy`, `cta_call`, `open_webview`), media carousels, and WhatsApp Flows deliver reliably in 1:1 and group chats without spurious `<bot biz_bot="1"/>` silent drops (explicit `{ ai: true }` opt-in). |
| **Single-File SQLite & 9 Backends** | Replace thousands of loose JSON pre-key files with WAL SQLite (`.db`), AES-256-GCM encrypted `.vault`, zero-dep RESP2 Redis, PostgreSQL, MySQL, MongoDB, or Edge HTTP KV — plus encrypted cross-backend `WBKP` backup archives. |
| **Zero-Dependency Ecosystem** | Pure-JS ISO 18004 QR renderer (Terminal/SVG/PNG), pure-JS 64-bar PTT waveform, WebP Sticker EXIF injector, AI providers, MCP server, HTTP Bridge, Dark-Mode Web Dashboard, Prometheus metrics, and offline Chaos Test Harness with zero extra runtime npm dependencies. |

---

## Platform Architecture

```mermaid
flowchart TB
    WA["WhatsApp Multi-Device Servers (Noise + Signal E2EE)"]
    WA <--> PROTO["Protocol Core & Socket Layer\n(WABinary · Signal · LID/PN · Custom Pairing · Smart Reconnect)"]
    PROTO --> CLIENT["WiersectClient & Domain Coordinators\n(messages · groups · chats · profile · newsletters · status)"]

    CLIENT --> RES["Resilience & Persistence\n(Anti-Spam Queue · SQLite Outbox · Circuit Breaker · Dedup · 9 Backends)"]
    CLIENT --> FLOW["Event & Routing Pipeline\n(Serializer + senderPn · Router + next() hears · Stage/Wizards · Hot-Reload Loader · Plugins)"]

    FLOW --> UI["Rich UI & Media\n(Buttons · Carousels · Flows · Sticker EXIF · Transcoder · QR Engine · vCard 3.0)"]
    FLOW --> BIZ["Business & Security Engines\n(RBAC/VIP/Quotas · Economy · Commerce Cart · CRM Helpdesk · Workflows · Campaigns · i18n · Guard)"]
    FLOW --> AI["AI & Agent Integrations\n(AiAgent · OpenAI/Gemini/Anthropic · Embedded MCP Server · Opt-In SentinelX SDK)"]

    CLIENT --> OPS["Control Plane & Verification\n(HTTP Bridge · Dark-Mode Dashboard · SSE · Prometheus /metrics · Fleet · Flight Recorder · Chaos Harness)"]
```

---

## Installation & Optional Peer Dependencies

Requires **Node.js `>= 20.0.0`** (ESM `"type": "module"`).

```bash
# Install from npm registry
npm install @wiersect/wacore

# Or install directly from a GitHub Release tarball
npm install https://github.com/wiersect/wacore/releases/download/v4.2.8/wiersect-wacore-4.2.8.tgz
```

### Optional Peer Dependencies

Core WhatsApp connectivity, routing, interactive UI, QR rendering, Redis RESP2, Vault encryption, AI Hub, MCP server, HTTP Bridge, Dashboard, and SentinelX SDK require **zero** extra packages. Install optional peers only for the capabilities you use:

| Optional Package / Binary | Unlocks | Install Command |
| --- | --- | --- |
| `better-sqlite3` | Single-file WAL SQLite auth (`./session.db`), `WiersectSqliteStore` (`./store.db`), SQLite Durable Outbox, and `createSqliteRbac` / `createSqliteEconomyEngine` / `createSqliteCartManager` | `npm install better-sqlite3` |
| `sharp` | High-speed PNG/JPEG → 512×512 WebP sticker conversion (`sendSticker`, `prepareStickerBuffer`) and media thumbnails | `npm install sharp` |
| `jimp` | Pure-JS fallback for image thumbnails when `sharp` is unavailable | `npm install jimp` |
| `link-preview-js` | Automatic rich URL link previews on outbound text messages | `npm install link-preview-js` |
| `audio-decode` | High-resolution PCM decoding for audio waveform extraction | `npm install audio-decode` |
| `ffmpeg` *(system binary)* | Animated WebP sticker transcoding & Opus PTT voice note encoding (`@wiersect/wacore/transcode`) | `apt install ffmpeg` / `brew install ffmpeg` |

---

## Quick Start (`connectWiersect`)

### 1. Single-File SQLite Bot + Terminal QR

```ts
import { connectWiersect } from '@wiersect/wacore'
import { renderQrTerminal } from '@wiersect/wacore/qr'

const client = await connectWiersect({
	session: './session.db',       // Single-file WAL SQLite auth (or './auth-folder', './bot.vault', 'redis://...', ':memory:')
	store: './store.db',           // Persistent SQLite message, contact & group metadata cache
	autoFetchVersion: true,        // Safely fetches latest WA Web version with fallback
	antiSpam: true,                // Built-in priority pacing queue with jitter
	autoReconnect: true,           // Smart non-destructive reconnect + instant 515 restart
	showBanner: true
})

client.ev.on('connection.update', ({ qr, connection }) => {
	if (qr) {
		console.log(renderQrTerminal(qr))
	}
	if (connection === 'open') {
		console.log(`Connected as ${client.user?.id}`)
	}
})

client.router.command('ping', async ctx => {
	await ctx.reply(`Pong! Latency: ${client.telemetry?.getSnapshot().commandLatency.avgMs ?? 0}ms`)
}, {
	description: 'Check bot latency',
	category: 'General'
})

client.router.command('help', async ctx => {
	await ctx.reply(client.router.generateHelpText('Bot Commands'))
})
```

### 2. First-Class Custom Crockford Base32 Phone Pairing

No manual `setTimeout` hacks or half-paired `401` crashes. `connectWiersect()` waits for the `pair-device` cycle, validates your custom 8-character code against WhatsApp's strict **Crockford Base32 alphabet** (`1-9`, `A-Z` excluding `0, I, O, U`), cleans up any dirty half-paired credentials on restart, and re-requests automatically if the pre-login socket drops:

```ts
import { connectWiersect } from '@wiersect/wacore'

const client = await connectWiersect({
	session: './session.db',
	store: './store.db',
	autoFetchVersion: true,
	pairing: {
		phoneNumber: '6281234567890', // International format without '+'
		customCode: 'WACR2026',       // 8 Crockford Base32 chars (no 0, I, O, U) — omit for random code
		delayMs: 1500,                // Delay after pair-device before companion_hello
		onCode: ({ formatted }) => {
			console.log(`Enter pairing code on WhatsApp -> Linked Devices: ${formatted}`)
		}
	}
})
```

---

## Routing, Middleware, Pass-Through `hears()` & `@lid` ↔ PN Resolution

Import from `@wiersect/wacore/router` (or use `client.router` directly):

- **Execution Order:** Global `use()` middleware → `action()` (interactive button/list clicks) → `command()` (prefix commands, default prefixes `['!', '.', '/']`) → `hears()` (regex/string text matchers with pass-through `next()`) → `onMedia()` (`image`, `video`, `ptv`, `audio`, `document`, `sticker`, `any`).
- **Automatic `@lid` ↔ PN Resolution:** Every `RouterContext` (`ctx`) resolves `ctx.senderPn` automatically via `signalRepository.lidMapping` so group messages from `@lid` participants still resolve to their phone JID (`@s.whatsapp.net`).
- **Automatic Command Telemetry:** Handled commands and latency percentiles (`avgMs`, `p50Ms`, `p95Ms`) are recorded automatically in `client.telemetry`.

```ts
import { Filters } from '@wiersect/wacore/router'

// Global middleware (Koa / Telegraf style)
client.router.use(async (ctx, next) => {
	console.log(`[${ctx.chat}] from ${ctx.senderPn ?? ctx.sender}: ${ctx.text}`)
	await next()
})

// Prefix command with built-in Filters (groupOnly, privateOnly, fromUsers, cooldown)
client.router.command(
	['kick', 'remove'],
	async ctx => {
		const target = ctx.mentions[0] ?? ctx.quoted?.sender
		if (!target) return ctx.reply('Tag or reply to a member.')
		await client.groups.remove(ctx.chat, [target])
		await ctx.react('✅')
	},
	{
		category: 'Moderation',
		description: 'Remove a member from the group',
		usage: '@user',
		middlewares: [
			Filters.groupOnly(ctx => ctx.reply('Group only!')),
			Filters.fromUsers(['6281234567890@s.whatsapp.net'], ctx => ctx.reply('Owners only!')),
			Filters.cooldown(3000, (ctx, ms) => ctx.reply(`Wait ${Math.ceil(ms / 1000)}s.`))
		]
	}
)

// Interactive button / list row click routing
client.router.action(/^order:buy:(.+)$/, async ctx => {
	const productId = ctx.match?.[1]
	await ctx.reply(`Adding product *${productId}* to your cart...`)
})

// Multi-layer non-prefix `hears()` with pass-through `await next()` or `return false`
client.router.hears(/^.+$/s, async (ctx, next) => {
	if (ctx.text.toLowerCase() === 'secret-quiz-answer') {
		await ctx.reply('🎉 Correct quiz answer!')
		return // Stops chain
	}
	await next() // Pass through to the next hears() route!
})

client.router.hears(/\b(harga|price)\b/i, async ctx => {
	await ctx.reply('Type `!catalog` to view our live product list.')
})

// Media listener
client.router.onMedia('sticker', async ctx => {
	const buf = await ctx.download()
	console.log(`Received ${buf.length}-byte sticker`)
})
```

---

## Hot-Reload Command Loader & Built-In Plugins

### Directory Hot-Reload Loader (`@wiersect/wacore/loader`)

Organize commands into nested category folders (`plugins/<category>/<command>.ts`) and hot-reload changes on save without restarting the WhatsApp socket. Helper/test files (`_helper.ts`, `_shared/*`, `*.test.*`, `*.spec.*`, `*.d.ts`) are automatically ignored by default, and custom `ignore` rules are supported:

```ts
// plugins/general/ping.ts
import { defineCommand } from '@wiersect/wacore/loader'

export default defineCommand({
	name: 'ping',
	aliases: ['p'],
	category: 'General',
	description: 'Ping the bot',
	cooldownMs: 2000,
	execute: async ctx => {
		await ctx.reply('Pong!')
	}
})
```

```ts
import { createPluginLoader } from '@wiersect/wacore/loader'

const loader = createPluginLoader(client, {
	directory: './plugins',
	recursive: true,
	ignore: /drafts\//, // Optional extra RegExp or `(filePath) => boolean`
	onLoad: info => console.log(`Loaded ${info.commands.join(', ')} from ${info.filePath}`),
	onError: (file, err) => console.error(`Failed to load ${file}:`, err)
})

await loader.loadAll()
loader.watch(150) // Live fs.watch hot-reload with debounce
```

### Built-In Plugins (`@wiersect/wacore/plugins`)

All plugins support clean runtime registration (`await client.register(plugin)`) and full teardown (`await client.unregister('plugin-name')`):

```ts
import {
	afkPlugin,
	antiCallPlugin,
	antiDeletePlugin,
	antiLinkPlugin,
	antiViewOncePlugin,
	autoReadPlugin,
	defineWiersectPlugin,
	rateLimitPlugin,
	welcomePlugin
} from '@wiersect/wacore/plugins'

await client.register(antiCallPlugin({ replyMessage: 'Sorry, this bot cannot accept calls.' }))
await client.register(welcomePlugin({ welcomeText: 'Welcome {user} to *{group}*!' }))
await client.register(antiLinkPlugin({ mode: 'delete', allowedDomains: ['github.com'] }))
await client.register(antiDeletePlugin({ reportJid: '6281234567890@s.whatsapp.net' }))
await client.register(antiViewOncePlugin({ forwardJid: '6281234567890@s.whatsapp.net' }))
await client.register(afkPlugin().plugin)
await client.register(rateLimitPlugin({ maxEvents: 5, windowMs: 10_000, muteDurationMs: 30_000 }).plugin)
await client.register(autoReadPlugin())
```

---

## Interactive UI, Carousels, Stickers, Media Transcoder & vCard 3.0

### Declarative Native Flow Interactive Buttons & Carousels (`@wiersect/wacore/interactive`)

Works reliably in both **1:1 private chats** and **groups** (no accidental `<bot biz_bot="1"/>` silent drop; pass `{ ai: true }` explicitly only if targeting 1P Bot flows):

```ts
import { Buttons, createCarousel, createInteractive } from '@wiersect/wacore/interactive'

// Interactive card with header image + single_select menu + quick_reply + CTA URL + copy code
await client.messages.sendInteractive(ctx.chat, {
	header: { image: { url: 'https://example.com/banner.jpg' } },
	body: 'Choose an action below:',
	footer: 'Powered by @wiersect/wacore',
	buttons: [
		Buttons.singleSelect('Browse Menu', [
			{
				title: 'Main Services',
				rows: [
					{ id: 'menu:catalog', title: 'Product Catalog', description: 'View available items' },
					{ id: 'menu:support', title: 'Live Support', description: 'Chat with an agent' }
				]
			}
		]),
		Buttons.quickReply('Check Status', 'action:status'),
		Buttons.copy('Copy Promo Code', 'WACORE25'),
		Buttons.url('Visit Docs', 'https://github.com/wiersect/wacore')
	]
})

// Swipeable horizontal carousel
const carousel = createCarousel()
	.body('Featured Products')
	.footer('Swipe left/right')
	.addCard(card =>
		card
			.headerImage({ url: 'https://example.com/item1.jpg' })
			.body('Pro Plan — $19/mo')
			.buttons([Buttons.quickReply('Buy Pro', 'order:buy:pro')])
	)
	.addCard(card =>
		card
			.headerImage({ url: 'https://example.com/item2.jpg' })
			.body('Enterprise Plan — $49/mo')
			.buttons([Buttons.quickReply('Buy Enterprise', 'order:buy:ent')])
	)
	.build()

await client.sendMessage(ctx.chat, carousel)
```

### Native OTP Verification Cards & Lifecycle Engine (`@wiersect/wacore/otp`)

Standalone, zero-SentinelX WhatsApp OTP verification with native **`Salin kode` / `Copy code` (`cta_copy`)** buttons, automatic expiration & used-state transitions into muted gray footer cards (`"Kode ini sudah kedaluwarsa."` / `"Kode ini sudah digunakan."` with copy button removed), salted HMAC-SHA256 hash storage (zero plaintext persisted to SQLite), resend cooldowns, sliding rate limits, and brute-force lockout:

```ts
import { createOtpManager, createSqliteOtpManager } from '@wiersect/wacore/otp'

// Stateless one-liner directly on client.messages
await client.messages.sendOtp(userJid, '781601', { ttlMs: 5 * 60_000, locale: 'id' })

// Full auto-expiring & verify-on-use lifecycle manager (in-memory or SQLite)
const otp = await createSqliteOtpManager('./store.db', client, {
	digits: 6,
	ttlMs: 5 * 60_000, // 5 minutes
	maxAttempts: 5,
	cooldownMs: 60_000,
	locale: 'id', // 'id' | 'en'
	onExpire: 'replace', // 'replace' | 'notify' | 'revoke' | 'edit' | 'none'
	onUsed: 'replace'
})

// 1. Sends "*781601* adalah kode verifikasi Anda..." + gray footer + native "Salin kode" button
const issued = await otp.issue(userJid, { purpose: 'login' })

// 2. When the user submits the code: verifies in constant time and automatically updates
//    the WhatsApp bubble to a button-less gray footer card ("Kode ini sudah digunakan.")
//    (or automatically flips to "Kode ini sudah kedaluwarsa." once ttlMs elapses!)
const check = await otp.verify(userJid, submittedCode, { purpose: 'login' })
if (!check.ok) {
	console.log('OTP rejected:', check.reason, check.attemptsRemaining)
}
```

### Rich Interactive HTML Apps & Meta AI Rich Responses (`@wiersect/wacore/rich`)

Send inline interactive HTML5/CSS/JS widgets & mini-games (such as 2048, slot machines, music searchers, or dashboards), encrypted HTML file artifacts, syntax-highlighted code blocks, tables, LaTeX, and maps using WhatsApp's `botForwardedMessage` → `richResponseMessage` (`AIRichResponseMessage` / `GenAIUnifiedResponse`) protocol:

```ts
import { createRichResponse, extractRichResponse } from '@wiersect/wacore/rich'

// 1) One-liner inline interactive HTML5/JS mini-app inside the chat bubble
await client.messages.sendRichHtml(
	userJid,
	`<div style="padding:16px;background:#0f172a;color:#fff;font-family:system-ui">
		<h3>Mini Counter</h3>
		<button onclick="this.textContent=Number(this.textContent)+1">0</button>
	</div>`,
	{
		title: 'Wiersect Mini App',
		height: 360,
		scrollControls: true,
		fallbackText: 'Buka di WhatsApp versi terbaru untuk menampilkan widget interaktif.'
	}
)

// 2) Encrypted HTML file artifact uploaded via WhatsApp CDN (GenAIFilePrimitive)
await client.messages.sendRichHtmlArtifact(userJid, '<html><body><h1>Interactive Artifact</h1></body></html>', {
	fileName: 'game.html',
	title: 'Mini Game'
})

// 3) Rich Markdown, syntax-highlighted Code, Tables, LaTeX & Maps with live edit
const sent = await client.messages.sendRichResponse(userJid, rich =>
	rich
		.title('System Report')
		.markdown('**All services healthy**')
		.code('const latencyMs = 12\nconsole.log("OK")', 'typescript')
		.table([['Service', 'Status'], ['API', 'UP'], ['SQLite', 'UP']])
		.latex('E = mc^2')
		.footer('Powered by @wiersect/wacore')
)

// Update the sent Rich Response bubble in place
await client.messages.editRichResponse(userJid, sent.key.id!, createRichResponse().markdown('**Updated Report**'))
```

> **Protocol note:** Inline HTML WebViews rely on WhatsApp's internal Meta AI Rich Response primitive (`botForwardedMessage` + `GenAIaeacdsnwHtmlPrimitive`), so rendering depends on the recipient's WhatsApp client version and may display an untrusted-media download confirmation prompt before opening.

### Stickers with WhatsApp EXIF Metadata, Media Inspector, FFmpeg Transcoding & vCard 3.0

```ts
import { buildVCard } from '@wiersect/wacore/contacts'
import { extractStickerExif, injectStickerExif } from '@wiersect/wacore/media'
import { inspectMediaBuffer, transcodeToOpusPtt, transcodeToWebpSticker } from '@wiersect/wacore/transcode'

// Auto-converts PNG/JPEG to 512x512 WebP (via sharp) and embeds WhatsApp pack EXIF metadata
await client.sendSticker(ctx.chat, imageBuffer, {
	packName: 'Wiersect Pack',
	packPublisher: '@wiersect/wacore',
	emojis: ['⚡', '🔥']
})

// Inspect binary magic bytes, MIME type & dimensions (PNG, JPEG, GIF, animated WebP, WAV, Ogg, MP3, MP4, PDF)
const info = inspectMediaBuffer(rawBuffer)

// Safe FFmpeg transcoding (animated WebP sticker & Opus PTT voice note with waveform)
const animSticker = await transcodeToWebpSticker(mp4Buffer, { animated: true, fps: 12 })
const voiceNote = await transcodeToOpusPtt(audioBuffer)

// Standards-compliant vCard 3.0 contact card
const vcard = buildVCard({ fullName: 'Wiersect Support', phone: '+6281234567890', organization: 'Wiersect' })
await client.sendMessage(ctx.chat, { contacts: { displayName: 'Wiersect Support', contacts: [{ vcard }] } })
```

---

## Conversational Multi-Step Wizard Scenes

Build stateful multi-step onboarding, checkout, or ticket forms with automatic TTL cleanup and `!cancel` / `!batal` escapes (`@wiersect/wacore/scenes`):

```ts
import { createWizardScene, WiersectStage } from '@wiersect/wacore/scenes'

const registerScene = createWizardScene(
	'register',
	async ctx => {
		await ctx.reply('Step 1/2 — What is your full name? (Type `!cancel` to abort)')
		ctx.wizard.next()
	},
	async ctx => {
		ctx.wizard.state.name = ctx.text.trim()
		await ctx.reply(`Nice to meet you, *${ctx.wizard.state.name}*! Step 2/2 — Send your email:`)
		ctx.wizard.next()
	},
	async ctx => {
		const email = ctx.text.trim()
		await ctx.reply(`✅ Registered *${ctx.wizard.state.name}* (${email})!`)
		ctx.scene.leave()
	}
)

const stage = new WiersectStage([registerScene], { ttlMs: 5 * 60_000 })
client.router.use(stage.middleware())

client.router.command('register', async ctx => {
	await (ctx as any).scene.enter('register')
})
```

---

## 9 Session & Store Backends + Encrypted `WBKP` Backup

### Supported Session Backends

| # | Backend | Subpath / Target | Best For |
| --- | --- | --- | --- |
| 1 | **In-Memory** | `session: ':memory:'` | Ephemeral serverless jobs & unit tests |
| 2 | **Multi-File Folder** | `session: './auth-folder'` | Classic file-per-key local setups |
| 3 | **Single-File SQLite (WAL)** | `session: './session.db'` | Production single-node bots (fast, atomic, zero folder bloat) |
| 4 | **AES-256-GCM Vault** | `session: { path: './bot.vault', passphrase }` | Encrypted-at-rest single-file sessions (`scrypt` + AES-256-GCM) |
| 5 | **Zero-Dep RESP2 Redis** | `session: 'redis://localhost:6379'` / `rediss://` | Distributed/containerized deployments without external Redis client deps |
| 6 | **PostgreSQL** | `usePostgresAuthState` (`@wiersect/wacore/adapters`) | Multi-tenant SaaS & managed Postgres clusters (`pg` / `postgres` executor) |
| 7 | **MySQL / MariaDB** | `useMysqlAuthState` (`@wiersect/wacore/adapters`) | Existing MySQL/MariaDB production stacks (`mysql2` executor) |
| 8 | **MongoDB** | `useMongoAuthState` (`@wiersect/wacore/adapters`) | Document-database fleets (`mongodb` collection adapter) |
| 9 | **Edge HTTP KV** | `useHttpKvAuthState` (`@wiersect/wacore/adapters`) | Cloudflare Workers KV, Upstash REST, or custom signed REST KV services |

### Encrypted Cross-Backend `WBKP` Backup (`@wiersect/wacore/backup`)

Migrate or snapshot credentials + all Signal key categories across any two backends (e.g., Folder → SQLite → Redis → Postgres) into a single `gzip` + `scrypt` + `AES-256-GCM` `.wbkp` file:

```ts
import { createEncryptedBackup, restoreEncryptedBackup } from '@wiersect/wacore/backup'
import { useWiersectAuthState } from '@wiersect/wacore/session'

const source = await useWiersectAuthState('./session.db')
const archiveBuffer = await createEncryptedBackup({
	state: source.state,
	passphrase: process.env.BACKUP_SECRET!
})

const target = await useWiersectAuthState('redis://127.0.0.1:6379')
await restoreEncryptedBackup({
	archive: archiveBuffer,
	passphrase: process.env.BACKUP_SECRET!,
	targetState: target.state
})
```

---

## Business Engines: RBAC, VIP, Quotas, Economy, Commerce, CRM, Workflows, Campaigns & i18n

### 8-Tier RBAC, VIP, Credits & Daily Quotas with SQLite Persistence (`@wiersect/wacore/rbac`)

Supports `banned < guest < user < vip < moderator < admin < superadmin < owner`, wildcard permissions (`group.*`, `*`), expiring VIP grants, automatic LID+PN owner matching, UTC-daily quota enforcement, and pure read-only `getQuotaStatus()`:

```ts
import { createSqliteRbac } from '@wiersect/wacore/rbac'

const rbac = await createSqliteRbac('./store.db', {
	owners: ['6281234567890@s.whatsapp.net'],
	dailyQuotas: {
		ai: { free: 5, vip: 100 },
		hd: { free: 3, vip: 50 }
	}
})

// Pure read-only quota check (never mutates records or writes SQLite)
client.router.command('profile', async ctx => {
	const jid = ctx.senderPn ?? ctx.sender
	const aiQuota = rbac.getQuotaStatus(jid, 'ai')
	await ctx.reply(
		`Role: *${rbac.getRole(jid)}*\nCredits: *${rbac.getCredits(jid)}*\nAI Quota: *${aiQuota.remaining}/${aiQuota.limit}*`
	)
})

// Guarded command with automatic quota deduction
client.router.command('ask', async ctx => {
	await ctx.reply('Processing AI request...')
}, {
	middlewares: [rbac.requireQuota('ai', 1)]
})
```

### Economy, Commerce Cart, CRM Helpdesk, Workflows, Campaigns & i18n

- **Gamified Economy (`@wiersect/wacore/economy`)**: `createSqliteEconomyEngine('./store.db')` — XP/levels, coin balances, daily check-in streaks, transfers, and leaderboards.
- **Commerce & Cart (`@wiersect/wacore/commerce`)**: `createSqliteCartManager('./store.db', { currency: 'IDR', taxRate: 0.11 })` — product catalog, carousel builder (`buildCatalogCarousel`), coupon/discount rules, formatted receipts, and timing-safe HMAC payment webhook verification (`verifyPaymentWebhookSignature`).
- **CRM Helpdesk (`@wiersect/wacore/crm`)**: `createHelpdesk({ agents })` — live-agent ticket assignment (least-loaded routing), bot-pause takeover middleware while an agent is active, transcript recording, SLA breach detection, and 1–5 star CSAT analytics.
- **No-Code JSON Workflows (`@wiersect/wacore/workflows`)**: `createWorkflowEngine()` — JSON-serializable multi-turn DAG chatbot flows (`message`, `ask`, `condition`, `webhook`, `delay`, `end`).
- **Audience Campaigns (`@wiersect/wacore/campaigns`)**: `createCampaignManager()` — tag-based segmentation, automatic `STOP` / `BERHENTI` opt-out compliance, spintax (`{Hi|Hello|Halo}`), and A/B broadcast variants.
- **Multi-Language i18n (`@wiersect/wacore/i18n`)**: `createI18n()` — automatic locale detection from WhatsApp country calling codes (`62` → `id`, `1` → `en`, `81` → `ja`, etc.) with `{{variable}}` interpolation.

---

## AI Agent Hub, Content Safety Firewall & Embedded MCP Server

### Zero-Dep Multi-Provider AI Agent (`@wiersect/wacore/ai`)

Supports **OpenAI, Groq, DeepSeek, OpenRouter, Ollama** (`openAiCompatibleProvider`), **Google Gemini Text + Vision** (`geminiProvider`), **Anthropic Claude** (`anthropicProvider`), and **SentinelX AI** (`sentinelxAiProvider`) with sliding-window memory and typed tool-calling:

```ts
import { createConversationMemory, createWiersectAiAgent, openAiCompatibleProvider } from '@wiersect/wacore/ai'
import { createContentGuard } from '@wiersect/wacore/guard'

const guard = createContentGuard({
	blockPromptInjection: true,
	blockApkUrls: true,
	blockRawIpUrls: true,
	maskPii: true
})

const agent = createWiersectAiAgent({
	systemPrompt: 'You are a helpful WhatsApp store assistant.',
	memory: createConversationMemory({ maxMessagesPerSession: 20 }),
	provider: openAiCompatibleProvider({
		apiKey: process.env.OPENAI_API_KEY,
		baseUrl: 'https://api.openai.com/v1', // Or Groq / DeepSeek / http://127.0.0.1:11434/v1 (Ollama)
		model: 'gpt-4o-mini'
	}),
	tools: [
		{
			name: 'get_order_status',
			description: 'Look up an order status by order ID',
			parameters: { type: 'object', properties: { orderId: { type: 'string' } }, required: ['orderId'] },
			execute: ({ orderId }) => ({ orderId, status: 'shipped', eta: 'Tomorrow' })
		}
	]
})

client.router.command('ai', async ctx => {
	const check = guard.inspect(ctx.argText)
	if (!check.safe) return ctx.reply(`Blocked by safety guard: ${check.reasons.join(', ')}`)
	const reply = await agent.chat(ctx.chat, check.sanitizedText, ctx)
	await ctx.reply(reply)
})
```

### Embedded Model Context Protocol (`@wiersect/wacore/mcp`)

Expose WhatsApp operations directly to MCP-compatible AI coding/agent clients via `stdio` (`npx wacore mcp --session ./session.db`) or over HTTP/SSE (`/mcp` on `client.bridge`):

```ts
const client = await connectWiersect({
	session: './session.db',
	mcp: true,
	bridge: { port: 3000, apiKey: process.env.BRIDGE_API_KEY }
})
await client.bridge!.start()
// MCP JSON-RPC 2.0 endpoint is now live at POST http://127.0.0.1:3000/mcp
```

---

## Resilience, Multi-Account Fleet, HTTP Bridge, Web Dashboard & Chaos Testing

### Durable SQLite Outbox, Circuit Breaker, Bridge & Dark-Mode Web Dashboard

```ts
const client = await connectWiersect({
	session: './session.db',
	store: './store.db',
	outbox: { sqlitePath: './outbox.db', maxAttempts: 5 }, // Crash-safe retry + DLQ + Circuit Breaker
	dedup: { maxEntries: 5000, ttlMs: 300_000 },           // Inbound duplicate stanza guard
	inspector: true,                                       // Blackbox flight recorder & firewall hooks
	bridge: {
		port: 8080,
		apiKey: process.env.BRIDGE_API_KEY,
		enableDashboard: true // Serves Dark-Mode Web Control Plane at GET /dashboard
	}
})
await client.bridge!.start()
```

Live HTTP Bridge endpoints include:
- `GET /dashboard` — Zero-dependency Dark-Mode Web Control Plane (live QR, connection state, telemetry, DLQ inspector)
- `GET /qr.svg` & `GET /qr.png` — Pure-JS live QR code images
- `GET /events` — Real-time Server-Sent Events (`SSE`) stream
- `GET /metrics` — Prometheus-compatible metrics exporter
- `GET /diagnostics` — Health, memory, queue depth & flight recorder snapshot
- `POST /send` — Authenticated REST outbound message API
- `POST /mcp` — Embedded MCP JSON-RPC 2.0 endpoint

### Multi-Account Fleet (`@wiersect/wacore/fleet`)

Manage multiple WhatsApp numbers under one coordinator with `round-robin`, `least-busy`, `sticky-jid`, and `weighted` dispatch strategies plus automatic failover:

```ts
import { createWiersectFleet } from '@wiersect/wacore/fleet'

const fleet = createWiersectFleet()
await fleet.addBot('sales-1', { session: './sales-1.db' }, { weight: 2, tags: ['sales'] })
await fleet.addBot('sales-2', { session: './sales-2.db' }, { weight: 1, tags: ['sales'] })

await fleet.sendMessage('628999000111@s.whatsapp.net', { text: 'Hello from our fleet!' }, {
	strategy: 'sticky-jid',
	tag: 'sales',
	failover: true
})
```

### Deterministic Offline & Chaos Test Harness (`@wiersect/wacore/testing`)

Test commands, button actions, wizard scenes, RBAC guards, plugins, and outbox retries in milliseconds with **zero network connection**:

```ts
import { createWiersectTestHarness } from '@wiersect/wacore/testing'

const harness = createWiersectTestHarness({
	chaos: { failNextCount: 0, latencyMs: 0 }
})

harness.client.router.command('hello', async ctx => {
	await ctx.reply(`Hi ${ctx.pushName}!`)
})

await harness.injectText('628111222333@s.whatsapp.net', '!hello')
console.log(harness.lastSent()?.content) // { text: 'Hi Test User!' }
await harness.close()
```

---

## Opt-In SentinelX Tools Ecosystem (`@wiersect/wacore/sentinelx`)

`@wiersect/wacore/sentinelx` is a **100% opt-in** integration for [`https://tools.sentinelx.me`](https://tools.sentinelx.me) (**232/232 native local endpoints across 18 categories** with zero third-party fallback). If you do not configure `sentinelx` or import `@wiersect/wacore/sentinelx`, it adds **zero network calls and zero runtime overhead**.

### Highlights
- **18 Typed Categories & 232 Local Endpoints:** `ai`, `downloader`, `maker`, `tools`, `convert`, `games`, `islami`, `info`, `news`, `stalker`, `search`, `primbon`, `random`, `anime`, `sound`, `text`, `textpro`, `database`, plus generic `sx.invoke(method, path, params)` and single-request multipart `sx.invokeMultipart(path, file, params)`.
- **Local Vision AI Image Editor (`ai.editImage`, `POST /api/v1/ai-image`):** Powered by SentinelX's local Vision Planner + Python engine (19 visual styles, rembg, DSLR bokeh, color splash, sticker outline, HD upscale, YuNet face-aware crop, frames, text overlay) with edit summary reporting and optional `{ directUpload: true }` multipart upload.
- **3 SOTA Local ONNX HD Enhancers (`tools.remini`, `tools.reminiFace`, `tools.reminiAnime`):** `4x-UltraSharp` general photo upscaling (`tools/remini`, 4× up to 3072px, cost 10), `CodeFormer` + `YuNet 2023` + `4x-UltraSharp` portrait/group face restoration (`tools/remini-face`, optional `fidelity` `0.0–1.0` default `0.65`, `faces_restored` telemetry, auto-fallback when no face detected, cost 12), and `RealESRGAN_x4plus_anime_6B` anime/manga/game/2D/sticker upscaling (`tools/remini-anime`, 4× up to 4096px, cost 10) — all supporting both URL/auto-upload and single-request `{ directUpload: true }`.
- **Zero-Boilerplate Media & Async Handling:** Passing a raw WhatsApp `Buffer` to `[Upload]` tools automatically uploads via multipart field `'file'` (`POST /api/v1/upload`, 0 quota cost) — or streams directly in one request when `directUpload: true` is passed — transparently polls `202` async jobs (`/job-status` with `quotaRefunded` detection), and exposes `res.cost` & `res.quotaLeft`.
- **Native WhatsApp Business Directory Lookup (`stalker.whatsappBusiness`):** Resolves E.164 normalization, country, Indonesian carrier, account classification (Official Business / Business / Personal), `nama_bisnis`, and `foto_profil` directly from SentinelX's native local directory lookup.
- **Rich Downloader Metadata & Multi-Slide Carousels:** `extractDownloaderMedia()` & `formatDownloaderCaption()` parse creator info, duration, and nullable engagement metrics (`views`, `likes`, `comments`, `shares` — skipping `null` hidden stats while keeping genuine `0`), detect MIME from `result[].type` & `ext`, and handle multi-item photo/video carousels.
- **Normalized Games & Upgraded Official Media Banks:** `sx.games.play()` automatically unwraps nested `data.data` payloads across all game banks (including `tebaklagu` with Apple iTunes HTTPS `.m4a` audio previews, `tebakkabupaten` with Wikimedia Commons official regency emblems, `tebakgambar`, `tebakbendera`, `tebakgame`, `family100`, `caklontong`), and `maker.welcome()` / `maker.goodbye()` accept optional or empty `pp` (`''`) to fall back to SentinelX's built-in default avatar.
- **Scoped Account API (`/api/account/v1`):** Full support for `accountKey: 'sxa_...'` (`getProfile`, `getQuota`, `listPackages`, `purchasePackage`, `listTransactions`, IP whitelist management, `revokeToken`).

```ts
import { connectWiersect } from '@wiersect/wacore'
import { extractDownloaderMedia, formatDownloaderCaption, sentinelxPlugin } from '@wiersect/wacore/sentinelx'

const client = await connectWiersect({
	session: './session.db',
	sentinelx: {
		apiKey: process.env.SENTINELX_API_KEY, // Developer tier (/api/v1) or use tier: 'free'
		accountKey: process.env.SENTINELX_ACCOUNT_KEY // Optional sxa_... for /api/account/v1
	}
})

// 1) Instant opt-in command packs (pick only the categories you want)
// Maker: !brat, !ttp (auto WebP stickers) | Tools: !remini, !reminiface [fidelity], !reminianime, !removebg, !ocr, !ssweb
// Downloader: !tiktok, !ig, !fb, !twitter, !ytmp4 (with engagement captions & multi-slide)
// AI: !sxai, !editimg | Info: !gempa, !kbbi | Islami: !jadwalsholat, !doa
// Games: !caklontong, !tebakkata, !tebakgambar, !tebakbendera, !tebaklagu, !tebakkabupaten
await client.register(
	sentinelxPlugin({
		categories: ['maker', 'tools', 'downloader', 'games'],
		onGameQuestion: (ctx, game, question) => {
			// Store question.jawaban in your quiz session manager
			console.log(`Started ${game} in ${ctx.chat}`)
		}
	})
)

// 2) Or invoke the typed SDK directly with raw WhatsApp Buffers
client.router.command('hd', async ctx => {
	const buf = await (ctx.isMedia ? ctx.download() : ctx.quoted?.download())
	if (!buf) return ctx.reply('Reply to a photo with `!hd`.')
	const res = await client.sentinelx!.tools.remini(buf)
	const { buffer } = await client.sentinelx!.downloadResult(res)
	await ctx.reply({ image: buffer, caption: `Enhanced! Quota left: ${res.quotaLeft ?? 'n/a'}` })
})
```

---

## Official `wacore` CLI (`npx wacore`)

| Command | Description |
| --- | --- |
| `npx wacore init <dir> [--template basic\|group-admin\|store-bot\|ai-agent\|gateway] [--with-sentinelx]` | Scaffold a production TypeScript bot project, `package.json`, `.env.example`, and `Dockerfile` |
| `npx wacore doctor [--json]` | Diagnose Node.js version, OS/RAM, optional native peers (`better-sqlite3`, `sharp`), and `ffmpeg` availability |
| `npx wacore qr <text>` | Render a pure-JS QR code directly in the terminal |
| `npx wacore vault inspect <file.vault>` | Inspect AES-256-GCM encrypted `.vault` KDF/cipher header metadata safely |
| `npx wacore backup inspect <file.wbkp>` | Inspect encrypted cross-backend `WBKP` backup header metadata |
| `npx wacore mcp [--session <target>] [--store <target>] [--mock]` | Start a Model Context Protocol (`MCP`) JSON-RPC 2.0 server over `stdio` |
| `npx wacore version` | Print `@wiersect/wacore` version and banner |

---

## Complete 47 ESM Subpath Exports Reference

| Category | Subpath Import | Key Exports |
| --- | --- | --- |
| **Core & Client** | `@wiersect/wacore` | Full barrel (`connectWiersect`, `createWiersectClient`, `makeWASocket`, `proto`, all modules) |
| | `@wiersect/wacore/client` | `connectWiersect`, `createWiersectClient`, `WiersectClient` |
| | `@wiersect/wacore/coordinators` | Domain facades (`messages`, `groups`, `chats`, `profile`, `newsletters`, `status`) |
| | `@wiersect/wacore/branding` | `WIERSECT_NAME`, `WIERSECT_VERSION`, `renderWiersectBanner` |
| | `@wiersect/wacore/lifecycle` | `createSmartReconnectPolicy`, reconnect context & fatal disconnect handling |
| | `@wiersect/wacore/pairing` | `normalizePhoneNumber`, `normalizeCustomPairingCode`, Crockford Base32 validator |
| | `@wiersect/wacore/serializer` | `serializeMessage`, `resolveMessageSenderPn`, `extractMessageText` |
| | `@wiersect/wacore/router` | `WiersectRouter`, `createWiersectRouter`, `Filters`, pass-through `HearsHandler` |
| | `@wiersect/wacore/collector` | `MessageCollector`, `awaitMessage`, `awaitButtonClick`, `awaitReaction` |
| | `@wiersect/wacore/scenes` | `WiersectStage`, `createWizardScene`, multi-step wizard session controller |
| | `@wiersect/wacore/scheduler` | `WiersectScheduler`, `createWiersectScheduler`, cron & delayed jobs |
| **AI & Agents** | `@wiersect/wacore/ai` | `createWiersectAiAgent`, `openAiCompatibleProvider`, `geminiProvider`, `anthropicProvider`, `createConversationMemory` |
| | `@wiersect/wacore/mcp` | `WiersectMcpServer`, `createWiersectMcpServer`, stdio & HTTP/SSE JSON-RPC 2.0 |
| | `@wiersect/wacore/workflows` | `createWorkflowEngine`, JSON-serializable DAG chatbot runner |
| | `@wiersect/wacore/guard` | `createContentGuard`, prompt-injection firewall, Luhn PII masker, URL/APK threat scanner |
| **Business & Growth** | `@wiersect/wacore/rbac` | `createRbac`, `createSqliteRbac`, `getQuotaStatus`, VIP, credits & middleware guards |
| | `@wiersect/wacore/economy` | `createEconomyEngine`, `createSqliteEconomyEngine`, XP, levels, coins & streaks |
| | `@wiersect/wacore/commerce` | `createCartManager`, `createSqliteCartManager`, receipts & HMAC payment verifier |
| | `@wiersect/wacore/crm` | `createHelpdesk`, `WiersectHelpdesk`, live-agent takeover, SLA & CSAT analytics |
| | `@wiersect/wacore/campaigns` | `createCampaignManager`, tags, `STOP`/`BERHENTI` opt-out, spintax A/B broadcasts |
| | `@wiersect/wacore/i18n` | `createI18n`, phone-prefix auto locale detection & interpolation |
| **Media & Rich UI** | `@wiersect/wacore/interactive` | `Buttons` (incl. `Buttons.otpCopy`), `createInteractive`, `createCarousel`, Flows, button response parser |
| | `@wiersect/wacore/otp` | `createOtpManager`, `createSqliteOtpManager`, `buildOtpMessage`, `buildOtpStatusMessage`, `generateOtpCode` |
| | `@wiersect/wacore/rich` | `createRichResponse`, `sendRichHtml`, `sendRichHtmlArtifact`, `sendRichResponse`, `editRichResponse`, `extractRichResponse` |
| | `@wiersect/wacore/media` | `sendStickerMessage`, `prepareStickerBuffer`, `injectStickerExif`, `extractStickerExif`, pure-JS PTT waveform |
| | `@wiersect/wacore/transcode` | `inspectMediaBuffer`, `transcodeToWebpSticker`, `transcodeToOpusPtt` |
| | `@wiersect/wacore/contacts` | `buildVCard`, `parseVCard`, vCard 3.0 contact helpers |
| | `@wiersect/wacore/qr` | `renderQrTerminal`, `renderQrSvg`, `renderQrPng` (zero-dep ISO 18004) |
| **Persistence & Backup** | `@wiersect/wacore/session` | `useWiersectAuthState`, `useMemoryAuthState`, `useSqliteAuthState` |
| | `@wiersect/wacore/vault` | `useEncryptedVaultAuthState`, `inspectVaultHeader` (AES-256-GCM + scrypt) |
| | `@wiersect/wacore/redis` | `WiersectResp2Client`, `useRedisAuthState`, `createWiersectRedisStore` |
| | `@wiersect/wacore/adapters` | `usePostgresAuthState`, `useMysqlAuthState`, `useMongoAuthState`, `useHttpKvAuthState` + stores |
| | `@wiersect/wacore/persistence` | `WiersectStateStore` & pluggable persistence contracts |
| | `@wiersect/wacore/store` | `createWiersectStore`, `createWiersectSqliteStore`, `WiersectMemoryStore`, `WiersectSqliteStore` |
| | `@wiersect/wacore/backup` | `createEncryptedBackup`, `restoreEncryptedBackup`, `inspectBackupHeader` (`WBKP`) |
| **Resilience & Ops** | `@wiersect/wacore/outbox` | `WiersectDurableOutbox`, `WiersectCircuitBreaker`, `WiersectDedupGuard` |
| | `@wiersect/wacore/queue` | `WiersectSendQueue`, priority anti-spam pacing, jitter & retries |
| | `@wiersect/wacore/inspector` | `WiersectInspector`, flight recorder & inbound/outbound policy firewall |
| | `@wiersect/wacore/telemetry` | `WiersectTelemetry`, latency histograms & Prometheus metrics renderer |
| | `@wiersect/wacore/fleet` | `createWiersectFleet`, `WiersectFleet`, multi-account routing & failover |
| | `@wiersect/wacore/bridge` | `WiersectHttpBridge`, `WiersectWebhookDispatcher` (HMAC-SHA256), REST & SSE |
| | `@wiersect/wacore/dashboard` | Dark-mode Web Control Plane renderer (`GET /dashboard`) |
| | `@wiersect/wacore/testing` | `createWiersectTestHarness`, offline message/button/call/poll injector & chaos faults |
| **Developer Ecosystem** | `@wiersect/wacore/cli` | `runWiersectCli`, project scaffolding & diagnostics |
| | `@wiersect/wacore/loader` | `createPluginLoader`, `defineCommand`, debounced `fs.watch` hot-reload |
| | `@wiersect/wacore/plugins` | `defineWiersectPlugin`, `antiCallPlugin`, `welcomePlugin`, `antiLinkPlugin`, `antiDeletePlugin`, `antiViewOncePlugin`, `afkPlugin`, `rateLimitPlugin`, `autoReadPlugin` |
| | `@wiersect/wacore/sentinelx` | *(Opt-In)* `createSentinelXClient`, `sentinelxPlugin`, `sentinelxAiProvider`, `extractDownloaderMedia`, `extractGameQuestion`, `formatDownloaderCaption`, `registerSentinelXMcpTools` |

---

## Runnable Examples & Development

Explore runnable TypeScript examples included in this repository:
- [Example/example-wiersect.ts](./Example/example-wiersect.ts) — Full-featured `@wiersect/wacore` bot starter
- [Example/example-buttons.ts](./Example/example-buttons.ts) — Interactive Native Flow buttons & carousels
- [Example/example-ai-bot.ts](./Example/example-ai-bot.ts) — Multi-provider AI bot with memory & tools
- [Example/example-store-bot.ts](./Example/example-store-bot.ts) — Commerce catalog, shopping cart & checkout bot

### Development & Verification

```bash
npm ci
npm run typecheck
npm run lint
npm run build
npm test
```

---

## License

MIT © [wiersect](https://github.com/wiersect) — see [LICENSE](./LICENSE).
