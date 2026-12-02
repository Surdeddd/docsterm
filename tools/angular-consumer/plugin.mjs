import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { angularLinker } from './linker.mjs'
import { compile } from './ngc.mjs'

const here = dirname(fileURLToPath(import.meta.url))

export const SINGLETONS = [
  '@angular/core',
  '@angular/common',
  '@angular/platform-browser',
  '@angular/compiler',
  'rxjs',
  'zone.js',
]

export function angularAot({ project, root, sources }) {
  let compiled = null
  const clean = () => {
    if (compiled) rmSync(compiled, { recursive: true, force: true })
    compiled = null
  }
  return [
    {
      name: 'docsterm-angular-aot',
      enforce: 'pre',
      config: () => ({ resolve: { dedupe: SINGLETONS } }),
      buildStart() {
        clean()
        compiled = mkdtempSync(join(here, 'node_modules', '.out-'))
        compile(project, compiled)
      },
      load(id) {
        const file = id.split('?')[0] ?? id
        if (!compiled || !file.endsWith('.ts') || !file.startsWith(sources + sep)) return null
        const output = join(compiled, relative(root, file).replace(/\.ts$/, '.js'))
        return { code: readFileSync(output, 'utf8'), map: null }
      },
      closeBundle: clean,
    },
    angularLinker(),
  ]
}
