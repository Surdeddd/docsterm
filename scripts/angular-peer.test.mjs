import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const manifest = JSON.parse(readFileSync(new URL('../packages/docsterm/package.json', import.meta.url), 'utf8'))

test('the angular peer is @angular/core, optional, with the range *', () => {
  const angular = Object.keys(manifest.peerDependencies).filter((name) => name.startsWith('@angular/'))
  assert.deepEqual(angular, ['@angular/core'])
  assert.equal(manifest.peerDependencies['@angular/core'], '*')
  assert.deepEqual(manifest.peerDependenciesMeta['@angular/core'], { optional: true })
})
