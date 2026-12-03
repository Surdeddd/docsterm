import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const manifest = JSON.parse(
  readFileSync(fileURLToPath(new URL('../packages/docsterm/package.json', import.meta.url)), 'utf8'),
)

test('manifest: every peer has the range * and is optional, so no installed version keeps docsterm from installing', () => {
  const names = Object.keys(manifest.peerDependencies).sort()
  assert.deepEqual(names, [
    '@angular/core',
    '@anthropic-ai/sdk',
    '@solidjs/web',
    'preact',
    'react',
    'solid-js',
    'svelte',
    'vue',
  ])
  assert.deepEqual(
    names.map((name) => [name, manifest.peerDependencies[name], manifest.peerDependenciesMeta[name]]),
    names.map((name) => [name, '*', { optional: true }]),
  )
  assert.deepEqual(Object.keys(manifest.peerDependenciesMeta).sort(), names)
})
