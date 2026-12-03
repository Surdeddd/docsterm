import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('vitest: the browser project starts without a notice from the Svelte plugin', () => {
  const result = spawnSync('pnpm', ['exec', 'vitest', 'list', '--filesOnly', '--project', 'docsterm-browser'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.deepEqual([result.status, `${result.stdout}${result.stderr}`.includes('vite-plugin-svelte')], [0, false])
})
