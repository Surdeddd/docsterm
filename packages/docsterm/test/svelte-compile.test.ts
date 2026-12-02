import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile as compileSvelte5 } from 'svelte/compiler'
import { describe, expect, it } from 'vitest'

interface Compiled {
  warnings: Array<{ code: string; message: string }>
  js: { code: string }
}

const require = createRequire(import.meta.url)
const compileSvelte4 = (require('svelte4/compiler') as { compile(source: string, options: object): Compiled }).compile
const version4 = (require('svelte4/package.json') as { version: string }).version

const path = resolve(dirname(fileURLToPath(import.meta.url)), '../src/svelte/DocsTerminal.svelte')
const source = readFileSync(path, 'utf8')

const specifiers = (code: string): string[] =>
  [...code.matchAll(/(?:^import\s+(?:[^'"]*?\sfrom\s+)?|^\}\s+from\s+)["']([^"']+)["']/gm)].map((match) => match[1] as string)

describe('DocsTerminal.svelte source', () => {
  it('has no TypeScript and no preprocessor attribute, so the reader needs no preprocessor', () => {
    expect(source).not.toMatch(/<script[^>]*\slang=/)
    expect(source).not.toMatch(/<style/)
  })

  it('compiles under Svelte 5 for the browser with no error and no warning', () => {
    const result = compileSvelte5(source, { filename: path, generate: 'client' })
    expect(result.warnings).toEqual([])
    expect(specifiers(result.js.code)).toEqual([
      'svelte/internal/init-operations',
      'svelte/internal/disclose-version',
      'svelte/internal/flags/legacy',
      'svelte/internal/client',
      'svelte',
      './action.js',
    ])
  })

  it('compiles under Svelte 5 for the server with no error and no warning', () => {
    const result = compileSvelte5(source, { filename: path, generate: 'server' })
    expect(result.warnings).toEqual([])
    expect(specifiers(result.js.code)).toEqual(['svelte/internal/server', 'svelte', './action.js'])
  })

  it('compiles under Svelte 4 for the browser with no error and no warning', () => {
    expect(version4).toMatch(/^4\./)
    const result = compileSvelte4(source, { filename: path, generate: 'dom' })
    expect(result.warnings).toEqual([])
    expect(specifiers(result.js.code)).toEqual(['svelte/internal', 'svelte/internal/disclose-version', 'svelte', './action.js'])
  })

  it('compiles under Svelte 4 for the server with no error and no warning', () => {
    const result = compileSvelte4(source, { filename: path, generate: 'ssr' })
    expect(result.warnings).toEqual([])
    expect(specifiers(result.js.code)).toEqual(['svelte/internal', 'svelte', './action.js'])
  })

  it('compiles under Svelte 5 with the legacy mode forced, as a reader may configure it', () => {
    const result = compileSvelte5(source, { filename: path, generate: 'client', runes: false })
    expect(result.warnings).toEqual([])
  })

  it('reports no warning when the reader compiles it for development', () => {
    expect(compileSvelte5(source, { filename: path, generate: 'client', dev: true }).warnings).toEqual([])
    expect(compileSvelte4(source, { filename: path, generate: 'dom', dev: true }).warnings).toEqual([])
  })
})
