import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { angularLinker } from './linker.mjs'
import { compile } from './ngc.mjs'
import { SINGLETONS } from './plugin.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const compiled = join(here, 'node_modules', '.out')

async function bundle(entry) {
  const output = await build({
    root: here,
    configFile: false,
    logLevel: 'warn',
    plugins: [angularLinker()],
    resolve: { dedupe: SINGLETONS },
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
  compile(join(here, 'tsconfig.json'), compiled)
  return { zoneless: await bundle('zoneless'), zone: await bundle('zone') }
}
