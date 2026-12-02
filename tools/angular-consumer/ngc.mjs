import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

export function compile(project, outDir) {
  rmSync(outDir, { recursive: true, force: true })
  const ngc = join(dirname(require.resolve('@angular/compiler-cli/package.json')), 'bundles', 'src', 'bin', 'ngc.js')
  const run = spawnSync(process.execPath, [ngc, '-p', project], { stdio: 'inherit' })
  if (run.status !== 0) throw new Error(`ngc failed with status ${run.status ?? run.signal}`)
}
