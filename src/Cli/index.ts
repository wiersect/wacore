import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { arch, platform, totalmem } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { inspectBackupHeader } from '../Backup'
import { renderWiersectBanner, WIERSECT_NAME, WIERSECT_VERSION } from '../Branding'
import { renderQrTerminal } from '../Qr'
import { createWiersectTestHarness } from '../Testing'

export type CliTemplateName = 'basic' | 'group-admin' | 'store-bot' | 'ai-agent' | 'gateway'

export type WiersectCliIo = {
	stdout?: (text: string) => void
	stderr?: (text: string) => void
	cwd?: string
}

export type DoctorReport = {
	engine: string
	version: string
	nodeVersion: string
	nodeSupported: boolean
	platform: string
	arch: string
	totalMemoryMb: number
	optionalModules: {
		betterSqlite3: boolean
		sharp: boolean
	}
	binaries: {
		ffmpeg: boolean
	}
}

const VALID_TEMPLATES = new Set<CliTemplateName>(['basic', 'group-admin', 'store-bot', 'ai-agent', 'gateway'])

const checkOptionalModule = async (specifier: string): Promise<boolean> => {
	try {
		await import(specifier)
		return true
	} catch {
		return false
	}
}

const checkBinary = (bin: string): boolean => {
	try {
		execFileSync(bin, ['-version'], { stdio: 'ignore', timeout: 2_000 })
		return true
	} catch {
		return false
	}
}

/**
 * Inspects host runtime, optional native accelerators, and OS media tools for `@wiersect/wacore`.
 */
export const runDoctorCheck = async (): Promise<DoctorReport> => {
	const major = Number(process.versions.node.split('.')[0] ?? 0)
	const [betterSqlite3, sharp] = await Promise.all([
		checkOptionalModule('better-sqlite3'),
		checkOptionalModule('sharp')
	])
	return {
		engine: WIERSECT_NAME,
		version: WIERSECT_VERSION,
		nodeVersion: process.versions.node,
		nodeSupported: major >= 20,
		platform: platform(),
		arch: arch(),
		totalMemoryMb: Math.round(totalmem() / (1024 * 1024)),
		optionalModules: { betterSqlite3, sharp },
		binaries: { ffmpeg: checkBinary('ffmpeg') }
	}
}

