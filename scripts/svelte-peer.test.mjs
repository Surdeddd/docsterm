import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const manifest = JSON.parse(
  readFileSync(fileURLToPath(new URL('../packages/docsterm/package.json', import.meta.url)), 'utf8'),
)

test('svelte peer: the range is * and the peer is optional, so no Svelte version keeps docsterm from installing', () => {
  assert.equal(manifest.peerDependencies.svelte, '*')
  assert.deepEqual(manifest.peerDependenciesMeta.svelte, { optional: true })
})
