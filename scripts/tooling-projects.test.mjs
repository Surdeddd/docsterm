import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PACKAGES = join(ROOT, 'packages')

const configFiles = () =>
  readdirSync(PACKAGES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      readdirSync(join(PACKAGES, entry.name))
        .filter((name) => /^vitest(?:\.[\w-]+)*\.config\.ts$/.test(name))
        .map((name) => `packages/${entry.name}/${name}`),
    )
    .sort()

test('tooling: every Vitest configuration file of a package is in the root type-check project', () => {
  const listed = spawnSync('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json', '--listFilesOnly'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(listed.status, 0)
  const files = listed.stdout.split('\n').map((line) => line.replace(`${ROOT}`, '').replace(/^\/+/, ''))
  const configs = configFiles()
  assert.deepEqual(configs, [
    'packages/docsterm/vitest.browser.config.ts',
    'packages/docsterm/vitest.config.ts',
    'packages/docsterm/vitest.preact10.config.ts',
    'packages/docsterm/vitest.rxjs6.config.ts',
    'packages/docsterm/vitest.solid-v1-server.config.ts',
    'packages/docsterm/vitest.solid-v1.config.ts',
  ])
  assert.deepEqual(
    configs.filter((file) => !files.includes(file)),
    [],
  )
})

test('tooling: the docsterm package has no test script of its own, so tests run from the root with every project', () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGES, 'docsterm/package.json'), 'utf8'))
  assert.equal(manifest.scripts.test, undefined)
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts.test, 'vitest run')
})
