import { Boom } from '@hapi/boom'
import { randomUUID } from 'crypto'
import { proto } from 'protococktail'
import { gunzipSync } from 'zlib'
import type {
	MediaGenerationOptions,
	MessageGenerationOptionsFromContent,
	MessageRelayOptions,
	WAMediaUploadFunction,
	WAMessage,
	WAMessageContent
} from '../Types'
import { generateMessageIDV2, generateWAMessageFromContent, prepareWAMessageMedia } from '../Utils'

export const RICH_DEFAULT_BOT_JID = '867051314767696@bot'
export const RICH_FORWARD_ORIGIN_META_AI = proto.ContextInfo.ForwardOrigin.META_AI
export const RICH_BOT_ENTRY_POINT_META_AI_FORWARD = 31
export const RICH_SECTION_TYPENAME = 'GenAIUnifiedResponseSection'
export const RICH_HTML_PRIMITIVE = 'GenAIaeacdsnwHtmlPrimitive'
export const RICH_HTML_MIME_TYPE = 'text/html'
export const RICH_MAX_HTML_BYTES = 1_000_000

export type RichLayoutType =
	| 'Single'
	| 'Grid'
	| 'HScroll'
	| 'VStack'
	| 'ActionRow'
	| 'AddonAction'
	| 'FlexibleCountGrid'
	| 'RichListItem'
	| 'MultipleResponse'

export type RichUnifiedSection = {
	__typename?: string
	view_model: Record<string, unknown>
	[key: string]: unknown
}

export type RichScrollControlsOptions = {
	target?: string
	step?: number
	holdMs?: number
	size?: number
	side?: 'right' | 'left'
	inset?: number
}

export type RichHtmlSectionOptions = {
	/** Optional fixed viewport height in pixels inside the WhatsApp WebView bubble */
	height?: number
	/** Inject floating touch-friendly up/down scroll controls for long HTML widgets */
	scrollControls?: boolean | RichScrollControlsOptions
	/** Allowed external asset origins declared in `trusted_sources` */
	trustedSources?: string[]
	/** Fallback text stored in `submessages` for clients that do not render WebViews */
	fallbackText?: string
	/** Override the GraphQL primitive typename (default: `GenAIaeacdsnwHtmlPrimitive`) */
	typename?: string
}

export type RichImageOptions = {
	fallbackUrl?: string
	previewUrl?: string
	previewFallbackUrl?: string
}

export type RichLatexOptions = {
	imageUrl?: string
	width?: number
	height?: number
	fontHeight?: number
	padding?: number
}

export type RichMapPlace = {
	title: string
	latitude: number
	longitude: number
	address?: string
	body?: string
	itemType?: string
}

export type RichMapOptions = {
	centerLatitude?: number
	centerLongitude?: number
	latitudeDelta?: number
	longitudeDelta?: number
	showInfoList?: boolean
}

export type RichStatusOptions = {
	icon?: number
	inProgress?: boolean
	metaSearchApps?: string[]
	thoughtDurationSec?: number
}

export type RichFileArtifactOptions = {
	mimetype?: string
	fileName?: string
	title?: string
	id?: string
}

export type PreparedRichFileArtifact = {
	mediaId: string
	media: proto.IBotMediaMetadata
	documentMessage: proto.Message.IDocumentMessage
	section: RichUnifiedSection
	mediaDetails: proto.BotUnifiedResponseMutation.IMediaDetailsMetadata
}

export type RichBuildOptions = Omit<MessageGenerationOptionsFromContent, 'userJid'> & {
	userJid?: string
	/** Wrap `richResponseMessage` in `botForwardedMessage` (default: `true`) */
	forwardWrapper?: boolean
	/** Attach Meta AI forwarding metadata inside `contextInfo` (default: `true`) */
	forwarded?: boolean
	/** Bot JID stamped in `forwardedAiBotMessageInfo` (default: `867051314767696@bot`) */
	botJid?: string
	/** Forwarding score inside `contextInfo` (default: `1`) */
	forwardingScore?: number
	/** Bot entry point origin inside `botMessageSharingInfo` (default: `31`) */
	botEntryPointOrigin?: number
	/** Include `botMessageSharingInfo` when `forwarded` is true (default: `true`) */
	messageSharing?: boolean
	/** Include `unifiedResponse` JSON payload (default: `true`) */
	includesUnifiedResponse?: boolean
	/** Include fallback `submessages` array (default: `true`) */
	includesSubmessages?: boolean
	/** Optional session transparency banner notification metadata */
	notification?: boolean
	/** Optional disclaimer text shown in `sessionTransparencyMetadata` when `notification` is true */
	disclaimerText?: string
}

export type RichSendOptions = RichBuildOptions &
	Pick<MessageRelayOptions, 'additionalNodes' | 'additionalAttributes' | 'participant' | 'useUserDevicesCache'> & {
		/**
		 * Immediately follow up with a `MESSAGE_EDIT` relay to bypass the client-side download prompt on
		 * text/code/table/LaTeX/map rich cards. Defaults to `false` when HTML sections or file artifacts are present
		 * (preserving WhatsApp's trust download prompt), and `true` for non-HTML rich cards.
		 */
		bypassDownload?: boolean
	}

export type RichEditOptions = Omit<RichBuildOptions, 'quoted'> &
	Pick<MessageRelayOptions, 'additionalNodes' | 'additionalAttributes' | 'participant' | 'useUserDevicesCache'>

export type RichHtmlSendOptions = RichHtmlSectionOptions &
	RichSendOptions & {
		/** Optional card header disclaimer title (`botMetadata.messageDisclaimerText`) */
		title?: string
		/** Optional muted footer text below the HTML widget */
		footer?: string
	}

