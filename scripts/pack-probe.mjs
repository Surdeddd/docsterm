import { spawn } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { displayPath, renderPackageReadme } from './sync-readme.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_DIR = join(ROOT, 'packages/docsterm')
const USAGE_DIR = join(ROOT, 'scripts/probe-usage')
export const PEERS = [
  'react',
  'react-dom',
  '@anthropic-ai/sdk',
  'vue',
  'svelte',
  'solid-js',
  '@solidjs/web',
  'preact',
  '@angular/core',
  '@angular/compiler',
]
const TOOLS = ['typescript@~5.9.0', '@types/react', '@types/react-dom']
const SOLID_1_PEER = 'solid-js@^1.9.0'
const NEEDS_PEERS = new Set(['react', 'vue', 'svelte', 'solid', 'solid-v1', 'preact', 'angular'])
const SOLID_1_ENTRIES = new Set(['solid-v1'])
const SOLID_1_TYPE_ENTRIES = new Set(['root', 'shell', ...SOLID_1_ENTRIES])
const STUB_MODULE = 'export {};'
const NEEDS_PACKAGE_EXPORTS = { angular: '@angular/core', solid: '@solidjs/web' }
const PRELOAD = { 'docsterm/angular': ['@angular/compiler'] }
const UNCHECKED_USAGE = /\.(?:tsx|mts|cts|jsx|js|mjs|cjs)$/
const RESOLUTIONS = {
  nodenext: { module: 'nodenext', moduleResolution: 'nodenext' },
  bundler: { module: 'esnext', moduleResolution: 'bundler' },
  node10: { module: 'commonjs', moduleResolution: 'node10' },
}
const INSTALL_FLAGS = ['--no-audit', '--no-fund', '--ignore-scripts', '--prefer-offline', '--loglevel=error']
const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/
const MODULE_FILE = /\.(?:d\.ts\.map|d\.ts|js\.map|js)$/
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts']
const ALLOWED_DEPENDENCY = /^(?:docsterm|acorn|@xterm\/[^/]+)$/
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const SHELL_OPERATOR = /&&|\|\||[;|]/
const RUN_TIMEOUT_MS = 600_000
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 }

const results = []
let stopSignal = null
let running = null

class Interrupted extends Error {}

const record = (check, consumer, ok, detail = '') => {
  results.push({ check, consumer, ok, detail })
}

const progress = (text) => {
  process.stderr.write(`probe: ${text}\n`)
}

function interrupt(signal) {
  stopSignal ??= signal
  running?.kill('SIGTERM')
}

function run(command, args, cwd) {
  if (stopSignal) return Promise.reject(new Interrupted())
  return new Promise((settle, fail) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    running = child
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      stderr = `${error.message}\n${stderr}`
    })
    const timer = setTimeout(() => {
      stderr = `timed out after ${RUN_TIMEOUT_MS / 1000} s\n${stderr}`
      child.kill('SIGTERM')
    }, RUN_TIMEOUT_MS)
    child.on('close', (code) => {
      clearTimeout(timer)
      running = null
      if (stopSignal) fail(new Interrupted())
      else settle({ ok: code === 0, stdout, stderr })
    })
  })
}

function firstError(text) {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return (lines.find((line) => /error/i.test(line)) ?? lines[0] ?? 'failed').slice(0, 200)
}

function parseArguments(argv) {
  let dist = join(PACKAGE_DIR, 'dist')
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--dist') throw new Error(`unknown argument: ${argv[index]}`)
    if (!argv[index + 1]) throw new Error('--dist needs a path: --dist <dir>')
    dist = resolve(argv[++index])
  }
  if (!existsSync(join(dist, 'index.js'))) throw new Error(`no build in ${dist}: run pnpm build or pass --dist <path>`)
  return { dist }
}

