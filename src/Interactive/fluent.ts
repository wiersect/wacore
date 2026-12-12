import type { proto } from 'protococktail'
import type {
	AnyRegularMessageContent,
	CarouselCardInput,
	InteractiveBottomSheetOptions,
	InteractiveOfferOptions,
	NativeFlowButtonInput,
	WALocationMessage,
	WAMediaUpload
} from '../Types'

/**
 * Declarative factory for WhatsApp Native Flow interactive buttons without manual `JSON.stringify`.
 */
export const Buttons = {
	quickReply: (text: string, id: string, icon?: string): NativeFlowButtonInput => ({
		text,
		id,
		...(icon ? { icon } : {})
	}),

	url: (
		text: string,
		url: string,
		opts?: { merchantUrl?: string; webviewInteraction?: boolean; icon?: string }
	): NativeFlowButtonInput => ({
		text,
		url,
		...(opts?.merchantUrl ? { merchantUrl: opts.merchantUrl } : {}),
		...(opts?.webviewInteraction !== undefined ? { webviewInteraction: opts.webviewInteraction } : {}),
		...(opts?.icon ? { icon: opts.icon } : {})
	}),

	webview: (
		text: string,
		url: string,
		opts?: { merchantUrl?: string; openMode?: 'full' | 'tall' | 'compact'; icon?: string }
	): NativeFlowButtonInput => ({
		name: 'open_webview',
		buttonParamsJson: JSON.stringify({
			title: text,
			link: {
				in_app_webview: true,
				url,
				...(opts?.merchantUrl ? { merchant_url: opts.merchantUrl } : {})
			},
			...(opts?.openMode ? { open_mode: opts.openMode } : {}),
			...(opts?.icon ? { icon: opts.icon.toUpperCase() } : {})
		})
	}),

	copy: (text: string, copyCode: string, icon?: string): NativeFlowButtonInput => ({
		text,
		copy: copyCode,
		...(icon ? { icon } : {})
	}),

	otpCopy: (copyCode: string, text = 'Salin kode', id?: string): NativeFlowButtonInput => ({
		name: 'cta_copy',
		buttonParamsJson: JSON.stringify({
			display_text: text,
			id: id ?? `otp_copy_${Date.now()}`,
			copy_code: copyCode
		})
	}),

	call: (text: string, phoneNumber: string, icon?: string): NativeFlowButtonInput => ({
		text,
		call: phoneNumber,
		...(icon ? { icon } : {})
	}),

	singleSelect: (
		text: string,
		sections: proto.Message.ListMessage.ISection[],
		icon?: string
	): NativeFlowButtonInput => ({
		text,
		sections,
		...(icon ? { icon } : {})
	}),

	sendLocation: (text = 'Send Location'): NativeFlowButtonInput => ({
		name: 'send_location',
		buttonParamsJson: JSON.stringify({ display_text: text })
	}),

	ctaCatalog: (text = 'View Catalog', catalogPhoneNumber?: string): NativeFlowButtonInput => ({
		name: 'cta_catalog',
		buttonParamsJson: JSON.stringify({
			display_text: text,
			...(catalogPhoneNumber ? { business_phone_number: catalogPhoneNumber } : {})
		})
	}),

	reminder: (text: string, reminderTitle: string, scheduledTimestampSec?: number): NativeFlowButtonInput => ({
		name: 'cta_reminder',
		buttonParamsJson: JSON.stringify({
			display_text: text,
			title: reminderTitle,
			...(scheduledTimestampSec !== undefined ? { scheduled_timestamp: scheduledTimestampSec } : {})
		})
	}),

	flow: (opts: {
		text: string
		flowId?: string
		flowName?: string
		flowCta?: string
		flowToken?: string
		screen?: string
		data?: Record<string, unknown>
		mode?: 'published' | 'draft'
		flowAction?: 'navigate' | 'data_exchange'
		flowMessageVersion?: string
	}): NativeFlowButtonInput => ({
		name: 'galaxy_message',
		buttonParamsJson: JSON.stringify({
			flow_message_version: opts.flowMessageVersion ?? '3',
			flow_token: opts.flowToken ?? `wacore_flow_${Date.now()}`,
			...(opts.flowId ? { flow_id: opts.flowId } : {}),
			...(opts.flowName ? { flow_name: opts.flowName } : {}),
			flow_cta: opts.flowCta ?? opts.text,
			flow_action: opts.flowAction ?? 'navigate',
			...(opts.mode ? { mode: opts.mode } : {}),
			...(opts.screen || opts.data
				? {
						flow_action_payload: {
							...(opts.screen ? { screen: opts.screen } : {}),
							...(opts.data ? { data: opts.data } : {})
						}
					}
				: {})
		})
	}),

	callPermission: (text = 'Allow Call'): NativeFlowButtonInput => ({
		name: 'call_permission_request',
		buttonParamsJson: JSON.stringify({ display_text: text })
	}),

	raw: (name: string, params: string | Record<string, unknown>): NativeFlowButtonInput => ({
		name,
		buttonParamsJson: typeof params === 'string' ? params : JSON.stringify(params)
	})
}

