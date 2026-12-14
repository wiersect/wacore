import { toContactMessagePayload, type VCardBuilder, type VCardInput } from '../Contacts'
import { CarouselBuilder, InteractiveBuilder } from '../Interactive/fluent'
import type { AlbumItemInput, SendAlbumOptions, StatusMentionOptions, StickerConversionOptions } from '../Media'
import { buildOtpMessage, buildOtpStatusMessage, type OtpTemplateOptions, type OtpTerminalStatus } from '../Otp'
import {
	editRichResponse,
	type RichEditOptions,
	type RichHtmlArtifactSendOptions,
	type RichHtmlSendOptions,
	type RichResponseBuilder,
	type RichSendOptions,
	sendRichHtml,
	sendRichHtmlArtifact,
	sendRichResponse
} from '../Rich'
import type { BroadcastOptions, BroadcastResult } from '../Scheduler'
import type { makeCommunitiesSocket } from '../Socket/communities'
import type {
	AnyMessageContent,
	MiscMessageGenerationOptions,
	PollMessageOptions,
	WAMessage,
	WAMessageKey
} from '../Types'
import { STORIES_JID } from '../WABinary'

const MAX_PRESENCE_SIMULATION_MS = 60_000

const sleepUnrefBounded = (durationMs: number): Promise<void> => {
	if (!Number.isFinite(durationMs) || durationMs <= 0) {
		return Promise.resolve()
	}

	const clamped = Math.min(MAX_PRESENCE_SIMULATION_MS, Math.floor(durationMs))
	return new Promise<void>(resolve => {
		const timer = setTimeout(resolve, clamped)
		timer.unref?.()
	})
}

export type RawCommunitiesSocket = ReturnType<typeof makeCommunitiesSocket>

