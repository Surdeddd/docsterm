import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import {
  checkedBy,
  declarationOf,
  droppedNote,
  entryPoints,
  footprint,
  importNote,
  importProgram,
  ignoredUsageFiles,
  importVerdict,
  isStub,
  namedImportProgram,
  orphanFiles,
  PEERS,
  prepackProblems,
  typeCheckSource,
  usageFiles,
  usageImports,
  usageSummary,
} from './pack-probe.mjs'

const PROBE = fileURLToPath(new URL('./pack-probe.mjs', import.meta.url))
const SYNC = fileURLToPath(new URL('./sync-readme.mjs', import.meta.url))
const ROOT = join(dirname(PROBE), '..')
const PACKAGE_DIR = join(ROOT, 'packages/docsterm')
const NPM_START_MS = 20_000

const temp = mkdtempSync(join(tmpdir(), 'docsterm-pack-probe-'))
after(() => rmSync(temp, { recursive: true, force: true }))

test('pack-probe: --dist without a path is a usage error, not an unknown argument', () => {
  const bare = spawnSync(process.execPath, [PROBE, '--dist'], { cwd: ROOT, encoding: 'utf8' })
  assert.deepEqual([bare.status, bare.stdout, bare.stderr], [1, '', 'pack-probe: --dist needs a path: --dist <dir>\n'])
  const unknown = spawnSync(process.execPath, [PROBE, '--bogus'], { cwd: ROOT, encoding: 'utf8' })
  assert.deepEqual([unknown.status, unknown.stdout, unknown.stderr], [1, '', 'pack-probe: unknown argument: --bogus\n'])
})

test('pack-probe: every subpath gets its own valid identifier in check.ts', () => {
  const entries = entryPoints({
    name: 'docsterm',
    exports: {
      '.': {},
      './shell': {},
      './react': {},
      './web-component': {},
      './web_component': {},
      './package.json': './package.json',
    },
  })
  assert.deepEqual(entries, [
    { name: 'root', specifier: 'docsterm', id: 'entry_root' },
    { name: 'shell', specifier: 'docsterm/shell', id: 'entry_shell' },
    { name: 'react', specifier: 'docsterm/react', id: 'entry_react' },
    { name: 'web-component', specifier: 'docsterm/web-component', id: 'entry_web_component' },
    { name: 'web_component', specifier: 'docsterm/web_component', id: 'entry_web_component_2' },
  ])
  assert.equal(
    typeCheckSource(entries),
    [
      "import * as entry_root from 'docsterm'",
      "import * as entry_shell from 'docsterm/shell'",
      "import * as entry_react from 'docsterm/react'",
      "import * as entry_web_component from 'docsterm/web-component'",
      "import * as entry_web_component_2 from 'docsterm/web_component'",
      "import * as React from 'react'",
      '',
      'type IsAny<T> = 0 extends 1 & T ? true : false',
      'type AnyExports<M> = { [K in keyof M]: IsAny<M[K]> extends true ? K : never }[keyof M]',
      'export const noAnyExports: [AnyExports<typeof entry_root> | AnyExports<typeof entry_shell> | AnyExports<typeof entry_react> | AnyExports<typeof entry_web_component> | AnyExports<typeof entry_web_component_2>] extends [never] ? true : false = true',
      'export const terminal = new entry_root.DocsTerminal({ backend: entry_shell.createShellBackend() })',
      'export const element: React.ReactElement = React.createElement(entry_react.DocsTerminal, { backend: entry_shell.createShellBackend() })',
      'export const componentIsTyped: IsAny<typeof entry_react.DocsTerminal> = false',
      'export const handleIsTyped: IsAny<entry_react.DocsTerminalHandle> = false',
      '',
    ].join('\n'),
  )
})

test('pack-probe: the angular entry is imported after @angular/compiler and every other entry on its own', () => {
  const program = (specifier, preload) =>
    [
      "import { readFileSync } from 'node:fs'",
      `const specifier = ${JSON.stringify(specifier)}`,
      ...preload,
      'const entry = await import(specifier)',
      "const text = readFileSync(new URL(import.meta.resolve(specifier)), 'utf8')",
      'process.stdout.write(JSON.stringify({ exports: Object.keys(entry).length, module: text }))',
    ].join('\n')
  assert.equal(importProgram('docsterm/angular'), program('docsterm/angular', ['await import("@angular/compiler")']))
  for (const specifier of ['docsterm', 'docsterm/react', 'docsterm/vue', 'docsterm/element']) {
    assert.equal(importProgram(specifier), program(specifier, []))
  }
})

