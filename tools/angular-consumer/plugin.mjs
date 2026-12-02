import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { angularLinker } from './linker.mjs'
import { compile } from './ngc.mjs'

export const SINGLETONS = [
  '@angular/core',
  '@angular/common',
  '@angular/platform-browser',
  '@angular/compiler',
  'rxjs',
  'zone.js',
]

export function angularAot({ project, outDir, sources, compiled }) {
  return [
    {
      name: 'docsterm-angular-aot',
      enforce: 'pre',
      config: () => ({ resolve: { dedupe: SINGLETONS } }),
      buildStart() {
        compile(project, outDir)
      },
      load(id) {
        const file = id.split('?')[0] ?? id
        if (!file.endsWith('.ts') || !file.startsWith(sources + sep)) return null
        const output = join(compiled, relative(sources, file).replace(/\.ts$/, '.js'))
        return { code: readFileSync(output, 'utf8'), map: null }
      },
    },
    angularLinker(),
  ]
}
