import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import linker from '@angular/compiler-cli/linker/babel'
import { transformAsync } from '@babel/core'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const compiled = join(here, 'node_modules', '.out')

const PARTIAL = /ɵɵngDeclare/
const DEDUPE = ['@angular/core', '@angular/common', '@angular/platform-browser', '@angular/compiler', 'rxjs', 'zone.js']

export const angularLinker = () => ({
  name: 'docsterm-angular-linker',
  async transform(code, id) {
    if (!PARTIAL.test(code)) return null
    const result = await transformAsync(code, {
      filename: id,
      compact: false,
      sourceMaps: false,
      configFile: false,
      babelrc: false,
      plugins: [linker],
    })
    return result?.code ? { code: result.code, map: null } : null
  },
})

export function compileApp() {
  rmSync(compiled, { recursive: true, force: true })
  const ngc = join(dirname(require.resolve('@angular/compiler-cli/package.json')), 'bundles', 'src', 'bin', 'ngc.js')
  const run = spawnSync(process.execPath, [ngc, '-p', join(here, 'tsconfig.json')], { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`ngc failed with status ${run.status ?? run.signal}`)
}

async function bundle(entry) {
  const output = await build({
    root: here,
    configFile: false,
    logLevel: 'warn',
    plugins: [angularLinker()],
    resolve: { dedupe: DEDUPE },
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: { entry: join(compiled, `${entry}.js`), formats: ['iife'], name: 'consumer', fileName: 'consumer' },
    },
  })
  const chunk = (Array.isArray(output) ? output : [output]).flatMap((result) => result.output).find((file) => file.type === 'chunk')
  if (!chunk) throw new Error(`no bundle for ${entry}`)
  return chunk.code
}

export async function bundleApps() {
  compileApp()
  return { zoneless: await bundle('zoneless'), zone: await bundle('zone') }
}
