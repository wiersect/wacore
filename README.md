# @wiersect/wacore

Modular, zero-backdoor **WhatsApp Multi-Device Ultra Platform (v4.2.2)** — an end-to-end omnichannel, AI, automation, CRM, RBAC, commerce, media, security, and fleet ecosystem shipping **45 ESM subpath exports**, first-class custom Crockford Base32 phone pairing, bidirectional `@lid` ↔ PN resolution, SQLite state persistence for RBAC/Economy/Cart, an official `wacore` CLI binary, an optional opt-in **SentinelX Tools** SDK (`@wiersect/wacore/sentinelx`), and **zero added runtime npm dependencies**.

> Distributed under the **MIT License**. See [LICENSE](./LICENSE).

---

## Platform Pillars (v4.2.2 — 45 Modular Subpaths)

- **Hardened Multi-Device Protocol & First-Class Pairing (`@wiersect/wacore/client`, `@wiersect/wacore/pairing`, `@wiersect/wacore/serializer`, `@wiersect/wacore/router`)**: First-class `connectWiersect({ pairing: { phoneNumber, customCode }, autoFetchVersion: true })`, strict Crockford Base32 validation, automatic recovery of incomplete half-paired sessions, bidirectional `@lid` ↔ `@s.whatsapp.net` envelope & group metadata mapping, automatic `ctx.senderPn` resolution, automatic router command/latency telemetry, explicit opt-in `{ ai: true }` `<bot biz_bot="1"/>` on 1:1 interactive UI, `viewOnceMessageV2` / `V2Extension`, and `ptvMessage` support.

- **Zero-Dep QR Engine & Live Pairing Control Plane (`@wiersect/wacore/qr`, `@wiersect/wacore/dashboard`, `@wiersect/wacore/bridge`)**: Pure-JS ISO 18004 QR encoder (`renderQrTerminal`, `renderQrSvg`, `renderQrPng`), Dark-Mode Web Dashboard (`GET /dashboard`), live `/qr.svg` & `/qr.png`, real-time SSE (`/events`), Outbox DLQ API, Prometheus `/metrics`, `/diagnostics`, and `/mcp`.
- **RBAC, VIP, Quotas & Content Safety Firewall (`@wiersect/wacore/rbac`, `@wiersect/wacore/guard`)**: 8-tier role hierarchy, wildcard permissions, expiring VIP grants, credit wallets, UTC-daily quotas, optional SQLite persistence (`createSqliteRbac`, `createSqliteEconomyEngine`, `createSqliteCartManager`), LLM prompt-injection firewall, Luhn payment-card/token PII masker, and phishing/APK URL scanner.
- **CRM Helpdesk Handoff, No-Code JSON Workflows & Campaigns (`@wiersect/wacore/crm`, `@wiersect/wacore/workflows`, `@wiersect/wacore/campaigns`)**: Live-agent ticket routing & bot-pause takeover, SLA/CSAT analytics, JSON-serializable multi-turn DAG chatbot flows, audience tagging, `STOP`/`BERHENTI` opt-out compliance, and spintax A/B broadcasts.
- **AI Hub, Embedded MCP Server, i18n, Economy & Commerce (`@wiersect/wacore/ai`, `@wiersect/wacore/mcp`, `@wiersect/wacore/i18n`, `@wiersect/wacore/economy`, `@wiersect/wacore/commerce`)**: Zero-dep OpenAI/Groq/DeepSeek/Ollama, Gemini (Text+Vision) & Anthropic providers with sliding memory & tool-calling; native MCP JSON-RPC 2.0 server (`stdio` + HTTP/SSE); phone-prefix multi-language i18n; XP/coins/streaks/trivia engine; shopping cart, receipts & HMAC payment verifier.
- **Media Inspector, Transcoder, Pure-JS Waveform & vCard 3.0 (`@wiersect/wacore/transcode`, `@wiersect/wacore/media`, `@wiersect/wacore/contacts`, `@wiersect/wacore/interactive`)**: Binary media sniffer & dimension parser (PNG, JPEG, GIF, animated WebP, WAV, Ogg, MP3, MP4, PDF), safe FFmpeg animated WebP sticker & Opus PTT pipeline, pure-JS 64-bar PTT waveform, WebP Sticker EXIF, Albums, Status Mentions, WhatsApp Flows, and vCard 3.0.
- **9 Session Backends, Encrypted Backup, Durable Outbox, Hot-Reload Loader & Plugins (`@wiersect/wacore/adapters`, `@wiersect/wacore/backup`, `@wiersect/wacore/outbox`, `@wiersect/wacore/loader`, `@wiersect/wacore/plugins`, `@wiersect/wacore/cli`)**: Memory, Folder, SQLite, AES-256-GCM Vault, zero-dep RESP2 Redis, PostgreSQL, MySQL, MongoDB, Edge HTTP KV; gzip+AES-256-GCM cross-backend `WBKP` backups; crash-safe SQLite outbox + circuit breaker; `fs.watch` hot-reload loader; built-in plugins; and `npx wacore` CLI (`init`, `doctor`, `qr`, `vault`, `backup`, `mcp`).
- **100% Opt-In SentinelX Tools Ecosystem (`@wiersect/wacore/sentinelx`)**: Strictly opt-in (zero overhead & zero network calls unless explicitly configured) SDK for `https://tools.sentinelx.me` covering all 18 tool categories (230 endpoints), Developer (`/api/v1`) & Free (`/api/v1/free`) tiers, Account API (`/api/account/v1`), automatic multipart `Buffer` uploads (`/upload`), transparent `202` async `/job-status` polling, `sentinelxAiProvider()`, selectable `sentinelxPlugin()`, opt-in MCP tools, and `wacore init --with-sentinelx`.

