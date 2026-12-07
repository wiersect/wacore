// The protobuf bindings live in the `protococktail` package.
// Keep the legacy `WAProto/index.js` import working.
import { proto } from 'protococktail'

export { proto, revision, waVersion } from 'protococktail'

declare const _default: {
	proto: typeof proto
}

export default _default
