#!/usr/bin/env node
import { runWiersectCli } from '../lib/Cli/index.js'

const code = await runWiersectCli(process.argv.slice(2))
if (code !== 0) {
	process.exit(code)
}
