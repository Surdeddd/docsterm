// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const dist = resolve(here, '../dist')
const tools = resolve(here, '../../../tools')

const ran = {
  partialDeclarations: false,
  terminals: 1,
  attributes: { id: 'linked', ariaLabel: null },
  labelled: ['div', 'textarea'],
  report: { exitCode: 0, output: 'hi from mock' },
  events: ['ready', 'command'],
  sameTerminal: true,
  keptScrollback: true,
  terminalsAfterDestroy: 0,
}

const node = (script: string, ...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

describe('the built angular entry in an application compiled ahead of time', () => {
  it('links, mounts, runs a command, takes a theme without a remount and unmounts, with and without zone.js', () => {
    expect(existsSync(resolve(dist, 'binding.js')), 'run pnpm build first: dist/binding.js is missing').toBe(true)
    const build = node(resolve(tools, 'angular-build/build.mjs'), resolve(dist, 'angular'))
    expect(build.status, build.stderr).toBe(0)
    const run = node(resolve(tools, 'angular-consumer/run.mjs'))
    expect(run.status, run.stderr).toBe(0)
    const line = run.stdout.trim().split('\n').at(-1) ?? ''
    expect(JSON.parse(line)).toEqual({ zoneless: ran, zone: ran })
  }, 240_000)
})
