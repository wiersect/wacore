import { type FSWatcher, promises as fs, watch } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { WiersectPlugin } from '../Plugins'
import { Filters, type RouterHandler, type RouterMiddleware, type WiersectRouter } from '../Router'

export type WiersectCommandModule = {
	name: string
	aliases?: string[]
	description?: string
	category?: string
	usage?: string
	cooldownMs?: number
	cooldownMessage?: string
	groupOnly?: boolean
	privateOnly?: boolean
	allowedUsers?: string[]
	middlewares?: RouterMiddleware[]
	execute: RouterHandler
}

/**
 * Strongly-typed helper for authoring hot-reloadable command files loaded by `WiersectPluginLoader`.
 */
export const defineCommand = (mod: WiersectCommandModule): WiersectCommandModule => mod

export type PluginLoaderHost = {
	router: WiersectRouter
	register?: (plugin: WiersectPlugin) => Promise<void>
	unregister?: (pluginName: string) => Promise<void> | void | Promise<boolean> | boolean
}

export type PluginLoaderIgnore = RegExp | ((filePath: string) => boolean)

export type PluginLoaderOptions = {
	/** Root directory containing `.js`, `.mjs`, or `.ts` command/plugin files */
	directory: string
	/** Allowed file extensions (default: `['.js', '.mjs', '.ts']`) */
	extensions?: string[]
	/** Recurse into subdirectories (default: `true`) */
	recursive?: boolean
	/** Optional custom ignore rule (`RegExp` tested against relative/full path, or predicate returning `true` to skip) */
	ignore?: PluginLoaderIgnore
	/** Optional error hook when a file fails to import or register */
	onError?: (filePath: string, error: unknown) => void
	/** Optional callback invoked whenever a file is loaded or hot-reloaded */
	onLoad?: (info: LoadedFileRecord) => void
}

export type LoadedFileRecord = {
	filePath: string
	commands: string[]
	plugins: string[]
	loadedAt: number
}

const isCommandModule = (value: unknown): value is WiersectCommandModule => {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as WiersectCommandModule).name === 'string' &&
		typeof (value as WiersectCommandModule).execute === 'function'
	)
}

const isWiersectPlugin = (value: unknown): value is WiersectPlugin => {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as WiersectPlugin).name === 'string' &&
		typeof (value as WiersectPlugin).setup === 'function'
	)
}

const collectModulesFromExport = (
	exported: unknown
): { commands: WiersectCommandModule[]; plugins: WiersectPlugin[] } => {
	const commands: WiersectCommandModule[] = []
	const plugins: WiersectPlugin[] = []

	const inspect = (candidate: unknown) => {
		if (Array.isArray(candidate)) {
			for (const item of candidate) {
				inspect(item)
			}

			return
		}

		if (isCommandModule(candidate)) {
			commands.push(candidate)
		} else if (isWiersectPlugin(candidate)) {
			plugins.push(candidate)
		}
	}

	if (exported && typeof exported === 'object') {
		const modObj = exported as Record<string, unknown>
		if ('default' in modObj) {
			inspect(modObj.default)
		}

		for (const [k, v] of Object.entries(modObj)) {
			if (k !== 'default') {
				inspect(v)
			}
		}
	}

	return { commands, plugins }
}

const buildCommandMiddlewares = (cmd: WiersectCommandModule): RouterMiddleware[] => {
	const list: RouterMiddleware[] = []
	if (cmd.groupOnly) {
		list.push(Filters.groupOnly())
	}

	if (cmd.privateOnly) {
		list.push(Filters.privateOnly())
	}

	if (cmd.allowedUsers?.length) {
		list.push(Filters.fromUsers(cmd.allowedUsers))
	}

	if (cmd.cooldownMs && cmd.cooldownMs > 0) {
		list.push(
			Filters.cooldown(cmd.cooldownMs, async ctx => {
				if (cmd.cooldownMessage) {
					await ctx.reply(cmd.cooldownMessage)
				}
			})
		)
	}

	if (cmd.middlewares?.length) {
		list.push(...cmd.middlewares)
	}

	return list
}

