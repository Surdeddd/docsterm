import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { copyAssets } from './copy-assets.mjs'

const SCRIPT = fileURLToPath(new URL('./copy-assets.mjs', import.meta.url))

const temp = mkdtempSync(join(tmpdir(), 'docsterm-copy-assets-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const sources = (name) => {
  const from = join(temp, name, 'src')
  mkdirSync(join(from, 'svelte'), { recursive: true })
  mkdirSync(join(from, 'react'), { recursive: true })
  writeFileSync(join(from, 'svelte/DocsTerminal.svelte'), '<script lang="ts">\n  let { backend } = $props()\n</script>\n')
  writeFileSync(join(from, 'svelte/index.ts'), 'export {}\n')
  writeFileSync(join(from, 'react/index.tsx'), 'export {}\n')
  writeFileSync(join(from, 'top.svelte'), '<p>top</p>\n')
  return { from, to: join(temp, name, 'out') }
}

test('copy-assets: copies the files with the given extensions unchanged, keeping their paths', () => {
  const { from, to } = sources('library')
  assert.deepEqual(copyAssets(from, to, ['.svelte']), ['svelte/DocsTerminal.svelte', 'top.svelte'])
  assert.deepEqual(
    [readFileSync(join(to, 'svelte/DocsTerminal.svelte'), 'utf8'), readFileSync(join(to, 'top.svelte'), 'utf8')],
    ['<script lang="ts">\n  let { backend } = $props()\n</script>\n', '<p>top</p>\n'],
  )
  assert.deepEqual([existsSync(join(to, 'svelte/index.ts')), existsSync(join(to, 'react'))], [false, false])
  assert.deepEqual(copyAssets(from, join(temp, 'library', 'none'), ['.vue']), [])
})

test('copy-assets: runs from the command line and reports a usage error', () => {
  const { from, to } = sources('cli')
  const copied = spawnSync(process.execPath, [SCRIPT, from, to, '.svelte'], { encoding: 'utf8' })
  assert.deepEqual([copied.status, copied.stdout, copied.stderr], [0, '', ''])
  assert.equal(readFileSync(join(to, 'top.svelte'), 'utf8'), '<p>top</p>\n')
  const bare = spawnSync(process.execPath, [SCRIPT, from], { encoding: 'utf8' })
  assert.deepEqual(
    [bare.status, bare.stdout, bare.stderr],
    [1, '', 'copy-assets: usage: copy-assets <from> <to> <extension>...\n'],
  )
})