function identifier(name, taken) {
  const base = `entry_${name.replace(/[^A-Za-z0-9_$]/g, '_')}`
  let id = base
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}_${suffix}`
  taken.add(id)
  return id
}

export function entryPoints(manifest) {
  const taken = new Set()
  return Object.keys(manifest.exports)
    .filter((key) => key !== './package.json')
    .map((key) => {
      const name = key === '.' ? 'root' : key.slice(2)
      return { name, specifier: key === '.' ? manifest.name : `${manifest.name}/${name}`, id: identifier(name, taken) }
    })
}

const isPathWord = (word) =>
  !/['"`$=]/.test(word) && (/^\.\.?\//.test(word) || /\.(?:[cm]?[jt]s|json)$/.test(word))

function scriptReferences(command) {
  const words = command.trim().split(/\s+/)
  const at = PACKAGE_MANAGERS.has(words[0]) ? words.findIndex((word) => word === 'run' || word === 'run-script') : -1
  const script = at === -1 ? undefined : words.slice(at + 1).find((word) => !word.startsWith('-'))
  return { script, paths: words.filter(isPathWord) }
}

export function prepackProblems(manifest, packageDir) {
  const scripts = manifest.scripts ?? {}
  if (!scripts.prepack) return ['no prepack script']
  const problems = []
  const queue = ['prepack']
  const seen = new Set(queue)
  while (queue.length > 0) {
    const name = queue.shift()
    for (const command of scripts[name].split(SHELL_OPERATOR)) {
      const { script, paths } = scriptReferences(command)
      for (const path of paths) {
        if (!existsSync(resolve(packageDir, path))) problems.push(`${name}: ${path} does not exist`)
      }
      if (script === undefined || seen.has(script)) continue
      seen.add(script)
      if (scripts[script]) queue.push(script)
      else problems.push(`${name}: no script named ${script}`)
    }
  }
  return problems
}

export function footprint(lock) {
  const installed = Object.keys(lock.packages ?? {})
    .filter((path) => path.includes('node_modules/'))
    .map((path) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length))
  const unique = [...new Set(installed)].sort()
  return { installed: unique, unexpected: unique.filter((name) => !ALLOWED_DEPENDENCY.test(name)) }
}

function stage(temp, dist) {
  const staged = join(temp, 'package')
  cpSync(PACKAGE_DIR, staged, {
    recursive: true,
    filter: (source) => {
      const top = relative(PACKAGE_DIR, source).split(sep)[0]
      return top !== 'node_modules' && top !== 'dist' && !source.endsWith('.tgz')
    },
  })
  cpSync(dist, join(staged, 'dist'), { recursive: true })
  writeFileSync(join(staged, 'README.md'), renderPackageReadme())
  return staged
}

async function pack(staged, temp) {
  const result = await run('npm', ['pack', staged, '--ignore-scripts', '--json', '--pack-destination', temp], temp)
  if (!result.ok) throw new Error(`npm pack failed: ${firstError(result.stderr)}`)
  const parsed = JSON.parse(result.stdout)
  const info = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]
  return { tarball: join(temp, info.filename), files: info.files.map((file) => file.path) }
}

const isFile = (path) => existsSync(path) && statSync(path).isFile()

export function orphanFiles(files, hasSource) {
  return files.filter((file) => {
    if (!file.startsWith('dist/')) return false
    const path = file.slice('dist/'.length)
    if (hasSource(path)) return false
    const base = path.replace(MODULE_FILE, '')
    return !SOURCE_EXTENSIONS.some((extension) => hasSource(`${base}${extension}`))
  })
}

export function importVerdict({ exports, stub }) {
  if (exports > 0) return { ok: true, detail: '' }
  return stub ? { ok: true, detail: 'stub: exports nothing yet' } : { ok: false, detail: 'no exports' }
}

export const isStub = (module, declaration) =>
  module.trim() === STUB_MODULE && declaration.trim() === STUB_MODULE

export function declarationOf(dir, name) {
  const installed = join(dir, 'node_modules/docsterm')
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  const types = manifest.exports?.[name === 'root' ? '.' : `./${name}`]?.types
  const file = typeof types === 'string' ? join(installed, types) : ''
  return isFile(file) ? readFileSync(file, 'utf8') : ''
}

export function usageFiles(dir = USAGE_DIR) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && isFile(join(dir, name)))
    .sort()
}

export function ignoredUsageFiles(dir = USAGE_DIR) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => UNCHECKED_USAGE.test(name) && isFile(join(dir, name)))
    .sort()
}

export function usageSummary(version, usages, ignored) {
  const parts = [version]
  if (usages.length > 0) parts.push(`usage: ${usages.join(', ')}`)
  if (ignored.length > 0) parts.push(`ignored (not .ts): ${ignored.join(', ')}`)
  return parts.join(', ')
}

function checkTarball(files, staged) {
  const tests = files.filter((file) => TEST_FILE.test(file))
  record('tarball has no test files', '-', tests.length === 0, tests.length ? tests.join(', ') : `${files.length} files`)
  const orphans = orphanFiles(files, (path) => isFile(join(staged, 'src', path)))
  record('every dist module has a src counterpart', '-', orphans.length === 0, orphans.join(', '))
}

function checkPrepack(manifest) {
  const problems = prepackProblems(manifest, PACKAGE_DIR)
  record('prepack script paths exist', '-', problems.length === 0, problems.join('; '))
}

