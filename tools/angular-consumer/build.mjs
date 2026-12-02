import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformAsync } from '@babel/core'
import linker from '@angular/compiler-cli/linker/babel'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const compiled = join(here, 'node_modules', '.out')

const PARTIAL = /ɵɵngDeclare/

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

export async function bundleApp() {
  compileApp()
  const output = await build({
    root: here,
    configFile: false,
    logLevel: 'warn',
    plugins: [angularLinker()],
    resolve: { dedupe: ['@angular/core', '@angular/common', '@angular/platform-browser', '@angular/compiler', 'rxjs'] },
    build: {
      write: false,
      minify: false,
      target: 'es2022',
      lib: { entry: join(compiled, 'main.js'), formats: ['iife'], name: 'consumer', fileName: 'consumer' },
    },
  })
  const bundles = Array.isArray(output) ? output : [output]
  const chunk = bundles.flatMap((entry) => entry.output).find((file) => file.type === 'chunk')
  return chunk.code
}
