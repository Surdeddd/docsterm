// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const built = resolve(packageDir, 'dist/angular/index.js')

const bareNode = (code: string) =>
  spawnSync(process.execPath, ['--input-type=module', '--eval', code], { cwd: packageDir, encoding: 'utf8' })

describe('the angular entry in bare Node', () => {
  it('the source imports without a DOM and exports the component and nothing else', async () => {
    expect([typeof document, typeof window, typeof MutationObserver]).toEqual(['undefined', 'undefined', 'undefined'])
    const entry = await import('../src/angular/index.js')
    expect(Object.keys(entry).sort()).toEqual(['DocsTerminalComponent'])
  })

  it('the built entry throws a clear error until @angular/compiler is loaded, then exports the component', () => {
    expect(existsSync(built), 'run pnpm build first: dist/angular/index.js is missing').toBe(true)
    const url = JSON.stringify(pathToFileURL(built).href)
    const without = bareNode(`await import(${url})`)
    expect(without.status).not.toBe(0)
    expect(without.stderr).toContain(
      "The component 'DocsTerminalComponent' needs to be compiled using the JIT compiler, but '@angular/compiler' is not available.",
    )
    const loaded = bareNode(
      `await import('@angular/compiler'); console.log(JSON.stringify(Object.keys(await import(${url}))))`,
    )
    expect([loaded.status, loaded.stdout.trim(), loaded.stderr]).toEqual([0, '["DocsTerminalComponent"]', ''])
  }, 120_000)
})