export type RichHtmlArtifactSendOptions = RichFileArtifactOptions &
	RichSendOptions & {
		/** Fallback label stored in `submessages` */
		fallbackText?: string
		/** Optional muted footer text */
		footer?: string
	}

export type RichRelayHost = {
	relayMessage: (jid: string, message: proto.IMessage, options: MessageRelayOptions) => Promise<string>
	waUploadToServer?: WAMediaUploadFunction
}

export type RichUploadHost = RichRelayHost & {
	waUploadToServer: WAMediaUploadFunction
}

export type ParsedRichResponse = {
	isBotForwarded: boolean
	messageType: proto.AIRichResponseMessageType | null | undefined
	submessages: proto.IAIRichResponseSubMessage[]
	unifiedResponse: Record<string, unknown> | undefined
	sections: RichUnifiedSection[]
	htmlPayloads: string[]
	fallbackText: string
	botMetadata: proto.IBotMetadata | undefined
	raw: proto.IAIRichResponseMessage
}

const LAYOUT_FIELD_MAP: Record<RichLayoutType, string> = {
	Single: 'primitive',
	Grid: 'primitives',
	HScroll: 'primitives',
	VStack: 'primitives',
	ActionRow: 'primitives',
	AddonAction: 'primitives',
	FlexibleCountGrid: 'primitives',
	RichListItem: 'text_content',
	MultipleResponse: 'responses'
}

const CODE_HIGHLIGHT_NAMES: Record<number, string> = {
	0: 'DEFAULT',
	1: 'KEYWORD',
	2: 'METHOD',
	3: 'STR',
	4: 'NUMBER',
	5: 'COMMENT'
}

const COMMON_CODE_KEYWORDS = new Set([
	'async',
	'await',
	'break',
	'case',
	'catch',
	'class',
	'const',
	'continue',
	'default',
	'def',
	'do',
	'elif',
	'else',
	'enum',
	'export',
	'extends',
	'false',
	'finally',
	'fn',
	'for',
	'from',
	'func',
	'function',
	'if',
	'impl',
	'import',
	'in',
	'interface',
	'let',
	'match',
	'new',
	'null',
	'package',
	'private',
	'pub',
	'public',
	'return',
	'static',
	'struct',
	'switch',
	'this',
	'throw',
	'true',
	'try',
	'type',
	'typeof',
	'undefined',
	'var',
	'void',
	'while',
	'yield'
])

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const toBase64String = (value: Uint8Array | Buffer | string | null | undefined): string | undefined => {
	if (value === undefined || value === null) {
		return undefined
	}

	if (typeof value === 'string') {
		return value
	}

	return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')
}

const stringifyEscapedJson = (value: unknown): string =>
	JSON.stringify(value)
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029')

/**
 * Encodes binary bytes into an inline `data:<mime>;base64,...` URI for self-contained HTML mini-apps.
 */
export const buildRichDataUri = (bytes: Buffer | Uint8Array, mimeType: string): string => {
	if (!mimeType?.includes('/')) {
		throw new Boom('buildRichDataUri requires a valid MIME type such as "image/png" or "audio/mpeg"', {
			statusCode: 400
		})
	}

	const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	if (buf.length === 0) {
		throw new Boom('buildRichDataUri requires non-empty bytes', { statusCode: 400 })
	}

	return `data:${mimeType};base64,${buf.toString('base64')}`
}

/**
 * Prepends fixed-height scrollable container CSS & bootstrap script so HTML widgets render at a deterministic
 * height inside WhatsApp's Android/iOS inline WebView without clipping or scroll fighting.
 */
export const buildFixedHeightHtml = (html: string, heightPx: number): string => {
	const px = Math.round(heightPx)
	if (!Number.isFinite(px) || px < 40) {
		throw new Boom('height must be a finite number >= 40 pixels', { statusCode: 400 })
	}

	return (
		`<style>html,body{margin:0;padding:0;height:${px}px;max-height:${px}px;overflow:hidden}` +
		`#__wacore_wrap{height:${px}px;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y}</style>` +
		'<script>document.addEventListener("DOMContentLoaded",function(){' +
		'var w=document.createElement("div");w.id="__wacore_wrap";' +
		'while(document.body.firstChild)w.appendChild(document.body.firstChild);' +
		'document.body.appendChild(w)});<' +
		'/script>' +
		html
	)
}

/**
 * Generates compact floating up/down scroll buttons for tall HTML mini-apps rendered inside WhatsApp WebViews.
 */
