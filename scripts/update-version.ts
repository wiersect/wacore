#!/usr/bin/env node
/**
 * Script to update WhatsApp Web version across @wiersect/wacore.
 * Fetches the latest version from web.whatsapp.com and updates:
 * - src/Defaults/wiersect-version.json
 * - src/Defaults/baileys-version.json
 * - src/Defaults/index.ts
 * - src/Utils/generics.ts
 *
 * Usage: npm run update:version
 */

import { readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { requestWaWebVersion } from '../src/Utils/wa-web-version.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const ROOT_DIR = join(__dirname, '..')

function updateVersionJson(relativePath: string, version: [number, number, number]): boolean {
	const filePath = join(ROOT_DIR, relativePath)
	const content = {
		version
	}

	try {
		const currentContent = readFileSync(filePath, 'utf-8')
		const currentVersion = JSON.parse(currentContent).version as number[]

		if (currentVersion[0] === version[0] && currentVersion[1] === version[1] && currentVersion[2] === version[2]) {
			console.log(`✓ ${relativePath} already up to date`)
			return false
		}

		writeFileSync(filePath, JSON.stringify(content) + '\n')
		console.log(`✓ Updated ${relativePath}: [${currentVersion.join(', ')}] → [${version.join(', ')}]`)
		return true
	} catch (error) {
		console.error(`✗ Failed to update ${relativePath}:`, error)
		throw error
	}
}

function updateGenerics(version: [number, number, number]): boolean {
	const filePath = join(ROOT_DIR, 'src/Utils/generics.ts')

	try {
		const content = readFileSync(filePath, 'utf-8')
		const versionRegex = /const baileysVersion = \[(\d+),\s*(\d+),\s*(\d+)\]/
		const match = content.match(versionRegex)

		if (!match) {
			throw new Error('Could not find baileysVersion declaration in generics.ts')
		}

		const currentVersion = [+match[1]!, +match[2]!, +match[3]!]

		if (currentVersion[0] === version[0] && currentVersion[1] === version[1] && currentVersion[2] === version[2]) {
			console.log(`✓ src/Utils/generics.ts already up to date`)
			return false
		}

		const newContent = content.replace(
			versionRegex,
			`const baileysVersion = [${version[0]}, ${version[1]}, ${version[2]}]`
		)

		writeFileSync(filePath, newContent)
		console.log(`✓ Updated src/Utils/generics.ts: [${currentVersion.join(', ')}] → [${version.join(', ')}]`)
		return true
	} catch (error) {
		console.error(`✗ Failed to update src/Utils/generics.ts:`, error)
		throw error
	}
}

function updateIndex(version: [number, number, number]): boolean {
	const filePath = join(ROOT_DIR, 'src/Defaults/index.ts')

	try {
		const content = readFileSync(filePath, 'utf-8')
		const versionRegex = /const version = \[(\d+),\s*(\d+),\s*(\d+)\]/
		const match = content.match(versionRegex)

		if (!match) {
			throw new Error('Could not find version declaration in index.ts')
		}

		const currentVersion = [+match[1]!, +match[2]!, +match[3]!]

		if (currentVersion[0] === version[0] && currentVersion[1] === version[1] && currentVersion[2] === version[2]) {
			console.log(`✓ src/Defaults/index.ts already up to date`)
			return false
		}

		const newContent = content.replace(versionRegex, `const version = [${version[0]}, ${version[1]}, ${version[2]}]`)

		writeFileSync(filePath, newContent)
		console.log(`✓ Updated src/Defaults/index.ts: [${currentVersion.join(', ')}] → [${version.join(', ')}]`)
		return true
	} catch (error) {
		console.error(`✗ Failed to update src/Defaults/index.ts:`, error)
		throw error
	}
}

async function main(): Promise<void> {
	console.log('Fetching latest WhatsApp Web version...')
	const result = await requestWaWebVersion()

	if (!result.version) {
		throw new Error(
			`Failed to fetch latest WhatsApp Web version (HTTP ${result.response.status} ${result.response.statusText})`
		)
	}

	console.log(`Latest WhatsApp Web version: [${result.version.join(', ')}]\n`)

	const updates = [
		updateVersionJson('src/Defaults/wiersect-version.json', result.version),
		updateVersionJson('src/Defaults/baileys-version.json', result.version),
		updateGenerics(result.version),
		updateIndex(result.version)
	]

	const hasUpdates = updates.some(Boolean)

	console.log('')
	if (hasUpdates) {
		console.log('Version update complete!')
		// Set GitHub Actions output if running in CI
		if (process.env.GITHUB_OUTPUT) {
			const { appendFileSync } = await import('fs')
			appendFileSync(process.env.GITHUB_OUTPUT, `updated=true\n`)
			appendFileSync(process.env.GITHUB_OUTPUT, `version=${result.version.join('.')}\n`)
		}
	} else {
		console.log('All files are already up to date.')
		if (process.env.GITHUB_OUTPUT) {
			const { appendFileSync } = await import('fs')
			appendFileSync(process.env.GITHUB_OUTPUT, `updated=false\n`)
		}
	}
}

main().catch(error => {
	console.error('Fatal error:', error)
	process.exit(1)
})