export type CoordinatorHost = RawCommunitiesSocket & {
	sendAlbum: (jid: string, items: AlbumItemInput[], options?: SendAlbumOptions) => Promise<unknown>
	sendSticker: (
		jid: string,
		input: Buffer | { url: string | URL },
		metadata?: StickerConversionOptions,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	sendStatusMention: (
		targetJids: string[],
		content: AnyMessageContent,
		options?: StatusMentionOptions
	) => Promise<unknown>
	sendPoll: (
		jid: string,
		name: string,
		values: string[],
		opts?: Omit<PollMessageOptions, 'name' | 'values'> & MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	reply: (
		msg: WAMessage,
		content: string | AnyMessageContent,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	react: (msgOrKey: WAMessage | WAMessageKey, emoji: string) => Promise<WAMessage | undefined>
	editMessage: (
		msgOrKey: WAMessage | WAMessageKey,
		text: string,
		options?: MiscMessageGenerationOptions
	) => Promise<WAMessage | undefined>
	deleteMessage: (msgOrKey: WAMessage | WAMessageKey) => Promise<WAMessage | undefined>
	pinMessage: (msgOrKey: WAMessage | WAMessageKey, time?: 86400 | 604800 | 2592000) => Promise<WAMessage | undefined>
	unpinMessage: (msgOrKey: WAMessage | WAMessageKey) => Promise<WAMessage | undefined>
	broadcast: (jids: string[], content: AnyMessageContent, options?: BroadcastOptions) => Promise<BroadcastResult>
}

/**
 * Builds domain-separated coordinators (`messages`, `groups`, `newsletters`,
 * `communities`, `profile`, `privacy`, `presence`, `status`, `business`) backed by a `WiersectClient`.
 */
export const createWiersectCoordinators = (host: CoordinatorHost) => {
	const messages = {
		send: (jid: string, content: AnyMessageContent, options?: MiscMessageGenerationOptions) =>
			host.sendMessage(jid, content, options),
		sendText: (jid: string, text: string, options?: MiscMessageGenerationOptions) =>
			host.sendMessage(jid, { text }, options),
		sendInteractive: (
			jid: string,
			builderOrPayload: InteractiveBuilder | AnyMessageContent,
			options?: MiscMessageGenerationOptions
		) => {
			const payload = builderOrPayload instanceof InteractiveBuilder ? builderOrPayload.build() : builderOrPayload
			return host.sendMessage(jid, payload, options)
		},
		sendOtp: (
			jid: string,
			code: string,
			otpOptions?: OtpTemplateOptions & { buttonId?: string; expiresAt?: number },
			options?: MiscMessageGenerationOptions
		) => host.sendMessage(jid, buildOtpMessage(code, otpOptions), options),
		sendOtpStatus: (
			jid: string,
			codeOrMasked: string,
			status: OtpTerminalStatus,
			otpOptions?: OtpTemplateOptions,
			options?: MiscMessageGenerationOptions
		) => host.sendMessage(jid, buildOtpStatusMessage(codeOrMasked, status, otpOptions), options),
		sendRichResponse: (
			jid: string,
			builderOrFn: RichResponseBuilder | ((builder: RichResponseBuilder) => unknown),
			options?: RichSendOptions
		) => sendRichResponse(host, jid, builderOrFn, options),
		sendRichHtml: (jid: string, html: string, options?: RichHtmlSendOptions) => sendRichHtml(host, jid, html, options),
		sendRichHtmlArtifact: (jid: string, html: string, options?: RichHtmlArtifactSendOptions) =>
			sendRichHtmlArtifact(host, jid, html, options),
		editRichResponse: (
			jid: string,
			targetMessageId: string,
			builderOrFn: RichResponseBuilder | ((builder: RichResponseBuilder) => unknown),
			options?: RichEditOptions
		) => editRichResponse(host, jid, targetMessageId, builderOrFn, options),
		sendCarousel: (
			jid: string,
			builderOrPayload: CarouselBuilder | AnyMessageContent,
			options?: MiscMessageGenerationOptions
		) => {
			const payload = builderOrPayload instanceof CarouselBuilder ? builderOrPayload.build() : builderOrPayload
			return host.sendMessage(jid, payload, options)
		},
		sendAlbum: (jid: string, items: AlbumItemInput[], options?: SendAlbumOptions) =>
			host.sendAlbum(jid, items, options),
		sendSticker: (
			jid: string,
			input: Buffer | { url: string | URL },
			metadata?: StickerConversionOptions,
			options?: MiscMessageGenerationOptions
		) => host.sendSticker(jid, input, metadata, options),
		sendPoll: (
			jid: string,
			name: string,
			values: string[],
			opts?: Omit<PollMessageOptions, 'name' | 'values'> & MiscMessageGenerationOptions
		) => host.sendPoll(jid, name, values, opts),
		sendContact: (jid: string, contact: VCardInput | VCardBuilder, options?: MiscMessageGenerationOptions) =>
			host.sendMessage(jid, { contacts: toContactMessagePayload([contact]) }, options),
		sendContacts: (
			jid: string,
			contacts: (VCardInput | VCardBuilder)[],
			displayName?: string,
			options?: MiscMessageGenerationOptions
		) => host.sendMessage(jid, { contacts: toContactMessagePayload(contacts, displayName) }, options),
		reply: (msg: WAMessage, content: string | AnyMessageContent, options?: MiscMessageGenerationOptions) =>
			host.reply(msg, content, options),
		react: (msgOrKey: WAMessage | WAMessageKey, emoji: string) => host.react(msgOrKey, emoji),
		edit: (msgOrKey: WAMessage | WAMessageKey, text: string, options?: MiscMessageGenerationOptions) =>
			host.editMessage(msgOrKey, text, options),
		delete: (msgOrKey: WAMessage | WAMessageKey) => host.deleteMessage(msgOrKey),
		pin: (msgOrKey: WAMessage | WAMessageKey, time?: 86400 | 604800 | 2592000) => host.pinMessage(msgOrKey, time),
		unpin: (msgOrKey: WAMessage | WAMessageKey) => host.unpinMessage(msgOrKey),
		forward: (targetJid: string, message: WAMessage, force?: boolean, options?: MiscMessageGenerationOptions) =>
			host.sendMessage(targetJid, { forward: message, force }, options),
		markRead: (keys: WAMessageKey[]) => host.readMessages(keys),
		broadcast: (jids: string[], content: AnyMessageContent, options?: BroadcastOptions) =>
			host.broadcast(jids, content, options)
	}

	const groups = {
		metadata: (jid: string) => host.groupMetadata(jid),
		fetchAll: () => host.groupFetchAllParticipating(),
		create: (subject: string, participants: string[]) => host.groupCreate(subject, participants),
		leave: (jid: string) => host.groupLeave(jid),
		updateSubject: (jid: string, subject: string) => host.groupUpdateSubject(jid, subject),
		updateDescription: (jid: string, description?: string) => host.groupUpdateDescription(jid, description),
		add: (jid: string, participants: string[]) => host.groupParticipantsUpdate(jid, participants, 'add'),
		remove: (jid: string, participants: string[]) => host.groupParticipantsUpdate(jid, participants, 'remove'),
		promote: (jid: string, participants: string[]) => host.groupParticipantsUpdate(jid, participants, 'promote'),
		demote: (jid: string, participants: string[]) => host.groupParticipantsUpdate(jid, participants, 'demote'),
		inviteCode: (jid: string) => host.groupInviteCode(jid),
		revokeInvite: (jid: string) => host.groupRevokeInvite(jid),
		acceptInvite: (code: string) => host.groupAcceptInvite(code),
		inviteInfo: (code: string) => host.groupGetInviteInfo(code),
		toggleEphemeral: (jid: string, expirationSeconds: number) => host.groupToggleEphemeral(jid, expirationSeconds),
		settingUpdate: (...args: Parameters<RawCommunitiesSocket['groupSettingUpdate']>) =>
			host.groupSettingUpdate(...args),
		memberAddMode: (...args: Parameters<RawCommunitiesSocket['groupMemberAddMode']>) =>
			host.groupMemberAddMode(...args),
		joinApprovalMode: (...args: Parameters<RawCommunitiesSocket['groupJoinApprovalMode']>) =>
			host.groupJoinApprovalMode(...args),
		pendingRequests: (jid: string) => host.groupRequestParticipantsList(jid),
		handleRequests: (...args: Parameters<RawCommunitiesSocket['groupRequestParticipantsUpdate']>) =>
			host.groupRequestParticipantsUpdate(...args)
	}

	const newsletters = {
		metadata: (...args: Parameters<RawCommunitiesSocket['newsletterMetadata']>) => host.newsletterMetadata(...args),
		create: (...args: Parameters<RawCommunitiesSocket['newsletterCreate']>) => host.newsletterCreate(...args),
		delete: (jid: string) => host.newsletterDelete(jid),
		follow: (jid: string) => host.newsletterFollow(jid),
		unfollow: (jid: string) => host.newsletterUnfollow(jid),
		mute: (jid: string) => host.newsletterMute(jid),
		unmute: (jid: string) => host.newsletterUnmute(jid),
		updateName: (jid: string, name: string) => host.newsletterUpdateName(jid, name),
		updateDescription: (jid: string, description: string) => host.newsletterUpdateDescription(jid, description),
		updatePicture: (...args: Parameters<RawCommunitiesSocket['newsletterUpdatePicture']>) =>
			host.newsletterUpdatePicture(...args),
		removePicture: (jid: string) => host.newsletterRemovePicture(jid),
		react: (...args: Parameters<RawCommunitiesSocket['newsletterReactMessage']>) =>
			host.newsletterReactMessage(...args),
		fetchMessages: (...args: Parameters<RawCommunitiesSocket['newsletterFetchMessages']>) =>
			host.newsletterFetchMessages(...args),
		subscribeUpdates: (jid: string) => host.subscribeNewsletterUpdates(jid),
		subscribers: (jid: string) => host.newsletterSubscribers(jid),
		adminCount: (jid: string) => host.newsletterAdminCount(jid),
		changeOwner: (jid: string, newOwnerJid: string) => host.newsletterChangeOwner(jid, newOwnerJid),
		demote: (jid: string, userJid: string) => host.newsletterDemote(jid, userJid)
	}

	const communities = {
		create: (...args: Parameters<RawCommunitiesSocket['communityCreate']>) => host.communityCreate(...args),
		createGroup: (...args: Parameters<RawCommunitiesSocket['communityCreateGroup']>) =>
			host.communityCreateGroup(...args),
		leave: (jid: string) => host.communityLeave(jid),
		updateSubject: (jid: string, subject: string) => host.communityUpdateSubject(jid, subject),
		updateDescription: (jid: string, description?: string) => host.communityUpdateDescription(jid, description),
		linkGroup: (groupJid: string, parentCommunityJid: string) => host.communityLinkGroup(groupJid, parentCommunityJid),
		unlinkGroup: (groupJid: string, parentCommunityJid: string) =>
			host.communityUnlinkGroup(groupJid, parentCommunityJid),
		fetchLinkedGroups: (jid: string) => host.communityFetchLinkedGroups(jid)
	}

	const profile = {
		updateName: (name: string) => host.updateProfileName(name),
		updateStatus: (statusText: string) => host.updateProfileStatus(statusText),
		fetchStatus: (...jids: string[]) => host.fetchStatus(...jids),
		pictureUrl: (...args: Parameters<RawCommunitiesSocket['profilePictureUrl']>) => host.profilePictureUrl(...args),
		updatePicture: (...args: Parameters<RawCommunitiesSocket['updateProfilePicture']>) =>
			host.updateProfilePicture(...args),
		removePicture: (jid: string) => host.removeProfilePicture(jid),
		businessProfile: (jid: string) => host.getBusinessProfile(jid)
	}

	const privacy = {
		fetchSettings: (force?: boolean) => host.fetchPrivacySettings(force),
		fetchBlocklist: () => host.fetchBlocklist(),
		block: (jid: string) => host.updateBlockStatus(jid, 'block'),
		unblock: (jid: string) => host.updateBlockStatus(jid, 'unblock'),
		lastSeen: (...args: Parameters<RawCommunitiesSocket['updateLastSeenPrivacy']>) =>
			host.updateLastSeenPrivacy(...args),
		online: (...args: Parameters<RawCommunitiesSocket['updateOnlinePrivacy']>) => host.updateOnlinePrivacy(...args),
		profilePicture: (...args: Parameters<RawCommunitiesSocket['updateProfilePicturePrivacy']>) =>
			host.updateProfilePicturePrivacy(...args),
		status: (...args: Parameters<RawCommunitiesSocket['updateStatusPrivacy']>) => host.updateStatusPrivacy(...args),
		readReceipts: (...args: Parameters<RawCommunitiesSocket['updateReadReceiptsPrivacy']>) =>
			host.updateReadReceiptsPrivacy(...args),
		groupsAdd: (...args: Parameters<RawCommunitiesSocket['updateGroupsAddPrivacy']>) =>
			host.updateGroupsAddPrivacy(...args),
		defaultDisappearing: (seconds: number) => host.updateDefaultDisappearingMode(seconds),
		call: (...args: Parameters<RawCommunitiesSocket['updateCallPrivacy']>) => host.updateCallPrivacy(...args),
		messages: (...args: Parameters<RawCommunitiesSocket['updateMessagesPrivacy']>) =>
			host.updateMessagesPrivacy(...args)
	}

	const presence = {
		subscribe: (jid: string) => host.presenceSubscribe(jid),
		available: (jid?: string) => host.sendPresenceUpdate('available', jid),
		unavailable: (jid?: string) => host.sendPresenceUpdate('unavailable', jid),
		composing: (jid: string) => host.sendPresenceUpdate('composing', jid),
		recording: (jid: string) => host.sendPresenceUpdate('recording', jid),
		paused: (jid: string) => host.sendPresenceUpdate('paused', jid),
		simulateTyping: async (jid: string, durationMs = 1_200) => {
			await host.sendPresenceUpdate('composing', jid)
			try {
				await sleepUnrefBounded(durationMs)
			} finally {
				await host.sendPresenceUpdate('paused', jid)
			}
		},
		simulateRecording: async (jid: string, durationMs = 1_500) => {
			await host.sendPresenceUpdate('recording', jid)
			try {
				await sleepUnrefBounded(durationMs)
			} finally {
				await host.sendPresenceUpdate('paused', jid)
			}
		}
	}

	const status = {
		sendText: (text: string, options?: MiscMessageGenerationOptions) =>
			host.sendMessage(STORIES_JID, { text }, { ...options, broadcast: true }),
		sendMedia: (content: AnyMessageContent, options?: MiscMessageGenerationOptions) =>
			host.sendMessage(STORIES_JID, content, { ...options, broadcast: true }),
		sendMention: (targetJids: string[], content: AnyMessageContent, options?: StatusMentionOptions) =>
			host.sendStatusMention(targetJids, content, options)
	}

	const business = {
		getCatalog: (...args: Parameters<RawCommunitiesSocket['getCatalog']>) => host.getCatalog(...args),
		getCollections: (...args: Parameters<RawCommunitiesSocket['getCollections']>) => host.getCollections(...args),
		getOrderDetails: (...args: Parameters<RawCommunitiesSocket['getOrderDetails']>) => host.getOrderDetails(...args),
		productCreate: (...args: Parameters<RawCommunitiesSocket['productCreate']>) => host.productCreate(...args),
		productUpdate: (...args: Parameters<RawCommunitiesSocket['productUpdate']>) => host.productUpdate(...args),
		productDelete: (...args: Parameters<RawCommunitiesSocket['productDelete']>) => host.productDelete(...args),
		updateProfile: (...args: Parameters<RawCommunitiesSocket['updateBussinesProfile']>) =>
			host.updateBussinesProfile(...args),
		updateCoverPhoto: (...args: Parameters<RawCommunitiesSocket['updateCoverPhoto']>) => host.updateCoverPhoto(...args),
		removeCoverPhoto: (...args: Parameters<RawCommunitiesSocket['removeCoverPhoto']>) => host.removeCoverPhoto(...args)
	}

	return {
		messages,
		groups,
		newsletters,
		communities,
		profile,
		privacy,
		presence,
		status,
		business
	}
}

export type WiersectCoordinators = ReturnType<typeof createWiersectCoordinators>
