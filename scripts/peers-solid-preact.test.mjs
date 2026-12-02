import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const MANIFEST = join(dirname(fileURLToPath(import.meta.url)), '../packages/docsterm/package.json')
const FRAMEWORK_PEERS = ['preact', 'solid-js', '@solidjs/web']

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))

for (const name of FRAMEWORK_PEERS) {
  test(`manifest: the peer ${name} is optional and has the range *`, () => {
    assert.equal(manifest.peerDependencies[name], '*')
    assert.deepEqual(manifest.peerDependenciesMeta[name], { optional: true })
  })
}

test('manifest: the Solid 2 and the Solid 1 entries are both exported, next to the shared peer', () => {
  assert.deepEqual(manifest.exports['./solid'], {
    types: './dist/solid/index.d.ts',
    default: './dist/solid/index.js',
  })
  assert.deepEqual(manifest.exports['./solid-v1'], {
    types: './dist/solid-v1/index.d.ts',
    default: './dist/solid-v1/index.js',
  })
})