test('pack-probe: a passing angular import says that the compiler was loaded first, others add nothing', () => {
  assert.equal(importNote('docsterm/angular', { ok: true, detail: '' }), 'after importing @angular/compiler')
  assert.equal(importNote('docsterm/angular', { ok: false, detail: 'boom' }), 'boom')
  assert.equal(importNote('docsterm/vue', { ok: true, detail: '' }), '')
  assert.equal(importNote('docsterm/vue', { ok: true, detail: 'stub: exports nothing yet' }), 'stub: exports nothing yet')
})

test('pack-probe: node10 skips an entry whose peer fails to resolve there, with the error in the note', () => {
  const entries = [{ name: 'root' }, { name: 'react' }, { name: 'angular' }]
  const usages = ['angular.ts', 'react.ts', 'shims.d.ts']
  const unresolved = { angular: "x.d.ts(12,86): error TS2307: Cannot find module '@angular/core/primitives/di'" }
  const checked = checkedBy('node10', entries, usages, unresolved)
  assert.deepEqual(checked, {
    entries: [{ name: 'root' }, { name: 'react' }],
    usages: ['react.ts', 'shims.d.ts'],
    dropped: [{ name: 'angular', peer: '@angular/core', error: unresolved.angular }],
  })
  assert.equal(
    droppedNote(checked.dropped),
    ", not checked: angular (the typings of @angular/core do not resolve under node10: x.d.ts(12,86): error TS2307: Cannot find module '@angular/core/primitives/di')",
  )
  assert.equal(droppedNote([]), '')
  for (const mode of ['nodenext', 'bundler']) {
    assert.deepEqual(checkedBy(mode, entries, usages, unresolved), { entries, usages, dropped: [] })
  }
  assert.deepEqual(checkedBy('node10', entries, usages, {}), { entries, usages, dropped: [] })
})

test('pack-probe: the prepack script and every script it runs point at existing files', () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'))
  assert.deepEqual(prepackProblems(manifest, PACKAGE_DIR), [])
  assert.deepEqual(
    prepackProblems(
      {
        scripts: {
          prepack: 'pnpm run build && node ../../scripts/missing.mjs',
          build: 'pnpm run clean && tsc -p tsconfig.missing.json',
        },
      },
      PACKAGE_DIR,
    ),
    [
      'prepack: ../../scripts/missing.mjs does not exist',
      'build: no script named clean',
      'build: tsconfig.missing.json does not exist',
    ],
  )
  assert.deepEqual(prepackProblems({ scripts: {} }, PACKAGE_DIR), ['no prepack script'])
})

test('pack-probe: consumer B installs every peer dependency of the manifest, @solidjs/web included', () => {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'))
  assert.deepEqual(
    Object.keys(manifest.peerDependencies).filter((name) => !PEERS.includes(name)),
    [],
  )
  assert.ok(manifest.peerDependencies['@solidjs/web'])
  assert.deepEqual(manifest.peerDependenciesMeta['@solidjs/web'], { optional: true })
  assert.ok(PEERS.includes('@solidjs/web'))
})

test('pack-probe: a docsterm-only install may hold @xterm/* and acorn and nothing else', () => {
  assert.deepEqual(
    footprint({
      packages: {
        '': {},
        'node_modules/docsterm': {},
        'node_modules/@xterm/xterm': {},
        'node_modules/@xterm/addon-fit': {},
        'node_modules/acorn': {},
      },
    }),
    { installed: ['@xterm/addon-fit', '@xterm/xterm', 'acorn', 'docsterm'], unexpected: [] },
  )
  assert.deepEqual(
    footprint({
      packages: {
        '': {},
        'node_modules/docsterm': {},
        'node_modules/acorn-walk': {},
        'node_modules/@xterm-tools/x': {},
        'node_modules/react': {},
        'node_modules/docsterm/node_modules/scheduler': {},
      },
    }),
    {
      installed: ['@xterm-tools/x', 'acorn-walk', 'docsterm', 'react', 'scheduler'],
      unexpected: ['@xterm-tools/x', 'acorn-walk', 'react', 'scheduler'],
    },
  )
})

test('pack-probe: an entry without exports passes only while it is the untouched export {} stub', () => {
  assert.deepEqual(
    [
      importVerdict({ exports: 3, stub: false }),
      importVerdict({ exports: 0, stub: true }),
      importVerdict({ exports: 0, stub: false }),
    ],
    [
      { ok: true, detail: '' },
      { ok: true, detail: 'stub: exports nothing yet' },
      { ok: false, detail: 'no exports' },
    ],
  )
})

