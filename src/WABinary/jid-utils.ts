export const S_WHATSAPP_NET = '@s.whatsapp.net'
export const OFFICIAL_BIZ_JID = '16505361212@c.us'
export const SERVER_JID = 'server@c.us'
export const PSA_WID = '0@c.us'
export const STORIES_JID = 'status@broadcast'
export const META_AI_JID = '13135550002@c.us'

export type JidServer =
	'c.us' | 'g.us' | 'broadcast' | 's.whatsapp.net' | 'call' | 'lid' | 'newsletter' | 'bot' | 'hosted' | 'hosted.lid'

export enum WAJIDDomains {
	WHATSAPP = 0,
	LID = 1,
	HOSTED = 128,
	HOSTED_LID = 129
}

export type JidWithDevice = {
	user: string
	device?: number
}

export type FullJid = JidWithDevice & {
	server: JidServer
	domainType?: number
}

export const getServerFromDomainType = (initialServer: string, domainType?: WAJIDDomains): JidServer => {
	switch (domainType) {
		case WAJIDDomains.LID:
			return 'lid'
		case WAJIDDomains.HOSTED:
			return 'hosted'
		case WAJIDDomains.HOSTED_LID:
			return 'hosted.lid'
		case WAJIDDomains.WHATSAPP:
		default:
			return initialServer as JidServer
	}
}

export const jidEncode = (user: string | number | null, server: JidServer, device?: number, agent?: number) => {
	return `${user || ''}${!!agent ? `_${agent}` : ''}${!!device ? `:${device}` : ''}@${server}`
}

const VALID_JID_SERVERS = new Set<string>([
	's.whatsapp.net',
	'c.us',
	'g.us',
	'broadcast',
	'call',
	'lid',
	'newsletter',
	'bot',
	'hosted',
	'hosted.lid',
	'msgr',
	'interop'
])

const resolveDomainType = (server: string, agent?: string): WAJIDDomains | number => {
	if (server === 'lid') {
		return WAJIDDomains.LID
	}

	if (server === 'hosted') {
		return WAJIDDomains.HOSTED
	}

	if (server === 'hosted.lid') {
		return WAJIDDomains.HOSTED_LID
	}

	if (agent) {
		return parseInt(agent, 10)
	}

	return WAJIDDomains.WHATSAPP
}

export const jidDecode = (jid: string | undefined): FullJid | undefined => {
	// todo: investigate how to implement hosted ids in this case
	if (typeof jid !== 'string' || /\s/.test(jid)) {
		return undefined
	}

	const sepIdx = jid.indexOf('@')
	if (sepIdx < 0) {
		return undefined
	}

	const server = jid.slice(sepIdx + 1)
	if (!VALID_JID_SERVERS.has(server)) {
		return undefined
	}

	if (sepIdx === 0) {
		return {
			server: server as JidServer,
			user: '',
			domainType: resolveDomainType(server),
			device: undefined
		}
	}

	const userCombined = jid.slice(0, sepIdx)
	const deviceParts = userCombined.split(':')
	if (deviceParts.length > 2) {
		return undefined
	}

	const [userAgent, device] = deviceParts
	if (device !== undefined && !/^\d+$/.test(device)) {
		return undefined
	}

	const agentParts = userAgent!.split('_')
	if (agentParts.length > 2) {
		return undefined
	}

	const [user, agent] = agentParts
	if (!user || (agent !== undefined && !/^\d+$/.test(agent))) {
		return undefined
	}

	return {
		server: server as JidServer,
		user,
		domainType: resolveDomainType(server, agent),
		device: device ? +device : undefined
	}
}

/** is the jid a user */
export const areJidsSameUser = (jid1: string | undefined, jid2: string | undefined) => {
	const u1 = jidDecode(jid1)?.user
	const u2 = jidDecode(jid2)?.user
	return Boolean(u1 && u2 && u1 === u2)
}

/** is the jid Meta AI */
export const isJidMetaAI = (jid: string | undefined) => Boolean(jid && jid.length > 4 && jid.endsWith('@bot'))
/** is the jid a PN user */
export const isPnUser = (jid: string | undefined) => Boolean(jid && jid.length > 15 && jid.endsWith('@s.whatsapp.net'))
/** is the jid a LID */
export const isLidUser = (jid: string | undefined) => Boolean(jid && jid.length > 4 && jid.endsWith('@lid'))
/** is the jid a broadcast */
export const isJidBroadcast = (jid: string | undefined) => Boolean(jid && jid.length > 10 && jid.endsWith('@broadcast'))
/** is the jid a group */
export const isJidGroup = (jid: string | undefined) => Boolean(jid && jid.length > 5 && jid.endsWith('@g.us'))
/** is the jid the status broadcast */
export const isJidStatusBroadcast = (jid: string) => jid === 'status@broadcast'
/** is the jid a newsletter */
export const isJidNewsletter = (jid: string | undefined) =>
	Boolean(jid && jid.length > 11 && jid.endsWith('@newsletter'))
/** is the jid a hosted PN */
export const isHostedPnUser = (jid: string | undefined) => Boolean(jid && jid.length > 7 && jid.endsWith('@hosted'))
/** is the jid a hosted LID */
export const isHostedLidUser = (jid: string | undefined) =>
	Boolean(jid && jid.length > 11 && jid.endsWith('@hosted.lid'))

const botRegexp = /^1313555\d{4}$|^131655500\d{2}$/

export const isJidBot = (jid: string | undefined) => jid && botRegexp.test(jid.split('@')[0]!) && jid.endsWith('@c.us')

export const jidNormalizedUser = (jid: string | undefined) => {
	const result = jidDecode(jid)
	if (!result) {
		return ''
	}

	const { user, server } = result
	return jidEncode(user, server === 'c.us' ? 's.whatsapp.net' : server)
}

export const transferDevice = (fromJid: string, toJid: string) => {
	const fromDecoded = jidDecode(fromJid)
	const deviceId = fromDecoded?.device || 0
	const toDecoded = jidDecode(toJid)
	if (!toDecoded) {
		return toJid
	}

	const { server, user } = toDecoded
	return jidEncode(user, server, deviceId)
}
