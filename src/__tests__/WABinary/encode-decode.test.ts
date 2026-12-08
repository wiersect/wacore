import { describe, expect, it } from '@jest/globals'
import { deflateSync } from 'node:zlib'
import {
	areJidsSameUser,
	assertNodeErrorFree,
	binaryNodeToString,
	decodeBinaryNode,
	encodeBinaryNode,
	getBinaryNodeChildUInt,
	isJidGroup,
	isLidUser,
	isPnUser,
	jidDecode,
	jidEncode,
	jidNormalizedUser,
	S_WHATSAPP_NET,
	transferDevice
} from '../../WABinary'
import { TAGS, TOKEN_MAP } from '../../WABinary/constants'

describe('WABinary encode/decode & JID utilities', () => {
	it('round-trips nested binary nodes with attributes, text, and binary children', async () => {
		const original = {
			tag: 'iq',
			attrs: {
				id: 'req-1',
				type: 'set',
				to: 's.whatsapp.net',
				from: '628123456789:2@s.whatsapp.net'
			},
			content: [
				{
					tag: 'business_profile',
					attrs: { v: '116' },
					content: [
						{ tag: 'email', attrs: {}, content: 'hello_support@company.com' },
						{ tag: 'description', attrs: {}, content: 'Email: info@company.com' },
						{ tag: 'raw', attrs: {}, content: Buffer.from([0xde, 0xad, 0xbe, 0xef]) }
					]
				}
			]
		}

		const encoded = encodeBinaryNode(original)
		const decoded = await decodeBinaryNode(encoded)

		expect(decoded.tag).toBe('iq')
		expect(decoded.attrs.to).toBe('s.whatsapp.net')
		expect(decoded.attrs.from).toBe('628123456789:2@s.whatsapp.net')

		const children = (decoded.content as typeof original.content)[0]!.content as Array<{
			tag: string
			content: Buffer | string
		}>
		expect(Buffer.from(children[0]!.content).toString('utf8')).toBe('hello_support@company.com')
		expect(Buffer.from(children[1]!.content).toString('utf8')).toBe('Email: info@company.com')
		expect(Buffer.from(children[2]!.content)).toEqual(Buffer.from([0xde, 0xad, 0xbe, 0xef]))
	})

	it('decodes zlib-compressed binary nodes and rejects empty buffers', async () => {
		const raw = encodeBinaryNode({ tag: 'ping', attrs: { id: 'p1' } })
		const compressed = Buffer.concat([Buffer.from([2]), deflateSync(raw.subarray(1))])
		const decoded = await decodeBinaryNode(compressed)
		expect(decoded).toEqual({ tag: 'ping', attrs: { id: 'p1' }, content: undefined })

		await expect(decodeBinaryNode(Buffer.alloc(0))).rejects.toThrow(/Empty binary node buffer/)
	})

	it('rejects negative/high-bit BINARY_32 lengths without rewinding cursor or infinite recursion', async () => {
		// Uncompressed LIST_8(2) with tag token 5 and BINARY_32 length 0xfffffff5 (-11 if signed!)
		const crafted = Buffer.from([0x00, 0xf8, 0x02, 0x05, 0xfe, 0xff, 0xff, 0xff, 0xf5])
		await expect(decodeBinaryNode(crafted)).rejects.toThrow(/end of stream/)
	})

	it('coerces non-string attribute values safely without desyncing list length', async () => {
		const encoded = encodeBinaryNode({
			tag: 'meta',
			attrs: { count: 42 as unknown as string, active: true as unknown as string }
		})
		const decoded = await decodeBinaryNode(encoded)
		expect(decoded.attrs).toEqual({ count: '42', active: 'true' })
	})

	it('validates JID domains/devices strictly and prevents undefined === undefined in areJidsSameUser', () => {
		expect(jidDecode('hello_support@company.com')).toBeUndefined()
		expect(jidDecode('Email: info@company.com')).toBeUndefined()
		expect(jidDecode('62812345:abc@s.whatsapp.net')).toBeUndefined()
		expect(jidDecode('62812345_abc@s.whatsapp.net')).toBeUndefined()
		expect(jidDecode('62812345:7@lid')).toEqual({
			server: 'lid',
			user: '62812345',
			domainType: 1,
			device: 7
		})
		expect(jidEncode('62812345', 's.whatsapp.net', 3)).toBe('62812345:3@s.whatsapp.net')
		expect(jidNormalizedUser('62812345:3@c.us')).toBe('62812345@s.whatsapp.net')

		expect(areJidsSameUser(undefined, undefined)).toBe(false)
		expect(areJidsSameUser('', '')).toBe(false)
		expect(areJidsSameUser('invalid', 'also-invalid')).toBe(false)
		expect(areJidsSameUser('62812345:0@s.whatsapp.net', '62812345:4@s.whatsapp.net')).toBe(true)

		expect(transferDevice('62812345:9@s.whatsapp.net', 'not-a-jid')).toBe('not-a-jid')
		expect(transferDevice('62812345:9@s.whatsapp.net', '100001@lid')).toBe('100001:9@lid')
	})

	it('encodes domain-only JIDs (@s.whatsapp.net, @g.us, @call, @c.us) as JID_PAIR (0xFA) instead of raw BINARY_8', async () => {
		expect(jidDecode(S_WHATSAPP_NET)).toEqual({
			server: 's.whatsapp.net',
			user: '',
			domainType: 0,
			device: undefined
		})
		expect(jidDecode('@c.us')).toEqual({
			server: 'c.us',
			user: '',
			domainType: 0,
			device: undefined
		})
		expect(jidDecode('@g.us')).toEqual({
			server: 'g.us',
			user: '',
			domainType: 0,
			device: undefined
		})
		expect(jidDecode('@call')).toEqual({
			server: 'call',
			user: '',
			domainType: 0,
			device: undefined
		})

		// Wire-level byte assertion for pair-device ACK (`to: '@s.whatsapp.net'`)
		const pairAckEncoded = encodeBinaryNode({
			tag: 'iq',
			attrs: { to: S_WHATSAPP_NET, type: 'result', id: '3549100781' }
		})
		const waNetPairBytes = Buffer.from([TAGS.JID_PAIR, TAGS.LIST_EMPTY, TOKEN_MAP['s.whatsapp.net']!.index])
		expect(pairAckEncoded.includes(waNetPairBytes)).toBe(true)
		expect(pairAckEncoded.includes(Buffer.from(S_WHATSAPP_NET))).toBe(false)
		const pairAckDecoded = await decodeBinaryNode(pairAckEncoded)
		expect(pairAckDecoded.attrs.to).toBe(S_WHATSAPP_NET)

		// Wire-level byte assertion for global group queries (`to: '@g.us'`)
		const groupIqEncoded = encodeBinaryNode({
			tag: 'iq',
			attrs: { to: '@g.us', xmlns: 'w:g2', type: 'get', id: 'grp-1' }
		})
		const groupPairBytes = Buffer.from([TAGS.JID_PAIR, TAGS.LIST_EMPTY, TOKEN_MAP['g.us']!.index])
		expect(groupIqEncoded.includes(groupPairBytes)).toBe(true)
		expect(groupIqEncoded.includes(Buffer.from('@g.us'))).toBe(false)
		expect((await decodeBinaryNode(groupIqEncoded)).attrs.to).toBe('@g.us')

		// Wire-level byte assertion for call link queries (`to: '@call'`)
		const callIqEncoded = encodeBinaryNode({
			tag: 'iq',
			attrs: { to: '@call', xmlns: 'fb:thrift_iq', type: 'set', id: 'call-1' }
		})
		const callPairBytes = Buffer.from([TAGS.JID_PAIR, TAGS.LIST_EMPTY, TOKEN_MAP['call']!.index])
		expect(callIqEncoded.includes(callPairBytes)).toBe(true)
		expect((await decodeBinaryNode(callIqEncoded)).attrs.to).toBe('@call')

		// Hardening checks: malformed domain/user JIDs remain rejected and domain-only JIDs are never treated as user/group rooms
		expect(jidDecode('@company.com')).toBeUndefined()
		expect(jidDecode('@')).toBeUndefined()
		expect(jidDecode(':1@s.whatsapp.net')).toBeUndefined()
		expect(jidDecode('_1@s.whatsapp.net')).toBeUndefined()
		expect(isPnUser(S_WHATSAPP_NET)).toBe(false)
		expect(isJidGroup('@g.us')).toBe(false)
		expect(isLidUser('@lid')).toBe(false)
		expect(areJidsSameUser(S_WHATSAPP_NET, S_WHATSAPP_NET)).toBe(false)
	})

	it('handles generic-utils bounds and undefined nodes safely', () => {
		const node = { tag: 'root', attrs: {}, content: [{ tag: 'num', attrs: {}, content: Buffer.from([0x01]) }] }
		expect(getBinaryNodeChildUInt(node, 'num', 4)).toBeUndefined()
		expect(getBinaryNodeChildUInt(node, 'num', 1)).toBe(1)
		expect(binaryNodeToString(undefined)).toBe('')
		expect(() => assertNodeErrorFree({ tag: 'iq', attrs: {} })).not.toThrow()
		expect(() =>
			assertNodeErrorFree({
				tag: 'iq',
				attrs: {},
				content: [{ tag: 'error', attrs: { code: '404', text: 'missing' } }]
			})
		).toThrow(/missing/)
	})
})