test('pack-probe: an entry is a stub only while both its module and its declaration file are exactly export {}', () => {
  const stub = 'export {};\n'
  const filled = 'export type Props = { a: 1 };\n'
  assert.deepEqual(
    [
      isStub(stub, stub),
      isStub(`${stub}\n`, ` ${stub}`),
      isStub(stub, filled),
      isStub(filled, stub),
      isStub(stub, ''),
      isStub('import "solid-js";\nexport {};\n', stub),
    ],
    [true, true, false, false, false, false],
  )
  assert.deepEqual(importVerdict({ exports: 0, stub: isStub(stub, filled) }), { ok: false, detail: 'no exports' })
  assert.deepEqual(importVerdict({ exports: 0, stub: isStub(stub, stub) }), { ok: true, detail: 'stub: exports nothing yet' })
})

test('pack-probe: the declaration file of an entry is the types file that the installed manifest names', () => {
  const dir = mkdtempSync(join(temp, 'consumer-'))
  const installed = join(dir, 'node_modules/docsterm')
  mkdirSync(join(installed, 'dist/svelte'), { recursive: true })
  writeFileSync(
    join(installed, 'package.json'),
    JSON.stringify({
      exports: {
        '.': { types: './dist/index.d.ts', default: './dist/index.js' },
        './svelte': { types: './dist/svelte/index.d.ts', default: './dist/svelte/index.js' },
        './plain': './dist/plain.js',
      },
    }),
  )
  writeFileSync(join(installed, 'dist/index.d.ts'), 'export declare const root: 1;\n')
  writeFileSync(join(installed, 'dist/svelte/index.d.ts'), 'export {};\n')
  assert.deepEqual(
    [declarationOf(dir, 'root'), declarationOf(dir, 'svelte'), declarationOf(dir, 'plain'), declarationOf(dir, 'missing')],
    ['export declare const root: 1;\n', 'export {};\n', '', ''],
  )
})

test('pack-probe: a usage file with an extension the probe does not check is named in the output', () => {
  const dir = mkdtempSync(join(temp, 'ignored-'))
  for (const name of ['vue.ts', 'shims.d.ts', 'preact.tsx', 'solid.mts', 'plain.js', 'notes.md']) writeFileSync(join(dir, name), '')
  mkdirSync(join(dir, 'nested.tsx'))
  assert.deepEqual(ignoredUsageFiles(dir), ['plain.js', 'preact.tsx', 'solid.mts'])
  assert.deepEqual(ignoredUsageFiles(join(dir, 'missing')), [])
  assert.equal(
    usageSummary('Version 5.9.3', ['shims.d.ts', 'vue.ts'], ['preact.tsx']),
    'Version 5.9.3, usage: shims.d.ts, vue.ts, ignored (not .ts): preact.tsx',
  )
  assert.equal(usageSummary('Version 5.9.3', ['vue.ts'], []), 'Version 5.9.3, usage: vue.ts')
  assert.equal(usageSummary('Version 5.9.3', [], []), 'Version 5.9.3')
  assert.equal(usageSummary('Version 5.9.3', [], ['preact.tsx']), 'Version 5.9.3, ignored (not .ts): preact.tsx')
})

test('pack-probe: a dist file is an orphan unless src holds its module source or the same file', () => {
  const sources = new Set(['index.ts', 'react/index.tsx', 'svelte/index.ts', 'svelte/DocsTerminal.svelte'])
  assert.deepEqual(
    orphanFiles(
      [
        'package.json',
        'dist/index.js',
        'dist/index.d.ts',
        'dist/react/index.js',
        'dist/svelte/index.js',
        'dist/svelte/DocsTerminal.svelte',
        'dist/svelte/Stale.svelte',
        'dist/old/index.js',
      ],
      (path) => sources.has(path),
    ),
    ['dist/svelte/Stale.svelte', 'dist/old/index.js'],
  )
})

test('pack-probe: the usage files are the .ts files of the usage folder in name order', () => {
  const dir = mkdtempSync(join(temp, 'usage-'))
  for (const name of ['vue.ts', 'svelte.ts', 'shims.d.ts', 'notes.md', 'preact.tsx']) writeFileSync(join(dir, name), '')
  mkdirSync(join(dir, 'nested.ts'))
  assert.deepEqual(usageFiles(dir), ['shims.d.ts', 'svelte.ts', 'vue.ts'])
  assert.deepEqual(usageFiles(join(dir, 'missing')), [])
})