async function install(temp, consumer, packages, label) {
  const dir = join(temp, `consumer-${consumer}`)
  mkdirSync(dir)
  const manifest = { name: `docsterm-probe-${consumer.toLowerCase()}`, private: true, type: 'module' }
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  progress(`installing consumer ${consumer} (${label})`)
  const result = await run('npm', ['install', ...packages, ...INSTALL_FLAGS], dir)
  record('npm install', consumer, result.ok, result.ok ? label : firstError(result.stderr))
  return result.ok ? dir : null
}

function checkFootprint(dir, consumer) {
  const lockfile = join(dir, 'package-lock.json')
  const lock = isFile(lockfile) ? JSON.parse(readFileSync(lockfile, 'utf8')) : { packages: {} }
  const { installed, unexpected } = footprint(lock)
  const ok = installed.includes('docsterm') && unexpected.length === 0
  const detail = unexpected.length > 0 ? `unexpected: ${unexpected.join(', ')}` : installed.join(', ')
  record('docsterm alone installs only @xterm/* and acorn', consumer, ok, detail || 'no package-lock.json')
}

export function importProgram(specifier) {
  return [
    "import { readFileSync } from 'node:fs'",
    `const specifier = ${JSON.stringify(specifier)}`,
    ...(PRELOAD[specifier] ?? []).map((name) => `await import(${JSON.stringify(name)})`),
    'const entry = await import(specifier)',
    "const text = readFileSync(new URL(import.meta.resolve(specifier)), 'utf8')",
    'process.stdout.write(JSON.stringify({ exports: Object.keys(entry).length, module: text }))',
  ].join('\n')
}

const importOutcome = ({ exports, module }, declaration) =>
  importVerdict({ exports, stub: isStub(module, declaration) })

export const importNote = (specifier, verdict) => {
  const preloaded = PRELOAD[specifier]
  return verdict.ok && verdict.detail === '' && preloaded ? `after importing ${preloaded.join(', ')}` : verdict.detail
}

async function checkImports(dir, consumer, entries) {
  for (const { name, specifier } of entries) {
    const result = await run(process.execPath, ['--input-type=module', '--eval', importProgram(specifier)], dir)
    const verdict = result.ok ? importOutcome(JSON.parse(result.stdout), declarationOf(dir, name)) : { ok: false, detail: firstError(result.stderr) }
    record(`node import ${specifier}`, consumer, verdict.ok, importNote(specifier, verdict))
  }
}

const NAMED_IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"](docsterm(?:\/[\w-]+)?)['"]/g

export function usageImports(source) {
  const found = []
  for (const [, typeOnly, list, specifier] of source.matchAll(NAMED_IMPORT)) {
    if (typeOnly) continue
    const names = list
      .split(',')
      .map((word) => word.trim())
      .filter((word) => word !== '' && !/^type\s/.test(word))
      .map((word) => (word.split(/\s+as\s+/)[0] ?? '').trim())
    if (names.length > 0) found.push({ specifier, names })
  }
  return found
}

export function namedImportProgram(specifier, names) {
  return [
    ...(PRELOAD[specifier] ?? []).map((name) => `import ${JSON.stringify(name)}`),
    `import { ${names.join(', ')} } from '${specifier}'`,
    "process.stdout.write('ok')",
    '',
  ].join('\n')
}

async function checkUsageImports(dir, consumer, wanted = () => true) {
  let count = 0
  for (const usage of usageFiles().filter((name) => !name.endsWith('.d.ts') && wanted(name))) {
    for (const { specifier, names } of usageImports(readFileSync(join(USAGE_DIR, usage), 'utf8'))) {
      count += 1
      const file = `names-${count}.mjs`
      writeFileSync(join(dir, file), namedImportProgram(specifier, names))
      const result = await run(process.execPath, [file], dir)
      const preloaded = PRELOAD[specifier] ? `, after importing ${PRELOAD[specifier].join(', ')}` : ''
      record(`node import { ${names.join(', ')} } from ${specifier}`, consumer, result.ok, result.ok ? `as usage/${usage}${preloaded}` : firstError(result.stderr))
    }
  }
}