export class SectionRowBuilder {
	private readonly rows: (proto.Message.ListMessage.IRow & { id?: string; header?: string })[] = []

	row(title: string, id: string, description?: string, header?: string): this {
		this.rows.push({
			title,
			rowId: id,
			id,
			...(description ? { description } : {}),
			...(header ? { header } : {})
		})
		return this
	}

	build(): proto.Message.ListMessage.IRow[] {
		return [...this.rows]
	}
}

export class SectionsBuilder {
	private readonly sections: proto.Message.ListMessage.ISection[] = []

	section(title: string, buildRows: (rows: SectionRowBuilder) => unknown): this {
		const rowBuilder = new SectionRowBuilder()
		buildRows(rowBuilder)
		this.sections.push({
			title,
			rows: rowBuilder.build()
		})
		return this
	}

	build(): proto.Message.ListMessage.ISection[] {
		return [...this.sections]
	}
}

export const createSections = (): SectionsBuilder => new SectionsBuilder()

export class InteractiveBuilder {
	private payload: {
		title?: string
		subtitle?: string
		text?: string
		footer?: string
		image?: WAMediaUpload
		video?: WAMediaUpload
		gifPlayback?: boolean
		document?: WAMediaUpload
		mimetype?: string
		fileName?: string
		location?: WALocationMessage
		offer?: InteractiveOfferOptions
		bottomSheet?: InteractiveBottomSheetOptions
		mentions?: string[]
		ai?: boolean
	} = {}

	private readonly buttons: NativeFlowButtonInput[] = []

	title(value: string): this {
		this.payload.title = value
		return this
	}

	subtitle(value: string): this {
		this.payload.subtitle = value
		return this
	}

	body(value: string): this {
		this.payload.text = value
		return this
	}

	footer(value: string): this {
		this.payload.footer = value
		return this
	}

	image(media: WAMediaUpload): this {
		this.payload.image = media
		return this
	}

	video(media: WAMediaUpload, gifPlayback?: boolean): this {
		this.payload.video = media
		if (gifPlayback !== undefined) {
			this.payload.gifPlayback = gifPlayback
		}

		return this
	}

	document(media: WAMediaUpload, mimetype = 'application/pdf', fileName?: string): this {
		this.payload.document = media
		this.payload.mimetype = mimetype
		if (fileName) {
			this.payload.fileName = fileName
		}

		return this
	}

	location(loc: WALocationMessage): this {
		this.payload.location = loc
		return this
	}

	mentions(jids: string[]): this {
		this.payload.mentions = jids
		return this
	}

	offer(options: InteractiveOfferOptions): this {
		this.payload.offer = options
		return this
	}

	bottomSheet(options: InteractiveBottomSheetOptions): this {
		this.payload.bottomSheet = options
		return this
	}

	ai(enabled = true): this {
		this.payload.ai = enabled
		return this
	}

	button(button: NativeFlowButtonInput): this {
		this.buttons.push(button)
		return this
	}

	quickReply(text: string, id: string, icon?: string): this {
		return this.button(Buttons.quickReply(text, id, icon))
	}

	url(text: string, url: string, opts?: { merchantUrl?: string; webviewInteraction?: boolean; icon?: string }): this {
		return this.button(Buttons.url(text, url, opts))
	}

