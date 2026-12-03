import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

export function buildAngularEntry(target) {
  const scratch = mkdtempSync(join(here, 'node_modules', '.out-'))
  try {
    const ngc = join(dirname(require.resolve('@angular/compiler-cli/package.json')), 'bundles', 'src', 'bin', 'ngc.js')
    const run = spawnSync(process.execPath, [ngc, '-p', join(here, 'tsconfig.json'), '--outDir', scratch], { stdio: 'inherit' })
    if (run.status !== 0) throw new Error(`ngc failed with status ${run.status ?? run.signal}`)
    const compiled = join(scratch, 'angular')
    if (!existsSync(compiled) || readdirSync(compiled).length === 0) throw new Error(`ngc wrote nothing to ${compiled}`)
    rmSync(target, { recursive: true, force: true })
    mkdirSync(dirname(target), { recursive: true })
    cpSync(compiled, target, { recursive: true })
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2]
  if (!target) throw new Error('usage: node build.mjs <output directory>')
  buildAngularEntry(resolve(target))
}
