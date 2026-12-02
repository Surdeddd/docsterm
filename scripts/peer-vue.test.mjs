import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const manifest = JSON.parse(readFileSync(new URL('../packages/docsterm/package.json', import.meta.url), 'utf8'))

test('vue is an optional peer dependency with the range *, so no install is refused for the version it finds', () => {
  assert.equal(manifest.peerDependencies.vue, '*')
  assert.deepEqual(manifest.peerDependenciesMeta.vue, { optional: true })
  assert.equal(manifest.dependencies.vue, undefined)
})
