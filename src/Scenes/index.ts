import type { RouterContext, RouterMiddleware } from '../Router'

export type WizardController = {
	readonly cursor: number
	readonly state: Record<string, unknown>
	next: () => void
	back: () => void
	selectStep: (stepIndex: number) => void
}

export type SceneController = {
	readonly current: string | undefined
	enter: (sceneId: string, initialState?: Record<string, unknown>) => Promise<void>
	leave: () => void
	reenter: () => Promise<void>
}

export type WizardContext = RouterContext & {
	scene: SceneController
	wizard: WizardController
}

export type WizardStepHandler = (ctx: WizardContext) => void | Promise<void>

export type WiersectWizardScene = {
	readonly id: string
	readonly steps: readonly WizardStepHandler[]
}

export type WiersectStageOptions = {
	/** Automatic scene session timeout in milliseconds (default: 300_000 = 5 minutes) */
	ttlMs?: number
	/** Lowercased commands that immediately abort and leave the active scene */
	cancelCommands?: string[]
	/** Optional callback invoked when a user cancels an active scene */
	onCancel?: (ctx: WizardContext, sceneId: string) => void | Promise<void>
	/** Optional callback invoked when an expired scene session is evicted */
	onTimeout?: (sessionKey: string, sceneId: string) => void
}

type ActiveSceneSession = {
	sceneId: string
	cursor: number
	state: Record<string, unknown>
	updatedAt: number
}

const DEFAULT_CANCEL_COMMANDS = ['!cancel', '/cancel', '.cancel', '!batal', '/batal']

/**
 * Defines a multi-step conversational wizard scene (e.g. checkout, onboarding, support ticket).
 */
export const createWizardScene = (id: string, ...steps: WizardStepHandler[]): WiersectWizardScene => {
	const trimmed = id.trim()
	if (!trimmed) {
		throw new Error('Wizard scene id must not be empty')
	}

	if (steps.length === 0) {
		throw new Error(`Wizard scene "${trimmed}" requires at least one step handler`)
	}

	return {
		id: trimmed,
		steps
	}
}

/**
 * Manages per-(chat, sender) active wizard sessions with TTL eviction, cancel escapes,
 * and seamless `WiersectRouter` middleware integration.
 */
export class WiersectStage {
	private readonly scenes = new Map<string, WiersectWizardScene>()
	private readonly sessions = new Map<string, ActiveSceneSession>()
	private readonly ttlMs: number
	private readonly cancelCommands: Set<string>
	private readonly onCancel?: WiersectStageOptions['onCancel']
	private readonly onTimeout?: WiersectStageOptions['onTimeout']

	constructor(scenes: WiersectWizardScene[] = [], options: WiersectStageOptions = {}) {
		this.ttlMs = Math.max(0, options.ttlMs ?? 300_000)
		this.cancelCommands = new Set((options.cancelCommands ?? DEFAULT_CANCEL_COMMANDS).map(c => c.toLowerCase()))
		this.onCancel = options.onCancel
		this.onTimeout = options.onTimeout

		for (const scene of scenes) {
			this.register(scene)
		}
	}

	register(scene: WiersectWizardScene): this {
		this.scenes.set(scene.id, scene)
		return this
	}

	getSessionKey(chat: string, sender: string): string {
		return `${chat}::${sender}`
	}

	getActiveSession(
		chat: string,
		sender: string
	): { sceneId: string; cursor: number; state: Record<string, unknown> } | undefined {
		const key = this.getSessionKey(chat, sender)
		const session = this.readValidSession(key)
		if (!session) {
			return undefined
		}

		return {
			sceneId: session.sceneId,
			cursor: session.cursor,
			state: { ...session.state }
		}
	}

	clearSession(chat: string, sender: string): boolean {
		return this.sessions.delete(this.getSessionKey(chat, sender))
	}

	clearAll(): void {
		this.sessions.clear()
	}

	private sweepExpiredSessions(now = Date.now()): void {
		if (this.ttlMs <= 0 || this.sessions.size === 0) {
			return
		}

		for (const [key, existing] of this.sessions) {
			if (now - existing.updatedAt > this.ttlMs) {
				this.sessions.delete(key)
				this.onTimeout?.(key, existing.sceneId)
			}
		}
	}

	private readValidSession(key: string): ActiveSceneSession | undefined {
		const existing = this.sessions.get(key)
		if (!existing) {
			return undefined
		}

		if (this.ttlMs > 0 && Date.now() - existing.updatedAt > this.ttlMs) {
			this.sessions.delete(key)
			this.onTimeout?.(key, existing.sceneId)
			return undefined
		}

		return existing
	}

	middleware(): RouterMiddleware {
		return async (baseCtx, next) => {
			this.sweepExpiredSessions()
			const sessionKey = this.getSessionKey(baseCtx.chat, baseCtx.sender)
			let session = this.readValidSession(sessionKey)

			const wizardCtx = baseCtx as WizardContext

			const runCurrentStep = async (): Promise<void> => {
				if (!session) {
					return
				}

				const scene = this.scenes.get(session.sceneId)
				if (!scene) {
					this.sessions.delete(sessionKey)
					session = undefined
					return
				}

				const handler = scene.steps[session.cursor]
				if (!handler) {
					this.sessions.delete(sessionKey)
					session = undefined
					return
				}

				session.updatedAt = Date.now()
				await handler(wizardCtx)
			}

			const sceneController: SceneController = {
				get current() {
					return session?.sceneId
				},
				enter: async (sceneId: string, initialState: Record<string, unknown> = {}) => {
					if (!this.scenes.has(sceneId)) {
						throw new Error(`Unknown wizard scene: "${sceneId}"`)
					}

					session = {
						sceneId,
						cursor: 0,
						state: { ...initialState },
						updatedAt: Date.now()
					}
					this.sessions.set(sessionKey, session)
					await runCurrentStep()
				},
				leave: () => {
					this.sessions.delete(sessionKey)
					session = undefined
				},
				reenter: async () => {
					if (!session) {
						return
					}

					const sceneId = session.sceneId
					await sceneController.enter(sceneId)
				}
			}

			const wizardController: WizardController = {
				get cursor() {
					return session?.cursor ?? 0
				},
				get state() {
					if (!session) {
						return {}
					}

					return session.state
				},
				next: () => {
					if (!session) {
						return
					}

					session.cursor++
					session.updatedAt = Date.now()
				},
				back: () => {
					if (!session) {
						return
					}

					session.cursor = Math.max(0, session.cursor - 1)
					session.updatedAt = Date.now()
				},
				selectStep: (stepIndex: number) => {
					if (!session) {
						return
					}

					session.cursor = Math.max(0, stepIndex)
					session.updatedAt = Date.now()
				}
			}

			wizardCtx.scene = sceneController
			wizardCtx.wizard = wizardController

			if (!session) {
				await next()
				return
			}

			const normalizedText = baseCtx.text.trim().toLowerCase()
			if (normalizedText && this.cancelCommands.has(normalizedText)) {
				const cancelledSceneId = session.sceneId
				sceneController.leave()
				await this.onCancel?.(wizardCtx, cancelledSceneId)
				return
			}

			await runCurrentStep()
		}
	}
}

export const createWiersectStage = (scenes?: WiersectWizardScene[], options?: WiersectStageOptions): WiersectStage =>
	new WiersectStage(scenes, options)