function checkUseClient(dir, consumer) {
  const file = join(dir, 'node_modules/docsterm/dist/react/index.js')
  const head = isFile(file) ? readFileSync(file, 'utf8').trimStart().split('\n')[0] : ''
  record("docsterm/react starts with 'use client'", consumer, /^(['"])use client\1;?$/.test(head), head.slice(0, 60))
}

export function typeCheckSource(entries) {
  const ids = new Map(entries.map((entry) => [entry.name, entry.id]))
  const root = ids.get('root')
  const shell = ids.get('shell')
  const react = ids.get('react')
  const lines = entries.map(({ id, specifier }) => `import * as ${id} from '${specifier}'`)
  if (react && shell) lines.push("import * as React from 'react'")
  lines.push(
    '',
    'type IsAny<T> = 0 extends 1 & T ? true : false',
    'type AnyExports<M> = { [K in keyof M]: IsAny<M[K]> extends true ? K : never }[keyof M]',
    `export const noAnyExports: [${entries.map(({ id }) => `AnyExports<typeof ${id}>`).join(' | ')}] extends [never] ? true : false = true`,
  )
  if (root && shell) {
    lines.push(`export const terminal = new ${root}.DocsTerminal({ backend: ${shell}.createShellBackend() })`)
  }
  if (react && shell) {
    lines.push(
      `export const element: React.ReactElement = React.createElement(${react}.DocsTerminal, { backend: ${shell}.createShellBackend() })`,
      `export const componentIsTyped: IsAny<typeof ${react}.DocsTerminal> = false`,
      `export const handleIsTyped: IsAny<${react}.DocsTerminalHandle> = false`,
    )
  }
  return `${lines.join('\n')}\n`
}

export function checkedBy(mode, entries, usages, unresolved = {}) {
  const dropped = mode === 'node10' ? entries.filter((entry) => entry.name in unresolved) : []
  return {
    entries: entries.filter((entry) => !dropped.includes(entry)),
    usages: usages.filter((name) => !dropped.some((entry) => name === `${entry.name}.ts`)),
    dropped: dropped.map((entry) => ({ name: entry.name, peer: NEEDS_PACKAGE_EXPORTS[entry.name], error: unresolved[entry.name] })),
  }
}

export const droppedNote = (dropped) =>
  dropped.length === 0
    ? ''
    : `, not checked: ${dropped.map(({ name, peer, error }) => `${name} (the typings of ${peer} do not resolve under node10: ${error})`).join('; ')}`

async function unresolvedUnderNode10(dir, tsc, entries) {
  const unresolved = {}
  for (const { name } of entries) {
    const peer = NEEDS_PACKAGE_EXPORTS[name]
    if (!peer) continue
    const file = `peer-${name}.ts`
    writeFileSync(join(dir, file), `import type * as peer from '${peer}'\nexport type Peer = typeof peer\n`)
    const config = {
      compilerOptions: { ...RESOLUTIONS.node10, target: 'es2022', lib: ['es2022', 'dom'], types: [], strict: true, skipLibCheck: false, noEmit: true },
      files: [file],
    }
    writeFileSync(join(dir, `tsconfig.peer-${name}.json`), `${JSON.stringify(config, null, 2)}\n`)
    const result = await run(process.execPath, [tsc, '-p', `tsconfig.peer-${name}.json`], dir)
    if (!result.ok) unresolved[name] = firstError(result.stdout + result.stderr)
  }
  return unresolved
}

async function checkTypes(dir, consumer, entries, wanted = () => true) {
  const usages = usageFiles().filter(wanted)
  mkdirSync(join(dir, 'usage'))
  for (const name of usages) copyFileSync(join(USAGE_DIR, name), join(dir, 'usage', name))
  const tsc = join(dir, 'node_modules/typescript/bin/tsc')
  const found = (await run(process.execPath, [tsc, '--version'], dir)).stdout.trim()
  const ignored = ignoredUsageFiles()
  if (ignored.length > 0) progress(`not type-checked, only .ts usage files are: ${ignored.join(', ')}`)
  const unresolved = await unresolvedUnderNode10(dir, tsc, entries)
  const compile = async (mode, resolution, exact) => {
    const checked = checkedBy(mode, entries, usages, unresolved)
    const name = exact ? `${mode}.exact` : mode
    const check = `check.${name}.ts`
    writeFileSync(join(dir, check), typeCheckSource(checked.entries))
    const config = {
      compilerOptions: {
        ...resolution,
        target: 'es2022',
        lib: ['es2022', 'dom', 'dom.iterable'],
        types: [],
        strict: true,
        exactOptionalPropertyTypes: exact,
        skipLibCheck: false,
        noEmit: true,
      },
      files: [check, ...checked.usages.map((name) => `usage/${name}`)],
    }
    writeFileSync(join(dir, `tsconfig.${name}.json`), `${JSON.stringify(config, null, 2)}\n`)
    const result = await run(process.execPath, [tsc, '-p', `tsconfig.${name}.json`], dir)
    const errors = result.stdout.split('\n').filter((line) => line.includes('error TS'))
    const detail = result.ok ? `${usageSummary(found, checked.usages, ignored)}${droppedNote(checked.dropped)}` : `${errors.length} errors, first: ${firstError(result.stdout + result.stderr)}`
    record(`tsc --noEmit moduleResolution=${mode}${exact ? ' exactOptionalPropertyTypes' : ''}`, consumer, result.ok, detail)
  }
  for (const [mode, resolution] of Object.entries(RESOLUTIONS)) await compile(mode, resolution, false)
  await compile('nodenext', RESOLUTIONS.nodenext, true)
}

async function probe(dist, temp, manifest) {
  const entries = entryPoints(manifest)
  checkPrepack(manifest)
  progress('staging the package (prepack README sync included)')
  const staged = stage(temp, dist)
  progress('packing')
  const { tarball, files } = await pack(staged, temp)
  checkTarball(files, staged)
  const withoutPeers = entries.filter((entry) => !NEEDS_PEERS.has(entry.name))
  const consumerA = await install(temp, 'A', [tarball], 'tarball only')
  if (consumerA) {
    checkFootprint(consumerA, 'A')
    await checkImports(consumerA, 'A', withoutPeers)
  }
  const solid1Usage = (name) => SOLID_1_ENTRIES.has(name.replace(/\.ts$/, ''))
  const consumerB = await install(
    temp,
    'B',
    [tarball, ...PEERS, ...TOOLS],
    `tarball + ${PEERS.join(', ')} + ${TOOLS.join(', ')}`,
  )
  if (consumerB) {
    const entriesB = entries.filter(({ name }) => !SOLID_1_ENTRIES.has(name))
    await checkImports(consumerB, 'B', entriesB)
    await checkUsageImports(consumerB, 'B', (name) => !solid1Usage(name))
    if (entriesB.some((entry) => entry.name === 'react')) checkUseClient(consumerB, 'B')
    await checkTypes(consumerB, 'B', entriesB, (name) => !solid1Usage(name))
  }
  const entriesC = entries.filter(({ name }) => SOLID_1_TYPE_ENTRIES.has(name))
  if (entriesC.some(({ name }) => SOLID_1_ENTRIES.has(name))) {
    const consumerC = await install(
      temp,
      'C',
      [tarball, SOLID_1_PEER, TOOLS[0]],
      `tarball + ${SOLID_1_PEER} + ${TOOLS[0]}`,
    )
    if (consumerC) {
      await checkImports(consumerC, 'C', entriesC.filter(({ name }) => SOLID_1_ENTRIES.has(name)))
      await checkUsageImports(consumerC, 'C', solid1Usage)
      await checkTypes(consumerC, 'C', entriesC, solid1Usage)
    }
  }
}

function printTable() {
  const header = ['check', 'consumer', 'result', 'detail']
  const rows = results.map((row) => [row.check, row.consumer, row.ok ? 'PASS' : 'FAIL', row.detail])
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column].length)))
  const format = (row) =>
    row
      .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column])))
      .join('  ')
      .trimEnd()
  console.log(format(header))
  console.log(format(widths.map((width) => '-'.repeat(width))))
  for (const row of rows) console.log(format(row))
  const failed = results.filter((row) => !row.ok).length
  console.log(`\n${results.length - failed} passed, ${failed} failed`)
}

async function main(argv) {
  const { dist } = parseArguments(argv)
  const manifest = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'))
  const temp = mkdtempSync(join(tmpdir(), 'docsterm-probe-'))
  process.once('SIGINT', interrupt).once('SIGTERM', interrupt)
  try {
    await probe(dist, temp, manifest)
  } catch (error) {
    if (!(error instanceof Interrupted)) {
      record('stage and pack', '-', false, error instanceof Error ? error.message : String(error))
    }
  } finally {
    process.off('SIGINT', interrupt).off('SIGTERM', interrupt)
    rmSync(temp, { recursive: true, force: true })
  }
  if (stopSignal) {
    console.error(`pack-probe: interrupted by ${stopSignal}`)
    return SIGNAL_EXIT_CODES[stopSignal]
  }
  console.log(`docsterm pack probe: dist ${displayPath(dist)}`)
  console.log(`A = tarball only, B = tarball + ${PEERS.join(', ')} + ${TOOLS.join(', ')}, C = tarball + ${SOLID_1_PEER} + ${TOOLS[0]}\n`)
  printTable()
  return results.every((row) => row.ok) ? 0 : 1
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    console.error(`pack-probe: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
