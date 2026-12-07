import {
	connectWiersect,
	createWiersectAiAgent,
	geminiProvider,
	openaiCompatibleProvider
} from '../src'

async function main() {
	const provider = process.env.GEMINI_API_KEY
		? geminiProvider({ apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL || 'gemini-2.0-flash' })
		: openaiCompatibleProvider({
				apiKey: process.env.AI_API_KEY,
				baseUrl: process.env.AI_BASE_URL || 'https://api.openai.com/v1',
				model: process.env.AI_MODEL || 'gpt-4o-mini'
			})

	const agent = createWiersectAiAgent({
		provider,
		systemPrompt: 'Kamu adalah asisten CS WhatsApp dari @wiersect/wacore. Jawab ringkas dan jelas.',
		tools: [
			{
				name: 'get_server_time',
				description: 'Mengambil waktu server UTC saat ini.',
				parameters: { type: 'object', properties: {}, additionalProperties: false },
				execute: () => ({ iso: new Date().toISOString() })
			}
		]
	})

	const client = await connectWiersect({
		session: './data/ai-bot-session.db',
		store: './data/ai-bot-store.db',
		showBanner: true,
		dedup: true,
		antiSpam: { minDelayMs: 500, jitterMs: 250, simulateTypingMs: 350 },
		autoReconnect: true
	})

	client.router.command('ai', agent.commandHandler({ enableVision: true }), {
		description: 'Tanya asisten AI (mendukung gambar/vision)',
		category: 'AI'
	})
	client.router.use(agent.middleware({ privateAutoReply: true, mentionOnlyInGroups: true, enableVision: true }))
}

void main()