const buildTemplateEntrySource = (template: CliTemplateName): string => {
	if (template === 'group-admin') {
		return `import {
\tantiCallPlugin,
\tantiDeletePlugin,
\tconnectWiersect,
\tmoderationPlugin,
\twelcomePlugin
} from '@wiersect/wacore'

const client = await connectWiersect({
\tsession: './data/session.db',
\tstore: './data/store.db',
\tshowBanner: true,
\tdedup: true,
\tantiSpam: { minDelayMs: 600, jitterMs: 300, simulateTypingMs: 350 },
\tautoReconnect: true,
\tplugins: [
\t\tantiCallPlugin({ replyMessage: 'Bot tidak menerima panggilan.' }),
\t\tmoderationPlugin({ antiGroupLink: true, maxMessagesInWindow: 6, windowMs: 5_000, action: 'delete' }),
\t\twelcomePlugin({ welcomeText: 'Selamat datang {user} di *{group}*!' }),
\t\tantiDeletePlugin({ replyInChat: true })
\t]
})

client.router.command('ping', ctx => ctx.reply('Pong! Group Admin Bot aktif.'))
`
	}

	if (template === 'store-bot') {
		return `import {
\tbuildCatalogCarousel,
\tbuildCheckoutInteractive,
\tconnectWiersect,
\tcreateCartManager,
\tformatReceiptText
} from '@wiersect/wacore'

const cart = createCartManager({ currency: 'IDR', taxRate: 0.11 })
cart.registerProduct({ id: 'pro', name: 'Paket Pro', price: 50_000, description: 'Akses penuh 30 hari' })
cart.registerProduct({ id: 'vip', name: 'Paket VIP', price: 120_000, description: 'Prioritas + support 24/7' })
cart.registerDiscount({ code: 'HEMAT10', type: 'percent', value: 10 })

const client = await connectWiersect({
\tsession: './data/session.db',
\tstore: './data/store.db',
\tshowBanner: true,
\tdedup: true,
\toutbox: true,
\tbridge: { port: Number(process.env.PORT || 3000), apiKey: process.env.BRIDGE_API_KEY },
\tantiSpam: true,
\tautoReconnect: true
})

client.router.command('katalog', async ctx => {
\tawait ctx.reply(buildCatalogCarousel(cart.listProducts()))
})

client.router.action(/^cart_add:(.+)$/, async ctx => {
\tconst productId = ctx.match?.[1] ?? ''
\tconst summary = cart.addItem(ctx.sender, productId, 1)
\tawait ctx.reply(buildCheckoutInteractive(summary, { paymentCode: '88001234567890' }))
})

client.router.action(/^order_confirm:/, async ctx => {
\tconst order = cart.checkout(ctx.sender)
\tawait ctx.reply(formatReceiptText(order, { storeName: 'Toko @wiersect/wacore' }))
})

await client.bridge?.start()
`
	}

	if (template === 'ai-agent') {
		return `import {
\tconnectWiersect,
\tcreateWiersectAiAgent,
\topenaiCompatibleProvider
} from '@wiersect/wacore'

const agent = createWiersectAiAgent({
\tprovider: openaiCompatibleProvider({
\t\tapiKey: process.env.AI_API_KEY,
\t\tbaseUrl: process.env.AI_BASE_URL || 'https://api.openai.com/v1',
\t\tmodel: process.env.AI_MODEL || 'gpt-4o-mini'
\t}),
\tsystemPrompt: 'Kamu adalah asisten WhatsApp yang ramah dan ringkas.'
})

const client = await connectWiersect({
\tsession: './data/session.db',
\tshowBanner: true,
\tdedup: true,
\tantiSpam: { minDelayMs: 500, simulateTypingMs: 400 },
\tautoReconnect: true
})

client.router.command('ai', agent.commandHandler({ enableVision: true }))
client.router.use(agent.middleware({ privateAutoReply: true, mentionOnlyInGroups: true }))
`
	}

	if (template === 'gateway') {
		return `import { connectWiersect, createSqliteOutboxStorage } from '@wiersect/wacore'

const client = await connectWiersect({
\tsession: process.env.REDIS_URL || './data/session.db',
\tstore: './data/store.db',
\tshowBanner: true,
\tinspector: true,
\tdedup: true,
\tmcp: true,
\toutbox: { storage: await createSqliteOutboxStorage('./data/outbox.db') },
\tantiSpam: true,
\tautoReconnect: true,
\tbridge: {
\t\tport: Number(process.env.PORT || 3000),
\t\thost: process.env.HOST || '0.0.0.0',
\t\tapiKey: process.env.BRIDGE_API_KEY || 'change-me'
\t}
})

const info = await client.bridge!.start()
console.log('Dashboard :', info.url + '/dashboard')
console.log('MCP HTTP  :', info.url + '/mcp')
console.log('Metrics   :', info.url + '/metrics?format=prometheus')
`
	}

	return `import { connectWiersect, createInteractive } from '@wiersect/wacore'

const client = await connectWiersect({
\tsession: './data/session.db',
\tstore: './data/store.db',
\tshowBanner: true,
\tdedup: true,
\tantiSpam: { minDelayMs: 500, jitterMs: 250, simulateTypingMs: 300 },
\tautoReconnect: true
})

client.router.command('ping', async ctx => {
\tawait ctx.react('⚡')
\tawait ctx.reply('Pong dari @wiersect/wacore!')
})

client.router.command('menu', async ctx => {
\tconst card = createInteractive()
\t\t.title('Bot @wiersect/wacore')
\t\t.body('Pilih menu di bawah ini:')
\t\t.quickReply('Cek Status', 'btn_status')
\tawait client.messages.sendInteractive(ctx.chat, card, { quoted: ctx.raw })
})

client.router.action('btn_status', ctx => ctx.reply('Status bot: ONLINE'))
`
}