export const buildScrollControlsHtml = (options: RichScrollControlsOptions = {}): string => {
	const target = options.target?.trim() || '#__wacore_wrap'
	const step = Math.max(20, Math.round(options.step ?? 140))
	const holdMs = Math.max(16, Math.round(options.holdMs ?? 70))
	const size = Math.max(24, Math.round(options.size ?? 36))
	const side = options.side === 'left' ? 'left' : 'right'
	const inset = Math.max(0, Math.round(options.inset ?? 6))
	const gap = Math.max(4, Math.round(size / 6))
	const radius = Math.max(6, Math.round(size / 4))
	const fontPx = Math.max(12, Math.round(size / 2))

	return (
		`<style>#__wacore_sc{position:fixed;${side}:${inset}px;bottom:${inset}px;z-index:2147483647;` +
		`display:none;flex-direction:column;gap:${gap}px}` +
		`#__wacore_sc button{width:${size}px;height:${size}px;padding:0;border:0;border-radius:${radius}px;` +
		`background:rgba(0,0,0,.62);color:#fff;font:${fontPx}px/1 system-ui;touch-action:none;cursor:pointer}` +
		'#__wacore_sc button:disabled{opacity:.3}</style>' +
		'<script>(function(){' +
		`var S=${step},H=${holdMs},Q=${JSON.stringify(target)},box,up,dn,t=null;` +
		'function p(){return document.querySelector(Q)||document.scrollingElement||document.body}' +
		'function sync(){if(!box)return;var e=p(),r=e?e.scrollHeight-e.clientHeight:0;' +
		'box.style.display=r>4?"flex":"none";if(r<=4)return;up.disabled=e.scrollTop<=0;dn.disabled=e.scrollTop>=r-1}' +
		'function mv(d){var e=p();if(!e)return;e.scrollTop+=d;sync()}' +
		'function st(){if(t!==null){clearInterval(t);t=null}}' +
		'function pr(ev,d){ev.preventDefault();ev.stopPropagation();st();mv(d);t=setInterval(function(){mv(d)},H)}' +
		'function mk(lb,d){var b=document.createElement("button");b.type="button";b.textContent=lb;' +
		'b.addEventListener("pointerdown",function(e){pr(e,d)});' +
		'b.addEventListener("pointerup",st);b.addEventListener("pointercancel",st);return b}' +
		'document.addEventListener("DOMContentLoaded",function(){' +
		'box=document.createElement("div");box.id="__wacore_sc";up=mk("\\u25b2",-S);dn=mk("\\u25bc",S);' +
		'box.appendChild(up);box.appendChild(dn);document.body.appendChild(box);' +
		'var e=p();if(e)e.addEventListener("scroll",sync);window.addEventListener("resize",sync);sync()});' +
		'})();<' +
		'/script>'
	)
}

/**
 * Wraps a GenAI UX primitive or primitive array inside a `GenAIUnifiedResponseSection` layout container.
 */
export const richLayoutSection = (
	layout: RichLayoutType,
	data: Record<string, unknown> | Record<string, unknown>[],
	extra: Record<string, unknown> = {}
): RichUnifiedSection => {
	const field = LAYOUT_FIELD_MAP[layout] ?? (Array.isArray(data) ? 'primitives' : 'primitive')
	return {
		__typename: RICH_SECTION_TYPENAME,
		...extra,
		view_model: {
			[field]: data,
			__typename: `GenAI${layout}LayoutViewModel`
		}
	}
}

/**
 * Builds an inline interactive HTML5/CSS/JS section (`GenAIaeacdsnwHtmlPrimitive`) rendered inside WhatsApp's
 * sandboxed Rich Response WebView.
 */
export const richHtmlSection = (html: string, options: RichHtmlSectionOptions = {}): RichUnifiedSection => {
	if (typeof html !== 'string' || html.trim().length === 0) {
		throw new Boom('richHtmlSection requires a non-empty HTML string', { statusCode: 400 })
	}

	let payload = options.height !== undefined ? buildFixedHeightHtml(html, options.height) : html
	if (options.scrollControls) {
		payload += buildScrollControlsHtml(options.scrollControls === true ? undefined : options.scrollControls)
	}

	const byteLen = Buffer.byteLength(payload, 'utf8')
	if (byteLen > RICH_MAX_HTML_BYTES) {
		throw new Boom(`Rich HTML payload (${byteLen} bytes) exceeds ${RICH_MAX_HTML_BYTES} byte limit`, {
			statusCode: 413
		})
	}

	const typename = options.typename?.trim() || RICH_HTML_PRIMITIVE
	const trustedSources = Array.isArray(options.trustedSources) ? options.trustedSources.map(String) : []

	return richLayoutSection('Single', {
		payload,
		trusted_sources: trustedSources,
		__typename: typename
	})
}

export const richMarkdownSection = (text: string): RichUnifiedSection =>
	richLayoutSection('Single', {
		text,
		__typename: 'GenAIMarkdownTextUXPrimitive'
	})

export const richDividerSection = (dividerType = 'HORIZONTAL_LINE'): RichUnifiedSection =>
	richLayoutSection('Single', {
		divider_type: dividerType,
		__typename: 'GenAIDividerPrimitive'
	})

export const richSpacerSection = (spacing = 1): RichUnifiedSection =>
	richLayoutSection('Single', {
		spacing,
		__typename: 'GenAISpacerPrimitive'
	})

export const richImageSection = (url: string, options: RichImageOptions = {}): RichUnifiedSection =>
	richLayoutSection('Single', {
		full_image: { url, url_fallback: options.fallbackUrl ?? '' },
		preview_image: {
			url: options.previewUrl ?? url,
			url_fallback: options.previewFallbackUrl ?? options.fallbackUrl ?? ''
		},
		__typename: 'GenAIImagePrimitive'
	})

export const richLatexSection = (expression: string, options: RichLatexOptions = {}): RichUnifiedSection =>
	richLayoutSection('Single', {
		latex_expression: expression,
		...(options.imageUrl
			? {
					latex_image: {
						url: options.imageUrl,
						width: options.width ?? 100,
						height: options.height ?? 100
					},
					font_height: options.fontHeight ?? 83.333333333333,
					padding: options.padding ?? 15
				}
			: {}),
		__typename: 'GenAILatexUXPrimitive'
	})

export const richThinkingSection = (title: string, options: RichStatusOptions = {}): RichUnifiedSection =>
	richLayoutSection('Single', {
		title,
		icon: options.icon ?? 1,
		is_in_progress: options.inProgress ?? true,
		meta_search_apps: options.metaSearchApps ?? [],
		...(options.thoughtDurationSec !== undefined ? { thought_duration_sec: Number(options.thoughtDurationSec) } : {}),
		__typename: 'GenAIBotThinkingStatusPrimitive'
	})

