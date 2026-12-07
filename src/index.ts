import createWiersectClient, {
	type ConnectedWiersectClient,
	connectWiersect,
	createWiersectSocket,
	type WiersectClient
} from './Client/index'
import makeWASocket from './Socket/index'

export { proto } from 'protococktail'

// @wiersect/wacore modular engines
export * from './Branding/index'
export * from './Interactive/index'
export * from './Media/index'
export * from './Pairing/index'
export * from './Queue/index'
export * from './Store/index'
export * from './Collector/index'
export * from './Lifecycle/index'
export * from './Serializer/index'
export * from './Router/index'
export * from './Session/index'
export * from './Client/index'

// Underlying protocol & utility exports
export * from './Utils/index'
export * from './Types/index'
export * from './Defaults/index'
export * from './WABinary/index'
export * from './WAM/index'
export * from './WAUSync/index'

export type WASocket = ReturnType<typeof makeWASocket>
export type { ConnectedWiersectClient, WiersectClient }
export { connectWiersect, createWiersectClient, createWiersectSocket, makeWASocket }
export default createWiersectClient
