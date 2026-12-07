import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const read = (path: string) => readFileSync(join(pkgRoot, path), 'utf8')
const current = JSON.parse(read('src/Defaults/wiersect-version.json')).version as number[]

describe('standalone @wiersect/wacore version files', () => {
	it('keeps baileys-version.json in sync with wiersect-version.json', () => {
		expect(JSON.parse(read('src/Defaults/baileys-version.json')).version).toEqual(current)
	})

	it('keeps src/Defaults/index.ts version constant in sync', () => {
		const match = read('src/Defaults/index.ts').match(/const version = \[(\d+),\s*(\d+),\s*(\d+)\]/)
		expect(match?.slice(1, 4).map(Number)).toEqual(current)
	})

	it('keeps src/Utils/generics.ts fallback version constant in sync', () => {
		const match = read('src/Utils/generics.ts').match(/const baileysVersion = \[(\d+),\s*(\d+),\s*(\d+)\]/)
		expect(match?.slice(1, 4).map(Number)).toEqual(current)
	})
})
