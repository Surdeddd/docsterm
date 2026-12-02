import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'

const USAGE = 'copy-assets: usage: copy-assets <from> <to> <extension>...'

function filesUnder(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
}

export function copyAssets(from, to, extensions) {
  const copied = filesUnder(from)
    .filter((file) => extensions.includes(extname(file)))
    .sort()
  for (const file of copied) {
    mkdirSync(dirname(join(to, file)), { recursive: true })
    copyFileSync(join(from, file), join(to, file))
  }
  return copied.map((file) => file.split(sep).join('/'))
}

if (import.meta.main) {
  const [from, to, ...extensions] = process.argv.slice(2)
  if (!from || !to || extensions.length === 0) {
    console.error(USAGE)
    process.exitCode = 1
  } else {
    copyAssets(resolve(from), resolve(to), extensions)
  }
}