	webview(
		text: string,
		url: string,
		opts?: { merchantUrl?: string; openMode?: 'full' | 'tall' | 'compact'; icon?: string }
	): this {
		return this.button(Buttons.webview(text, url, opts))
	}

	copy(text: string, copyCode: string, icon?: string): this {
		return this.button(Buttons.copy(text, copyCode, icon))
	}

	otpCopy(copyCode: string, text = 'Salin kode', id?: string): this {
		return this.button(Buttons.otpCopy(copyCode, text, id))
	}

	call(text: string, phoneNumber: string, icon?: string): this {
		return this.button(Buttons.call(text, phoneNumber, icon))
	}

	singleSelect(text: string, sections: proto.Message.ListMessage.ISection[] | SectionsBuilder, icon?: string): this {
		const builtSections = sections instanceof SectionsBuilder ? sections.build() : sections
		return this.button(Buttons.singleSelect(text, builtSections, icon))
	}

	flow(opts: Parameters<typeof Buttons.flow>[0]): this {
		return this.button(Buttons.flow(opts))
	}

	callPermission(text = 'Allow Call'): this {
		return this.button(Buttons.callPermission(text))
	}

	build(): AnyRegularMessageContent {
		return {
			...this.payload,
			interactiveButtons: [...this.buttons]
		}
	}
}

export const createInteractive = (): InteractiveBuilder => new InteractiveBuilder()

export class CarouselCardBuilder {
	private readonly cardData: CarouselCardInput = {}
	private readonly cardButtons: NativeFlowButtonInput[] = []

	title(value: string): this {
		this.cardData.title = value
		return this
	}

	subtitle(value: string): this {
		this.cardData.subtitle = value
		return this
	}

	body(value: string): this {
		this.cardData.body = value
		return this
	}

	footer(value: string): this {
		this.cardData.footer = value
		return this
	}

	image(media: WAMediaUpload): this {
		this.cardData.image = media
		return this
	}

	video(media: WAMediaUpload, gifPlayback?: boolean): this {
		this.cardData.video = media
		if (gifPlayback !== undefined) {
			this.cardData.gifPlayback = gifPlayback
		}

		return this
	}

	button(button: NativeFlowButtonInput): this {
		this.cardButtons.push(button)
		return this
	}

	quickReply(text: string, id: string, icon?: string): this {
		return this.button(Buttons.quickReply(text, id, icon))
	}

	url(text: string, url: string, opts?: { merchantUrl?: string; webviewInteraction?: boolean; icon?: string }): this {
		return this.button(Buttons.url(text, url, opts))
	}

	copy(text: string, copyCode: string, icon?: string): this {
		return this.button(Buttons.copy(text, copyCode, icon))
	}

	otpCopy(copyCode: string, text = 'Salin kode', id?: string): this {
		return this.button(Buttons.otpCopy(copyCode, text, id))
	}

	build(): CarouselCardInput {
		return {
			...this.cardData,
			buttons: [...this.cardButtons]
		}
	}
}

export class CarouselBuilder {
	private meta: {
		text?: string
		title?: string
		subtitle?: string
		footer?: string
		mentions?: string[]
		ai?: boolean
	} = {}

	private readonly cards: CarouselCardInput[] = []

	text(value: string): this {
		this.meta.text = value
		return this
	}

	title(value: string): this {
		this.meta.title = value
		return this
	}

	subtitle(value: string): this {
		this.meta.subtitle = value
		return this
	}

	footer(value: string): this {
		this.meta.footer = value
		return this
	}

	mentions(jids: string[]): this {
		this.meta.mentions = jids
		return this
	}

	ai(enabled = true): this {
		this.meta.ai = enabled
		return this
	}

	card(cardOrBuilder: CarouselCardInput | ((builder: CarouselCardBuilder) => unknown)): this {
		if (typeof cardOrBuilder === 'function') {
			const builder = new CarouselCardBuilder()
			cardOrBuilder(builder)
			this.cards.push(builder.build())
		} else {
			this.cards.push(cardOrBuilder)
		}

		return this
	}

	build(): AnyRegularMessageContent {
		return {
			...this.meta,
			cards: [...this.cards]
		}
	}
}

export const createCarousel = (): CarouselBuilder => new CarouselBuilder()