test('pack-probe: the names a usage file imports from an entry are the value names, not the types', () => {
  const source = [
    "import { createShellBackend } from 'docsterm/shell'",
    "import { DocsTerminal, docsTerminal, type DocsTerminalHandle, type Props as P } from 'docsterm/svelte'",
    "import type { Backend, RunReport } from 'docsterm'",
    "import { DocsTerminal as Widget, type DocsTerminalEvent } from 'docsterm'",
    'import {',
    '  type A,',
    '  alpha,',
    '  beta as gamma,',
    "} from 'docsterm/vue'",
    "import { useState } from 'react'",
    "import Default from 'docsterm/solid'",
    "import * as everything from 'docsterm/preact'",
    "import 'docsterm/element'",
  ].join('\n')
  assert.deepEqual(usageImports(source), [
    { specifier: 'docsterm/shell', names: ['createShellBackend'] },
    { specifier: 'docsterm/svelte', names: ['DocsTerminal', 'docsTerminal'] },
    { specifier: 'docsterm', names: ['DocsTerminal'] },
    { specifier: 'docsterm/vue', names: ['alpha', 'beta'] },
  ])
  assert.deepEqual(usageImports(''), [])
})

test('pack-probe: the names of a usage file are imported after the modules that its entry needs loaded first', () => {
  assert.equal(
    namedImportProgram('docsterm/angular', ['DocsTerminalComponent']),
    ['import "@angular/compiler"', "import { DocsTerminalComponent } from 'docsterm/angular'", "process.stdout.write('ok')", ''].join('\n'),
  )
  assert.equal(
    namedImportProgram('docsterm/svelte', ['DocsTerminal', 'docsTerminal']),
    ["import { DocsTerminal, docsTerminal } from 'docsterm/svelte'", "process.stdout.write('ok')", ''].join('\n'),
  )
})

test('pack-probe: a usage file that imports only types asks nothing of the shipped module', () => {
  assert.deepEqual(usageImports("import { type A, type B } from 'docsterm/svelte'"), [])
  assert.deepEqual(usageImports("import type { A } from 'docsterm/svelte'"), [])
})

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

const checkout = (work) => {
  const root = join(work, 'checkout')
  for (const dir of ['packages/docsterm', 'docs', 'scripts']) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'docs/guide.md'), 'x')
  writeFileSync(join(root, 'README.md'), '# widget\n\nSee [the guide](./docs/guide.md).\n')
  writeFileSync(
    join(root, 'packages/docsterm/package.json'),
    JSON.stringify({
      name: 'docsterm',
      repository: { url: 'git+https://github.com/acme/widget.git' },
      exports: { '.': './dist/index.js' },
    }),
  )
  for (const script of [PROBE, SYNC]) copyFileSync(script, join(root, 'scripts', basename(script)))
  return { root, probe: join(root, 'scripts', basename(PROBE)) }
}

async function readPid(marker, closed, output) {
  let exited = null
  void closed.then(([code, signal]) => {
    exited = `exited with code ${code} and signal ${signal}`
  })
  const deadline = Date.now() + NPM_START_MS
  while (exited === null && Date.now() < deadline) {
    const pid = existsSync(marker) ? Number.parseInt(readFileSync(marker, 'utf8'), 10) : Number.NaN
    if (Number.isInteger(pid)) return pid
    await sleep(20)
  }
  throw new Error(`pack-probe ${exited ?? `did not start npm within ${NPM_START_MS} ms`}\n${output()}`)
}

async function interruptProbe(signal) {
  const work = mkdtempSync(join(temp, 'probe-'))
  const bin = join(work, 'bin')
  const scratch = join(work, 'tmp')
  const dist = join(work, 'dist')
  const marker = join(work, 'npm.pid')
  for (const dir of [bin, scratch, dist]) mkdirSync(dir)
  writeFileSync(join(dist, 'index.js'), 'export {}\n')
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho $$ > "${marker}"\nexec sleep 60\n`)
  chmodSync(join(bin, 'npm'), 0o755)
  const { root, probe } = checkout(work)
  const child = spawn(process.execPath, [probe, '--dist', dist], {
    cwd: root,
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, TMPDIR: scratch },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout += chunk
  })
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk
  })
  const closed = once(child, 'close')
  let pid = Number.NaN
  try {
    pid = await readPid(marker, closed, () => `stdout:\n${stdout}\nstderr:\n${stderr}`)
    child.kill(signal)
    const [code] = await Promise.race([closed, sleep(10_000, ['still running'], { ref: false })])
    return { code, stdout, stderr, leftovers: readdirSync(scratch), npmAlive: isAlive(pid) }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    if (Number.isInteger(pid) && isAlive(pid)) process.kill(pid, 'SIGKILL')
  }
}

for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  test(`pack-probe: ${signal} stops the running npm, removes the temp dir and exits ${code}`, async () => {
    assert.deepEqual(await interruptProbe(signal), {
      code,
      stdout: '',
      stderr: `probe: staging the package (prepack README sync included)\nprobe: packing\npack-probe: interrupted by ${signal}\n`,
      leftovers: [],
      npmAlive: false,
    })
  })
}
