import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

export function compile(project, outDir) {
  const ngc = join(dirname(require.resolve('@angular/compiler-cli/package.json')), 'bundles', 'src', 'bin', 'ngc.js')
  const run = spawnSync(process.execPath, [ngc, '-p', project, '--outDir', outDir], { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`ngc failed with status ${run.status ?? run.signal}`)
}