const importFreshModule = async (absPath: string, isReload: boolean): Promise<unknown> => {
	const ext = extname(absPath).toLowerCase()
	if (isReload && (ext === '.mjs' || ext === '.js')) {
		const source = await fs.readFile(absPath, 'utf8')
		const hasExternalOrRelativeImport =
			/\b(?:from|import)\s*\(?\s*['"](?!node:|data:)/.test(source) || /\bimport\.meta\b/.test(source)
		if (!hasExternalOrRelativeImport) {
			const dataUrl = `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`
			return import(dataUrl)
		}
	}

	const url = `${pathToFileURL(absPath).href}?t=${Date.now()}_${Math.random().toString(36).slice(2)}`
	return import(url)
}

/**
 * Dynamic hot-reload directory loader for `@wiersect/wacore` commands and plugins.
 * Supports atomic in-place command replacement via `WiersectRouter.removeCommand()` and
 * debounced `fs.watch` live reloading without restarting the WhatsApp connection.
 */
export class WiersectPluginLoader {
	private readonly directory: string
	private readonly extensions: Set<string>
	private readonly recursive: boolean
	private readonly ignore?: PluginLoaderIgnore
	private readonly onError?: (filePath: string, error: unknown) => void
	private readonly onLoad?: (info: LoadedFileRecord) => void
	private readonly loaded = new Map<string, LoadedFileRecord>()
	private readonly inFlightLoads = new Map<string, Promise<LoadedFileRecord | undefined>>()
	private readonly pendingDebounce = new Map<string, ReturnType<typeof setTimeout>>()
	private watcher?: FSWatcher

	constructor(
		private readonly host: PluginLoaderHost,
		options: PluginLoaderOptions
	) {
		this.directory = resolve(options.directory)
		this.extensions = new Set((options.extensions ?? ['.js', '.mjs', '.ts']).map(e => e.toLowerCase()))
		this.recursive = options.recursive !== false
		this.ignore = options.ignore
		this.onError = options.onError
		this.onLoad = options.onLoad
	}

	private hasUnderscoreRelativeSegment(absPath: string): boolean {
		if (basename(absPath).startsWith('_')) {
			return true
		}

		const rel = relative(this.directory, absPath)
		if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
			return rel.split(/[\\/]/).some(segment => segment.startsWith('_'))
		}

		return false
	}

	private matchesCustomIgnore(absPath: string): boolean {
		if (!this.ignore) {
			return false
		}

		if (typeof this.ignore === 'function') {
			return Boolean(this.ignore(absPath))
		}

		const normalizedAbs = absPath.replace(/\\/g, '/')
		this.ignore.lastIndex = 0
		if (this.ignore.test(normalizedAbs)) {
			return true
		}

		const rel = relative(this.directory, absPath).replace(/\\/g, '/')
		if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
			this.ignore.lastIndex = 0
			return this.ignore.test(rel)
		}

		return false
	}

	private isEligibleFile(filePath: string): boolean {
		const abs = resolve(filePath)
		const base = basename(abs)
		if (/\.d\.[cm]?ts$/i.test(base) || /\.(?:test|spec)\.[^./\\]+$/i.test(base)) {
			return false
		}

		if (this.hasUnderscoreRelativeSegment(abs)) {
			return false
		}

		if (!this.extensions.has(extname(base).toLowerCase())) {
			return false
		}

		return !this.matchesCustomIgnore(abs)
	}

	private async scanDir(dir: string): Promise<string[]> {
		const entries = await fs.readdir(dir, { withFileTypes: true })
		const files: string[] = []
		for (const entry of entries) {
			const full = join(dir, entry.name)
			if (entry.isDirectory() && this.recursive) {
				if (entry.name.startsWith('_') || this.matchesCustomIgnore(full)) {
					continue
				}

				files.push(...(await this.scanDir(full)))
			} else if (entry.isFile() && this.isEligibleFile(full)) {
				files.push(full)
			}
		}

		return files.sort()
	}

	private async unloadFileAsync(abs: string): Promise<boolean> {
		const prev = this.loaded.get(abs)
		if (!prev) {
			return false
		}

		for (const cmdName of prev.commands) {
			this.host.router.removeCommand(cmdName)
		}

		if (this.host.unregister) {
			for (const pluginName of prev.plugins) {
				await this.host.unregister(pluginName)
			}
		}

		this.loaded.delete(abs)
		return true
	}

	unloadFile(filePath: string): boolean {
		const abs = resolve(filePath)
		const prev = this.loaded.get(abs)
		if (!prev) {
			return false
		}

		for (const cmdName of prev.commands) {
			this.host.router.removeCommand(cmdName)
		}

		if (this.host.unregister) {
			for (const pluginName of prev.plugins) {
				try {
					const result = this.host.unregister(pluginName)
					void Promise.resolve(result).catch(err => {
						this.onError?.(abs, err)
					})
				} catch (err) {
					this.onError?.(abs, err)
				}
			}
		}

		this.loaded.delete(abs)
		return true
	}

	private async loadFileInternal(abs: string): Promise<LoadedFileRecord | undefined> {
		try {
			const imported = await importFreshModule(abs, this.loaded.has(abs))
			const { commands, plugins } = collectModulesFromExport(imported)

			await this.unloadFileAsync(abs)

			const registeredCmds: string[] = []
			for (const cmd of commands) {
				this.host.router.removeCommand(cmd.name)
				this.host.router.command(cmd.name, cmd.execute, {
					aliases: cmd.aliases,
					description: cmd.description,
					category: cmd.category,
					usage: cmd.usage,
					middlewares: buildCommandMiddlewares(cmd)
				})
				registeredCmds.push(cmd.name)
			}

			const registeredPlugins: string[] = []
			for (const plugin of plugins) {
				if (this.host.register) {
					await this.host.register(plugin)
					registeredPlugins.push(plugin.name)
				}
			}

			const record: LoadedFileRecord = {
				filePath: abs,
				commands: registeredCmds,
				plugins: registeredPlugins,
				loadedAt: Date.now()
			}
			this.loaded.set(abs, record)
			this.onLoad?.(record)
			return record
		} catch (error) {
			this.onError?.(abs, error)
			return undefined
		}
	}

	loadFile(filePath: string): Promise<LoadedFileRecord | undefined> {
		const abs = resolve(filePath)
		if (!this.isEligibleFile(abs)) {
			return Promise.resolve(undefined)
		}

		const prev = this.inFlightLoads.get(abs)
		const current = (prev ? prev.catch(() => undefined) : Promise.resolve()).then(async () => {
			try {
				return await this.loadFileInternal(abs)
			} finally {
				if (this.inFlightLoads.get(abs) === current) {
					this.inFlightLoads.delete(abs)
				}
			}
		})
		this.inFlightLoads.set(abs, current)
		return current
	}

	async loadAll(): Promise<LoadedFileRecord[]> {
		const files = await this.scanDir(this.directory)
		const records: LoadedFileRecord[] = []
		for (const file of files) {
			const rec = await this.loadFile(file)
			if (rec) {
				records.push(rec)
			}
		}

		return records
	}

	listLoaded(): LoadedFileRecord[] {
		return Array.from(this.loaded.values())
	}

	watch(debounceMs = 120): void {
		if (this.watcher) {
			return
		}

		this.watcher = watch(this.directory, { recursive: this.recursive }, (_eventType, filename) => {
			if (!filename) {
				return
			}

			const abs = resolve(this.directory, String(filename))
			if (!this.isEligibleFile(abs)) {
				return
			}

			const existing = this.pendingDebounce.get(abs)
			if (existing) {
				clearTimeout(existing)
			}

			const timer = setTimeout(() => {
				this.pendingDebounce.delete(abs)
				void fs
					.access(abs)
					.then(() => this.loadFile(abs))
					.catch(() => {
						this.unloadFile(abs)
					})
			}, debounceMs)
			timer.unref?.()
			this.pendingDebounce.set(abs, timer)
		})
	}

	unwatch(): void {
		for (const timer of this.pendingDebounce.values()) {
			clearTimeout(timer)
		}

		this.pendingDebounce.clear()
		this.watcher?.close()
		this.watcher = undefined
	}
}

export const createPluginLoader = (host: PluginLoaderHost, options: PluginLoaderOptions): WiersectPluginLoader =>
	new WiersectPluginLoader(host, options)