export const richProgressSection = (title: string, options: RichStatusOptions = {}): RichUnifiedSection =>
	richLayoutSection('Single', {
		title,
		icon: options.icon ?? 1,
		is_in_progress: options.inProgress ?? true,
		meta_search_apps: options.metaSearchApps ?? [],
		...(options.thoughtDurationSec !== undefined ? { thought_duration_sec: Number(options.thoughtDurationSec) } : {}),
		__typename: 'GenAIBotProgressStatusPrimitive'
	})

export const richFooterTextSection = (text: string): RichUnifiedSection =>
	richLayoutSection('Single', {
		text,
		__typename: 'GenAIMetadataTextPrimitive'
	})

const tokenizeCode = (
	code: string
): {
	protoBlocks: proto.AIRichResponseCodeMetadata.IAIRichResponseCodeBlock[]
	unifiedBlocks: Array<{ content: string; type: string }>
} => {
	const protoBlocks: proto.AIRichResponseCodeMetadata.IAIRichResponseCodeBlock[] = []
	const pushToken = (codeContent: string, highlightType: number) => {
		if (!codeContent) {
			return
		}

		const last = protoBlocks[protoBlocks.length - 1]
		if (last?.highlightType === highlightType) {
			last.codeContent = `${last.codeContent ?? ''}${codeContent}`
			return
		}

		protoBlocks.push({ codeContent, highlightType })
	}

	const tokenPattern =
		/(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g
	let cursor = 0
	let match: RegExpExecArray | null
	while ((match = tokenPattern.exec(code)) !== null) {
		if (match.index > cursor) {
			pushToken(code.slice(cursor, match.index), 0)
		}

		const token = match[0]
		let highlight = 0
		if (token.startsWith('//') || token.startsWith('/*') || token.startsWith('#')) {
			highlight = 5
		} else if (token.startsWith('"') || token.startsWith("'") || token.startsWith('`')) {
			highlight = 3
		} else if (/^\d/.test(token)) {
			highlight = 4
		} else if (COMMON_CODE_KEYWORDS.has(token)) {
			highlight = 1
		} else if (code[tokenPattern.lastIndex] === '(') {
			highlight = 2
		}

		pushToken(token, highlight)
		cursor = tokenPattern.lastIndex
	}

	if (cursor < code.length) {
		pushToken(code.slice(cursor), 0)
	}

	if (protoBlocks.length === 0) {
		protoBlocks.push({ codeContent: code, highlightType: 0 })
	}

	return {
		protoBlocks,
		unifiedBlocks: protoBlocks.map(block => ({
			content: block.codeContent ?? '',
			type: CODE_HIGHLIGHT_NAMES[block.highlightType ?? 0] ?? 'DEFAULT'
		}))
	}
}

export const richCodeSection = (
	code: string,
	language = 'text'
): { section: RichUnifiedSection; submessage: proto.IAIRichResponseSubMessage } => {
	const { protoBlocks, unifiedBlocks } = tokenizeCode(code)
	const section = richLayoutSection('Single', {
		language,
		code_blocks: unifiedBlocks,
		__typename: 'GenAICodeUXPrimitive'
	})
	const submessage: proto.IAIRichResponseSubMessage = {
		messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_CODE,
		codeMetadata: {
			codeLanguage: language,
			codeBlocks: protoBlocks
		}
	}
	return { section, submessage }
}

export const richTableSection = (
	rows: string[][],
	title = ''
): { section: RichUnifiedSection; submessage: proto.IAIRichResponseSubMessage } => {
	if (!Array.isArray(rows) || rows.length === 0) {
		throw new Boom('richTableSection requires at least 1 row', { statusCode: 400 })
	}

	const maxCols = Math.max(...rows.map(r => r.length))
	const normalizedRows = rows.map(r => [...r, ...Array(Math.max(0, maxCols - r.length)).fill('')])
	const unifiedRows = normalizedRows.map((cells, idx) => ({
		is_header: idx === 0,
		cells
	}))

	const section = richLayoutSection('Single', {
		rows: unifiedRows,
		__typename: 'GenATableUXPrimitive'
	})
	const submessage: proto.IAIRichResponseSubMessage = {
		messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_TABLE,
		tableMetadata: {
			title,
			rows: unifiedRows.map(r => ({
				items: r.cells,
				...(r.is_header ? { isHeading: true } : {})
			}))
		}
	}
	return { section, submessage }
}

export const richMapSection = (
	places: RichMapPlace[],
	options: RichMapOptions = {}
): { section: RichUnifiedSection; submessage: proto.IAIRichResponseSubMessage } => {
	if (!Array.isArray(places) || places.length === 0) {
		throw new Boom('richMapSection requires at least 1 place', { statusCode: 400 })
	}

	const first = places[0]!
	const centerLat = options.centerLatitude ?? first.latitude
	const centerLng = options.centerLongitude ?? first.longitude
	const latDelta = options.latitudeDelta ?? 0.05
	const lngDelta = options.longitudeDelta ?? 0.05

	const section = richLayoutSection('Single', {
		center_latitude: centerLat,
		center_longitude: centerLng,
		latitude_delta: latDelta,
		longitude_delta: lngDelta,
		show_info_list: options.showInfoList ?? true,
		places: places.map(place => ({
			title: place.title,
			item_type: place.itemType ?? 'PLACE',
			address: {
				latitude: place.latitude,
				longitude: place.longitude,
				...(place.address ? { street_address: place.address } : {})
			},
			__typename: 'GenAIPlaceDetailsItem'
		})),
		__typename: 'GenAIMapPrimitive'
	})

	const submessage: proto.IAIRichResponseSubMessage = {
		messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_MAP,
		mapMetadata: {
			centerLatitude: centerLat,
			centerLongitude: centerLng,
			latitudeDelta: latDelta,
			longitudeDelta: lngDelta,
			showInfoList: options.showInfoList ?? true,
			annotations: places.map((place, index) => ({
				annotationNumber: index + 1,
				latitude: place.latitude,
				longitude: place.longitude,
				title: place.title,
				body: place.body ?? place.address ?? ''
			}))
		}
	}

	return { section, submessage }
}

/**
 * Encrypts and uploads an HTML/file payload to WhatsApp media CDN and returns a `GenAIFilePrimitive` section
 * paired with `BotUnifiedResponseMutation.IMediaDetailsMetadata` for `botMetadata.unifiedResponseMutation`.
 */
export const prepareRichFileArtifact = async (
	host: RichUploadHost,
	content: string | Buffer | Uint8Array,
	options: RichFileArtifactOptions = {}
): Promise<PreparedRichFileArtifact> => {
	if (!host?.waUploadToServer) {
		throw new Boom('prepareRichFileArtifact requires a client/socket with waUploadToServer', { statusCode: 400 })
	}

	const rawBuf =
		typeof content === 'string'
			? Buffer.from(content, 'utf8')
			: Buffer.isBuffer(content)
				? content
				: Buffer.from(content.buffer, content.byteOffset, content.byteLength)

	if (rawBuf.length === 0) {
		throw new Boom('prepareRichFileArtifact content cannot be empty', { statusCode: 400 })
	}

	const mimetype = options.mimetype ?? RICH_HTML_MIME_TYPE
	const fileName = options.fileName ?? 'app.html'
	const mediaGenOptions: MediaGenerationOptions = { upload: host.waUploadToServer }
	const prepared = await prepareWAMessageMedia({ document: rawBuf, mimetype, fileName }, mediaGenOptions)
	const documentMessage = prepared.documentMessage
	if (!documentMessage) {
		throw new Boom('Failed to prepare document media for rich file artifact', { statusCode: 500 })
	}

	const media: proto.IBotMediaMetadata = {
		...(documentMessage.fileSha256 ? { fileSha256: toBase64String(documentMessage.fileSha256) } : {}),
		...(documentMessage.mediaKey ? { mediaKey: toBase64String(documentMessage.mediaKey) } : {}),
		...(documentMessage.fileEncSha256 ? { fileEncSha256: toBase64String(documentMessage.fileEncSha256) } : {}),
		...(documentMessage.directPath ? { directPath: documentMessage.directPath } : {}),
		...(documentMessage.mediaKeyTimestamp ? { mediaKeyTimestamp: Number(documentMessage.mediaKeyTimestamp) } : {}),
		...(documentMessage.mimetype ? { mimetype: documentMessage.mimetype } : {})
	}

	const mediaId = options.id?.trim() || randomUUID()
	const fileExtension = fileName.includes('.') ? (fileName.split('.').pop() ?? '') : ''

	const section = richLayoutSection('Single', {
		title: options.title ?? fileName,
		url: documentMessage.url ?? '',
		file_extension: fileExtension,
		file_length: Number(documentMessage.fileLength) || rawBuf.length,
		preview_image: {
			media_id: mediaId,
			mime_type: mimetype,
			url: documentMessage.url ?? '',
			url_fallback: ''
		},
		__typename: 'GenAIFilePrimitive'
	})

	return {
		mediaId,
		media,
		documentMessage,
		section,
		mediaDetails: {
			id: mediaId,
			previewMedia: media,
			highResMedia: media
		}
	}
}

/**
 * Fluent builder for WhatsApp Meta AI–style Rich Responses (`botForwardedMessage` -> `richResponseMessage`):
 * supports inline interactive HTML5/CSS/JS widgets & mini-games (`GenAIaeacdsnwHtmlPrimitive`),
 * encrypted HTML file artifacts (`GenAIFilePrimitive`), Markdown, syntax-highlighted Code, Tables, LaTeX, and Maps.
 */
export class RichResponseBuilder {
	private readonly sections: RichUnifiedSection[] = []
	private readonly footerSections: RichUnifiedSection[] = []
	private readonly submessages: proto.IAIRichResponseSubMessage[] = []
	private readonly mediaDetailsList: proto.BotUnifiedResponseMutation.IMediaDetailsMetadata[] = []
	private disclaimerTitle?: string
	private footerText?: string
	private customResponseId?: string
	private customBotResponseId?: string
	private extraBotMetadata: Partial<proto.IBotMetadata> = {}
	private extraContextInfo: Partial<proto.IContextInfo> = {}
	private hasHtmlOrArtifact = false

	title(text: string): this {
		this.disclaimerTitle = text
		return this
	}

	footer(text: string): this {
		this.footerText = text
		return this
	}

	responseId(id: string): this {
		this.customResponseId = id
		return this
	}

	botResponseId(id: string): this {
		this.customBotResponseId = id
		return this
	}

	botMetadata(metadata: Partial<proto.IBotMetadata>): this {
		this.extraBotMetadata = { ...this.extraBotMetadata, ...metadata }
		return this
	}

	contextInfo(info: Partial<proto.IContextInfo>): this {
		this.extraContextInfo = { ...this.extraContextInfo, ...info }
		return this
	}

	/** Adds an inline interactive HTML/CSS/JS mini-app (`GenAIaeacdsnwHtmlPrimitive`). */
	html(html: string, options: RichHtmlSectionOptions = {}): this {
		this.hasHtmlOrArtifact = true
		this.sections.push(richHtmlSection(html, options))
		if (options.fallbackText) {
			this.submessages.push({
				messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_TEXT,
				messageText: options.fallbackText
			})
		}

		return this
	}

	/** Adds a Markdown text block (`GenAIMarkdownTextUXPrimitive`) + fallback `AI_RICH_RESPONSE_TEXT` submessage. */
	markdown(text: string): this {
		this.sections.push(richMarkdownSection(text))
		this.submessages.push({
			messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_TEXT,
			messageText: text
		})
		return this
	}

	/** Adds a syntax-highlighted code block (`GenAICodeUXPrimitive`) + fallback `AI_RICH_RESPONSE_CODE` submessage. */
	code(code: string, language = 'javascript'): this {
		const { section, submessage } = richCodeSection(code, language)
		this.sections.push(section)
		this.submessages.push(submessage)
		return this
	}

	/** Adds a structured table (`GenATableUXPrimitive`) + fallback `AI_RICH_RESPONSE_TABLE` submessage. */
	table(rows: string[][], title = ''): this {
		const { section, submessage } = richTableSection(rows, title)
		this.sections.push(section)
		this.submessages.push(submessage)
		return this
	}

	/** Adds a LaTeX math block (`GenAILatexUXPrimitive`) + fallback `AI_RICH_RESPONSE_LATEX` submessage. */
	latex(expression: string, options: RichLatexOptions = {}): this {
		this.sections.push(richLatexSection(expression, options))
		this.submessages.push({
			messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_LATEX,
			latexMetadata: {
				text: expression,
				expressions: [
					{
						latexExpression: expression,
						...(options.imageUrl ? { url: options.imageUrl } : {}),
						...(options.width !== undefined ? { width: options.width } : {}),
						...(options.height !== undefined ? { height: options.height } : {}),
						...(options.fontHeight !== undefined ? { fontHeight: options.fontHeight } : {}),
						...(options.padding !== undefined ? { padding: options.padding } : {})
					}
				]
			}
		})
		return this
	}

	/** Adds an interactive places map (`GenAIMapPrimitive`) + fallback `AI_RICH_RESPONSE_MAP` submessage. */
	map(places: RichMapPlace[], options: RichMapOptions = {}): this {
		const { section, submessage } = richMapSection(places, options)
		this.sections.push(section)
		this.submessages.push(submessage)
		return this
	}

	image(url: string, options: RichImageOptions = {}): this {
		this.sections.push(richImageSection(url, options))
		return this
	}

	divider(dividerType = 'HORIZONTAL_LINE'): this {
		this.sections.push(richDividerSection(dividerType))
		return this
	}

	spacer(spacing = 1): this {
		this.sections.push(richSpacerSection(spacing))
		return this
	}

	thinking(title: string, options: RichStatusOptions = {}): this {
		this.sections.push(richThinkingSection(title, options))
		return this
	}

	progress(title: string, options: RichStatusOptions = {}): this {
		this.sections.push(richProgressSection(title, options))
		return this
	}

	/** Attaches an encrypted HTML/file artifact created via `prepareRichFileArtifact()`. */
	fileArtifact(artifact: PreparedRichFileArtifact, fallbackText?: string): this {
		this.hasHtmlOrArtifact = true
		this.sections.push(artifact.section)
		this.mediaDetailsList.push(artifact.mediaDetails)
		if (fallbackText) {
			this.submessages.push({
				messageType: proto.AIRichResponseSubMessageType.AI_RICH_RESPONSE_TEXT,
				messageText: fallbackText
			})
		}

		return this
	}

	footerSection(section: RichUnifiedSection): this {
		this.footerSections.push(section.__typename ? section : { __typename: RICH_SECTION_TYPENAME, ...section })
		return this
	}

	/** Escape hatch for attaching any custom `GenAIUnifiedResponseSection` and optional fallback submessage. */
	section(section: RichUnifiedSection, submessage?: proto.IAIRichResponseSubMessage): this {
		this.sections.push(section.__typename ? section : { __typename: RICH_SECTION_TYPENAME, ...section })
		if (submessage) {
			this.submessages.push(submessage)
		}

		return this
	}

	/** Compiles the builder into a wire-ready `WAMessage` containing `botForwardedMessage` -> `richResponseMessage`. */
	build(jid: string, options: RichBuildOptions = {}): WAMessage {
		const {
			forwardWrapper = true,
			forwarded = true,
			botJid = RICH_DEFAULT_BOT_JID,
			forwardingScore = 1,
			botEntryPointOrigin = RICH_BOT_ENTRY_POINT_META_AI_FORWARD,
			messageSharing = true,
			includesUnifiedResponse = true,
			includesSubmessages = true,
			notification = false,
			disclaimerText = '',
			messageId,
			userJid = '',
			...generationOpts
		} = options

		const allSections = this.footerText
			? [...this.sections, richFooterTextSection(this.footerText)]
			: [...this.sections]

		const responseId = this.customResponseId ?? randomUUID()
		const botResponseId = this.customBotResponseId ?? randomUUID()

		const unifiedPayloadObj: Record<string, unknown> = {
			response_id: responseId,
			sections: allSections,
			...(this.footerSections.length > 0 ? { footer_sections: this.footerSections } : {})
		}

		const unifiedData = includesUnifiedResponse
			? Buffer.from(stringifyEscapedJson(unifiedPayloadObj), 'utf8')
			: Buffer.alloc(0)

		const mergedMediaList = [
			...(this.extraBotMetadata.unifiedResponseMutation?.mediaDetailsMetadataList ?? []),
			...this.mediaDetailsList
		]

		const botMetadata: proto.IBotMetadata = {
			...(this.disclaimerTitle ? { messageDisclaimerText: this.disclaimerTitle } : {}),
			...(notification
				? {
						sessionTransparencyMetadata: {
							...(disclaimerText ? { disclaimerText } : {}),
							hcaId: `hca_${Date.now()}`,
							sessionTransparencyType: 1
						}
					}
				: {}),
			botResponseId,
			...this.extraBotMetadata,
			...(mergedMediaList.length > 0
				? {
						unifiedResponseMutation: {
							...(this.extraBotMetadata.unifiedResponseMutation ?? {}),
							mediaDetailsMetadataList: mergedMediaList
						}
					}
				: {})
		}

		const forwardContext: Partial<proto.IContextInfo> = forwarded
			? {
					forwardingScore,
					isForwarded: true,
					forwardedAiBotMessageInfo: { botJid },
					forwardOrigin: RICH_FORWARD_ORIGIN_META_AI,
					...(messageSharing
						? {
								botMessageSharingInfo: {
									botEntryPointOrigin,
									forwardScore: forwardingScore
								}
							}
						: {})
				}
			: {}

		const richResponseMessage: proto.IAIRichResponseMessage = {
			messageType: proto.AIRichResponseMessageType.AI_RICH_RESPONSE_TYPE_STANDARD,
			submessages: includesSubmessages ? [...this.submessages] : [],
			unifiedResponse: {
				data: unifiedData
			},
			contextInfo: {
				...forwardContext,
				...this.extraContextInfo
			}
		}

		const rawContent: WAMessageContent = {
			messageContextInfo: {
				deviceListMetadata: {},
				deviceListMetadataVersion: 2,
				botMetadata
			},
			...(forwardWrapper ? { botForwardedMessage: { message: { richResponseMessage } } } : { richResponseMessage })
		}

		return generateWAMessageFromContent(jid, rawContent, {
			userJid,
			messageId: messageId || generateMessageIDV2(),
			...generationOpts
		})
	}

	/** Builds a `MESSAGE_EDIT` protocol message updating an existing Rich Response bubble in place. */
	buildEdit(
		jid: string,
		targetMessageId: string,
		options: RichEditOptions & { editedMessage?: proto.IMessage } = {}
	): WAMessage {
		const { forwardWrapper = true, messageId, userJid = '', editedMessage, ...rest } = options
		const nextMessage = editedMessage ?? this.build(jid, { forwardWrapper, userJid, ...rest }).message
		if (!nextMessage) {
			throw new Boom('Cannot build Rich Response edit without an inner message', { statusCode: 400 })
		}

		const protocolMessage: proto.Message.IProtocolMessage = {
			key: {
				remoteJid: jid,
				fromMe: true,
				id: targetMessageId
			},
			type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
			editedMessage: nextMessage,
			timestampMs: Date.now()
		}

		const wrapped: WAMessageContent = forwardWrapper
			? { botForwardedMessage: { message: { protocolMessage } } }
			: { protocolMessage }

		return generateWAMessageFromContent(jid, wrapped, {
			userJid,
			messageId: messageId || generateMessageIDV2()
		})
	}

	/** Relays the built Rich Response to `jid`, optionally issuing a follow-up `bypassDownload` edit relay. */
	async send(host: RichRelayHost, jid: string, options: RichSendOptions = {}): Promise<WAMessage> {
		const { bypassDownload, additionalNodes, additionalAttributes, participant, useUserDevicesCache, ...buildOpts } =
			options

		const built = this.build(jid, buildOpts)
		const targetJid = built.key.remoteJid ?? jid
		const msgId = built.key.id ?? generateMessageIDV2()
		await host.relayMessage(targetJid, built.message!, {
			messageId: msgId,
			...(additionalNodes ? { additionalNodes } : {}),
			...(additionalAttributes ? { additionalAttributes } : {}),
			...(participant ? { participant } : {}),
			...(useUserDevicesCache !== undefined ? { useUserDevicesCache } : {})
		})

		const shouldBypass = (buildOpts.includesUnifiedResponse ?? true) && (bypassDownload ?? !this.hasHtmlOrArtifact)
		if (shouldBypass) {
			await this.sendEdit(host, targetJid, msgId, {
				forwardWrapper: buildOpts.forwardWrapper,
				editedMessage: built.message ?? undefined,
				additionalNodes,
				additionalAttributes,
				participant,
				useUserDevicesCache
			})
		}

		return built
	}

	/** Relays a live in-place update (`MESSAGE_EDIT`) for a previously sent Rich Response message. */
	async sendEdit(
		host: RichRelayHost,
		jid: string,
		targetMessageId: string,
		options: RichEditOptions & { editedMessage?: proto.IMessage } = {}
	): Promise<WAMessage> {
		const { additionalNodes, additionalAttributes, participant, useUserDevicesCache, ...editOpts } = options
		const builtEdit = this.buildEdit(jid, targetMessageId, editOpts)
		await host.relayMessage(jid, builtEdit.message!, {
			messageId: builtEdit.key.id ?? generateMessageIDV2(),
			...(additionalNodes ? { additionalNodes } : {}),
			...(additionalAttributes ? { additionalAttributes } : {}),
			...(participant ? { participant } : {}),
			...(useUserDevicesCache !== undefined ? { useUserDevicesCache } : {})
		})
		return builtEdit
	}
}

/**
 * Creates a fluent `RichResponseBuilder` for WhatsApp Rich Interactive HTML, Markdown, Code, Table, LaTeX & Map cards.
 */
export const createRichResponse = (): RichResponseBuilder => new RichResponseBuilder()

const resolveBuilder = (
	builderOrFn: RichResponseBuilder | ((builder: RichResponseBuilder) => unknown)
): RichResponseBuilder => {
	if (builderOrFn instanceof RichResponseBuilder) {
		return builderOrFn
	}

	const builder = new RichResponseBuilder()
	builderOrFn(builder)
	return builder
}

/**
 * Sends a Rich Response built via `RichResponseBuilder` or a callback `(rich) => rich.markdown(...).html(...)`.
 */
export const sendRichResponse = async (
	host: RichRelayHost,
	jid: string,
	builderOrFn: RichResponseBuilder | ((builder: RichResponseBuilder) => unknown),
	options?: RichSendOptions
): Promise<WAMessage> => resolveBuilder(builderOrFn).send(host, jid, options)

/**
 * Edits a previously sent Rich Response bubble in place (`MESSAGE_EDIT`).
 */
export const editRichResponse = async (
	host: RichRelayHost,
	jid: string,
	targetMessageId: string,
	builderOrFn: RichResponseBuilder | ((builder: RichResponseBuilder) => unknown),
	options?: RichEditOptions
): Promise<WAMessage> => resolveBuilder(builderOrFn).sendEdit(host, jid, targetMessageId, options)

/**
 * One-liner helper to send an interactive HTML5/CSS/JS mini-app or game directly inside a WhatsApp chat bubble
 * (`botForwardedMessage` -> `richResponseMessage` -> `GenAIaeacdsnwHtmlPrimitive`).
 */
export const sendRichHtml = async (
	host: RichRelayHost,
	jid: string,
	html: string,
	options: RichHtmlSendOptions = {}
): Promise<WAMessage> => {
	const { title, footer, height, scrollControls, trustedSources, fallbackText, typename, ...sendOpts } = options
	const rich = new RichResponseBuilder()
	if (title) {
		rich.title(title)
	}

	rich.html(html, { height, scrollControls, trustedSources, fallbackText, typename })
	if (footer) {
		rich.footer(footer)
	}

	return rich.send(host, jid, { bypassDownload: false, ...sendOpts })
}

/**
 * Encrypts and uploads an HTML document to WhatsApp CDN, then relays a Rich Response `GenAIFilePrimitive` artifact
 * referencing its `BotUnifiedResponseMutation.mediaDetailsMetadataList` entry.
 */
export const sendRichHtmlArtifact = async (
	host: RichUploadHost,
	jid: string,
	html: string,
	options: RichHtmlArtifactSendOptions = {}
): Promise<{ message: WAMessage; mediaId: string; artifact: PreparedRichFileArtifact }> => {
	const { mimetype, fileName, title, id, fallbackText, footer, ...sendOpts } = options
	const artifact = await prepareRichFileArtifact(host, html, {
		mimetype: mimetype ?? RICH_HTML_MIME_TYPE,
		fileName: fileName ?? 'app.html',
		title,
		id
	})

	const rich = new RichResponseBuilder()
	if (title) {
		rich.title(title)
	}

	rich.fileArtifact(artifact, fallbackText)
	if (footer) {
		rich.footer(footer)
	}

	const message = await rich.send(host, jid, { bypassDownload: false, ...sendOpts })
	return { message, mediaId: artifact.mediaId, artifact }
}

const decodeUnifiedJson = (
	unified: proto.IAIRichResponseUnifiedResponse | null | undefined
): Record<string, unknown> | undefined => {
	if (!unified) {
		return undefined
	}

	let rawBuf: Buffer | undefined
	if (unified.gzipData && unified.gzipData.length > 0) {
		try {
			rawBuf = gunzipSync(Buffer.from(unified.gzipData))
		} catch {
			return undefined
		}
	} else if (unified.data && unified.data.length > 0) {
		rawBuf = Buffer.from(unified.data)
	}

	if (!rawBuf || rawBuf.length === 0) {
		return undefined
	}

	try {
		const parsed = JSON.parse(rawBuf.toString('utf8'))
		return isRecord(parsed) ? parsed : undefined
	} catch {
		return undefined
	}
}

/**
 * Extracts and decodes a WhatsApp `richResponseMessage` (whether bare or wrapped in `botForwardedMessage`),
 * including its decoded `unifiedResponse` JSON sections, inline HTML payloads, and fallback text.
 */
export const extractRichResponse = (
	messageOrContent: WAMessage | proto.IMessage | null | undefined
): ParsedRichResponse | undefined => {
	if (!messageOrContent) {
		return undefined
	}

	const root: proto.IMessage | undefined =
		'message' in messageOrContent && isRecord(messageOrContent.message)
			? messageOrContent.message
			: (messageOrContent as proto.IMessage)

	if (!root) {
		return undefined
	}

	const fromBotForwarded = root.botForwardedMessage?.message?.richResponseMessage
	const rich = fromBotForwarded ?? root.richResponseMessage
	if (!rich) {
		return undefined
	}

	const unifiedResponse = decodeUnifiedJson(rich.unifiedResponse)
	const sections: RichUnifiedSection[] = Array.isArray(unifiedResponse?.sections)
		? unifiedResponse.sections.filter((s): s is RichUnifiedSection => isRecord(s) && isRecord(s.view_model))
		: []

	const htmlPayloads: string[] = []
	for (const sec of sections) {
		const primitive = sec.view_model?.primitive
		if (
			isRecord(primitive) &&
			typeof primitive.payload === 'string' &&
			(primitive.__typename === RICH_HTML_PRIMITIVE || String(primitive.__typename ?? '').includes('Html'))
		) {
			htmlPayloads.push(primitive.payload)
		}
	}

	const submessages = Array.isArray(rich.submessages) ? rich.submessages : []
	const fallbackParts: string[] = []
	for (const sub of submessages) {
		if (sub.messageText) {
			fallbackParts.push(sub.messageText)
		} else if (sub.latexMetadata?.text) {
			fallbackParts.push(sub.latexMetadata.text)
		}
	}

	return {
		isBotForwarded: Boolean(fromBotForwarded),
		messageType: rich.messageType,
		submessages,
		unifiedResponse,
		sections,
		htmlPayloads,
		fallbackText: fallbackParts.join('\n'),
		botMetadata: root.messageContextInfo?.botMetadata ?? undefined,
		raw: rich
	}
}