/**
 * Scaffolds a turnkey TypeScript WhatsApp bot project configured for `@wiersect/wacore`.
 */
export const scaffoldWiersectProject = async (
	targetDir: string,
	template: CliTemplateName = 'basic'
): Promise<{ directory: string; template: CliTemplateName; files: string[] }> => {
	const absDir = resolve(targetDir)
	const pkgName =
		basename(absDir)
			.toLowerCase()
			.replace(/[^a-z0-9-_]/g, '-') || 'wiersect-bot'

	await fs.mkdir(join(absDir, 'src'), { recursive: true })

	const files: Record<string, string> = {
		'package.json': JSON.stringify(
			{
				name: pkgName,
				version: '1.0.0',
				type: 'module',
				private: true,
				scripts: {
					dev: 'tsx watch src/index.ts',
					start: 'tsx src/index.ts',
					build: 'tsc'
				},
				dependencies: {
					'@wiersect/wacore': `^${WIERSECT_VERSION}`
				},
				devDependencies: {
					'@types/node': '^22.0.0',
					tsx: '^4.19.0',
					typescript: '^5.7.0'
				}
			},
			null,
			2
		),
		'tsconfig.json': JSON.stringify(
			{
				compilerOptions: {
					target: 'ES2022',
					module: 'ESNext',
					moduleResolution: 'bundler',
					strict: true,
					esModuleInterop: true,
					skipLibCheck: true,
					outDir: 'dist'
				},
				include: ['src']
			},
			null,
			2
		),
		'.gitignore': 'node_modules/\ndist/\ndata/\n.env\n*.vault\n*.db\n*.db-wal\n*.db-shm\n',
		'.env.example':
			'PORT=3000\nBRIDGE_API_KEY=change-me\nVAULT_PASSPHRASE=\nREDIS_URL=\nAI_API_KEY=\nAI_BASE_URL=https://api.openai.com/v1\nAI_MODEL=gpt-4o-mini\n',
		Dockerfile: [
			'FROM node:22-alpine',
			'WORKDIR /app',
			'COPY package*.json ./',
			'RUN npm install --omit=dev',
			'COPY . .',
			'USER node',
			'EXPOSE 3000',
			'CMD ["npm", "start"]'
		].join('\n'),
		'src/index.ts': buildTemplateEntrySource(template)
	}

	const created: string[] = []
	for (const [relPath, content] of Object.entries(files)) {
		const full = join(absDir, relPath)
		await fs.writeFile(full, `${content}\n`, 'utf8')
		created.push(relPath)
	}

	return { directory: absDir, template, files: created }
}

/**
 * Inspects the 40-byte binary header of a `WVAC` AES-256-GCM encrypted session vault file
 * without decrypting secrets or exposing credentials.
 */
export const inspectVaultFile = async (filePath: string) => {
	const buf = await fs.readFile(resolve(filePath))
	if (buf.length < 40 || buf.toString('ascii', 0, 4) !== 'WVAC') {
		throw new Error('Not a valid @wiersect/wacore WVAC encrypted vault file')
	}

	return {
		magic: buf.toString('ascii', 0, 4),
		formatVersion: buf.readUInt8(4),
		scryptLogN: buf.readUInt8(5),
		scryptR: buf.readUInt8(6),
		scryptP: buf.readUInt8(7),
		saltPreviewHex: buf.subarray(8, 12).toString('hex') + '...',
		totalBytes: buf.length,
		ciphertextBytes: Math.max(0, buf.length - 56)
	}
}

const printHelp = (out: (msg: string) => void): void => {
	out(renderWiersectBanner({ useColor: false }))
	out('')
	out('Usage: wacore <command> [options]')
	out('')
	out('Commands:')
	out('  init <dir> [--template basic|group-admin|store-bot|ai-agent|gateway]  Scaffold a new bot project')
	out('  doctor [--json]                                                        Check Node, SQLite, sharp & ffmpeg')
	out('  vault inspect <file.vault>                                             Inspect WVAC vault header metadata')
	out(
		'  backup inspect <file.wbkp>                                             Inspect WBKP encrypted archive metadata'
	)
	out(
		'  qr <text>                                                              Render a zero-dep Unicode QR in terminal'
	)
	out(
		'  mcp                                                                    Start headless MCP JSON-RPC stdio server'
	)
	out(
		'  version                                                                Show installed @wiersect/wacore version'
	)
	out('  help                                                                   Show this help text')
}