---

## Installation & CLI

```bash
# Install directly from the GitHub Release tarball (recommended)
npm install https://github.com/wiersect/wacore/releases/download/v4.2.2/wiersect-wacore-4.2.2.tgz

# Scaffold a ready-to-run TypeScript bot + Dockerfile (add --with-sentinelx to opt in)
npx wacore init my-bot --template store-bot

# Check environment, render QR in terminal, or inspect encrypted vault/backup headers
npx wacore doctor
npx wacore qr "https://github.com/wiersect/wacore"
npx wacore backup inspect ./session.wbkp
```

---

## Modular Subpath Exports (45 Entrypoints)

| Category | Subpath Imports |
| --- | --- |
| **Core & Client** | `@wiersect/wacore`, `/client`, `/coordinators`, `/branding`, `/lifecycle`, `/pairing`, `/serializer`, `/router`, `/collector`, `/scenes`, `/scheduler` |
| **AI & Agents** | `/ai`, `/mcp`, `/workflows`, `/guard` |
| **Business & Growth** | `/crm`, `/commerce`, `/campaigns`, `/rbac`, `/i18n`, `/economy` |
| **Media & Rich UI** | `/interactive`, `/media`, `/transcode`, `/contacts`, `/qr` |
| **Persistence & Backup** | `/session`, `/vault`, `/redis`, `/adapters`, `/persistence`, `/store`, `/backup` |
| **Resilience & Ops** | `/outbox`, `/queue`, `/inspector`, `/telemetry`, `/fleet`, `/bridge`, `/dashboard`, `/testing` |
| **Developer Ecosystem** | `/cli`, `/loader`, `/plugins`, `/sentinelx` *(opt-in)* |

---

## Development & Verification

```bash
npm run typecheck
npm run lint
npm run build
npm test
```

See runnable examples in [Example/example-wiersect.ts](./Example/example-wiersect.ts), [Example/example-ai-bot.ts](./Example/example-ai-bot.ts), and [Example/example-store-bot.ts](./Example/example-store-bot.ts).
