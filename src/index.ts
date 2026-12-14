import createWiersectClient, {
	type ConnectedWiersectClient,
	connectWiersect,
	createWiersectSocket,
	type WiersectClient
} from './Client/index'
import makeWASocket from './Socket/index'

export { proto } from 'protococktail'

// @wiersect/wacore v4.2 modular platform (47 ESM subpaths)
export * from './Adapters/index'
export * from './Ai/index'
export * from './Backup/index'
export * from './Branding/index'
export * from './Bridge/index'
export * from './Campaigns/index'
export * from './Cli/index'
export * from './Client/index'
export * from './Collector/index'
export * from './Commerce/index'
export * from './Contacts/index'
export * from './Coordinators/index'
export * from './Crm/index'
export * from './Dashboard/index'
export * from './Economy/index'
export * from './Fleet/index'
export * from './Guard/index'
export * from './I18n/index'
export * from './Inspector/index'
export * from './Interactive/index'
export * from './Lifecycle/index'
export * from './Loader/index'
export * from './Mcp/index'
export * from './Media/index'
export * from './Otp/index'
export * from './Outbox/index'
export * from './Pairing/index'
export * from './Persistence/index'
export * from './Plugins/index'
export * from './Qr/index'
export * from './Queue/index'
export * from './Rbac/index'
export * from './Redis/index'
export * from './Rich/index'
export * from './Router/index'
export * from './Scenes/index'
export * from './Scheduler/index'
export * from './SentinelX/index'
export * from './Serializer/index'
export * from './Session/index'
export * from './Store/index'
export * from './Telemetry/index'
export * from './Testing/index'
export * from './Transcode/index'
export * from './Vault/index'
export * from './Workflows/index'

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