/**
 * Programmatic & terminal entrypoint for the official `wacore` CLI.
 */
export const runWiersectCli = async (argv: string[], io: WiersectCliIo = {}): Promise<number> => {
	const out = io.stdout ?? (msg => process.stdout.write(`${msg}\n`))
	const err = io.stderr ?? (msg => process.stderr.write(`${msg}\n`))
	const cwd = io.cwd ?? process.cwd()

	const cmd = argv[0] ?? 'help'
	if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
		printHelp(out)
		return 0
	}

	if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
		out(`${WIERSECT_NAME} v${WIERSECT_VERSION}`)
		return 0
	}

	if (cmd === 'doctor') {
		const report = await runDoctorCheck()
		if (argv.includes('--json')) {
			out(JSON.stringify(report, null, 2))
		} else {
			out(`${report.engine} v${report.version} — Environment Doctor`)
			out(`  Node.js        : v${report.nodeVersion} (${report.nodeSupported ? 'OK' : 'Upgrade to >=20'})`)
			out(`  OS / Arch      : ${report.platform} / ${report.arch} (${report.totalMemoryMb} MB RAM)`)
			out(`  better-sqlite3 : ${report.optionalModules.betterSqlite3 ? 'installed' : 'optional (not installed)'}`)
			out(`  sharp          : ${report.optionalModules.sharp ? 'installed' : 'optional (not installed)'}`)
			out(`  ffmpeg         : ${report.binaries.ffmpeg ? 'available in PATH' : 'optional (not in PATH)'}`)
		}

		return 0
	}

	if (cmd === 'init') {
		const targetArg = argv[1]
		if (!targetArg || targetArg.startsWith('-')) {
			err('Usage: wacore init <directory> [--template basic|group-admin|store-bot|ai-agent|gateway]')
			return 1
		}

		const tplFlagIdx = argv.indexOf('--template')
		const tplRaw = tplFlagIdx >= 0 ? (argv[tplFlagIdx + 1] ?? 'basic') : 'basic'
		if (!VALID_TEMPLATES.has(tplRaw as CliTemplateName)) {
			err(`Unknown template "${tplRaw}". Available: ${Array.from(VALID_TEMPLATES).join(', ')}`)
			return 1
		}

		const res = await scaffoldWiersectProject(resolve(cwd, targetArg), tplRaw as CliTemplateName)
		out(`Created @wiersect/wacore (${res.template}) project in ${res.directory}`)
		out(`Files: ${res.files.join(', ')}`)
		return 0
	}

	if (cmd === 'vault' && argv[1] === 'inspect' && argv[2]) {
		try {
			const info = await inspectVaultFile(resolve(cwd, argv[2]))
			out(JSON.stringify(info, null, 2))
			return 0
		} catch (e) {
			err(e instanceof Error ? e.message : String(e))
			return 1
		}
	}

	if (cmd === 'backup' && argv[1] === 'inspect' && argv[2]) {
		try {
			const raw = await fs.readFile(resolve(cwd, argv[2]))
			out(JSON.stringify(inspectBackupHeader(raw), null, 2))
			return 0
		} catch (e) {
			err(e instanceof Error ? e.message : String(e))
			return 1
		}
	}

	if (cmd === 'qr' && argv[1]) {
		try {
			out(renderQrTerminal(argv.slice(1).join(' ')))
			return 0
		} catch (e) {
			err(e instanceof Error ? e.message : String(e))
			return 1
		}
	}

	if (cmd === 'mcp') {
		const harness = createWiersectTestHarness({ mcp: true })
		harness.client.mcp!.attachStdio(process.stdin, process.stdout)
		return 0
	}

	err(`Unknown command "${cmd}". Run "wacore help" to see available commands.`)
	return 1
}
