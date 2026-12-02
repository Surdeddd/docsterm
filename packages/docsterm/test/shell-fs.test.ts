import { beforeEach, describe, expect, it } from 'vitest'
import { FsError, ShellFileSystem, type FileTree } from '../src/shell/fs.js'

const codeOf = (action: () => void): string | null => {
  try {
    action()
    return null
  } catch (error) {
    return error instanceof FsError ? error.code : 'other'
  }
}

describe('seeding', () => {
  const seedError = (tree: FileTree): [string, string] | null => {
    try {
      new ShellFileSystem(tree)
      return null
    } catch (error) {
      return error instanceof FsError ? [error.code, error.path] : ['other', String(error)]
    }
  }

  it('seeding never produces a path that is both a file and a directory', () => {
    expect(seedError({ w: { 'a/b': 'y', a: 'x' } })).toEqual(['EEXIST', '/w/a'])
    expect(seedError({ w: { a: 'x', 'a/b': 'y' } })).toEqual(['EEXIST', '/w/a'])
    expect(seedError({ w: { '.': 'x' } })).toEqual(['EEXIST', '/w'])
    expect(seedError({ '': 'x' })).toEqual(['EEXIST', '/'])
    expect(seedError({ w: { 'a/b': 'y', a: { c: 'z' } } })).toBeNull()
    const fs = new ShellFileSystem({ w: { 'a/b': 'y', a: { c: 'z' } } })
    expect([fs.list('/w/a'), fs.isFile('/w/a')]).toEqual([['b', 'c'], false])
  })
})

describe('ShellFileSystem invariants', () => {
  let fs: ShellFileSystem

  beforeEach(() => {
    fs = new ShellFileSystem({
      project: {
        'README.md': '# demo\n',
        src: { 'index.ts': 'export {}\n', 'config.ts': 'export const a = 1\n' },
      },
    })
  })

  it('refuses to write into a missing directory instead of creating an orphan', () => {
    expect(codeOf(() => fs.write('/project/nodir/x.txt', 'hi'))).toBe('ENOENT')
    expect(fs.list('/project')).toEqual(['README.md', 'src'])
    expect(fs.read('/project/nodir/x.txt')).toBeNull()
  })

  it('refuses to write beneath a file', () => {
    expect(codeOf(() => fs.write('/project/README.md/x', 'hi'))).toBe('ENOTDIR')
    expect(codeOf(() => fs.write('/project/README.md/deeper/x', 'hi'))).toBe('ENOTDIR')
  })

  it('refuses to turn a directory into a file and a file into a directory', () => {
    expect(codeOf(() => fs.write('/project/src', 'clobber'))).toBe('EISDIR')
    expect(codeOf(() => fs.append('/project/src', 'clobber'))).toBe('EISDIR')
    expect(codeOf(() => fs.mkdir('/project/README.md'))).toBe('EEXIST')
    expect(fs.isFile('/project/README.md')).toBe(true)
    expect(fs.list('/project/src')).toEqual(['config.ts', 'index.ts'])
  })

  it('reports an existing directory unless recursive', () => {
    expect(codeOf(() => fs.mkdir('/project/src'))).toBe('EEXIST')
    expect(codeOf(() => fs.mkdir('/project/src', true))).toBeNull()
    expect(codeOf(() => fs.mkdir('/project/a/b'))).toBe('ENOENT')
    expect(codeOf(() => fs.mkdir('/project/a/b', true))).toBeNull()
    expect(fs.isDir('/project/a/b')).toBe(true)
  })

  it('never removes the root', () => {
    expect(codeOf(() => fs.remove('/', true))).toBe('EINVAL')
    expect(fs.list('/')).toEqual(['project'])
    expect(codeOf(() => fs.mkdir('/', true))).toBeNull()
  })

  it('removes a directory tree completely or refuses when not recursive', () => {
    expect(codeOf(() => fs.remove('/project/src'))).toBe('ENOTEMPTY')
    fs.remove('/project/src', true)
    expect(fs.exists('/project/src')).toBe(false)
    expect(fs.read('/project/src/index.ts')).toBeNull()
    expect(fs.entries().some((path) => path.startsWith('/project/src'))).toBe(false)
  })

  it('treats /dev/null as a sink and keeps /dev out of the root listing', () => {
    fs.write('/dev/null', 'swallowed')
    fs.append('/dev/null', 'swallowed')
    expect(fs.read('/dev/null')).toBe('')
    expect(fs.exists('/dev/null')).toBe(true)
    expect(fs.list('/')).toEqual(['project'])
  })

  it('keeps a listable /dev whose devices and itself refuse removal and renaming [SB-37]', () => {
    expect([fs.isDir('/dev'), fs.isDevice('/dev/stdin'), fs.isDevice('/project/README.md')]).toEqual([true, true, false])
    expect(fs.list('/dev')).toEqual(['null', 'stderr', 'stdin', 'stdout'])
    expect(codeOf(() => fs.remove('/dev/null'))).toBe('EACCES')
    expect(codeOf(() => fs.remove('/dev', true))).toBe('EACCES')
    expect(codeOf(() => fs.rename('/dev/stdin', '/project/x'))).toBe('EACCES')
    expect(codeOf(() => fs.rename('/project/README.md', '/dev/null'))).toBe('EACCES')
    expect(codeOf(() => fs.rename('/dev', '/project/d'))).toBe('EACCES')
    expect(codeOf(() => fs.mkdir('/dev'))).toBe('EEXIST')
    expect(codeOf(() => fs.mkdir('/dev/null'))).toBe('EEXIST')
    fs.write('/dev/note', 'kept')
    expect(fs.list('/')).toEqual(['dev', 'project'])
    expect(fs.list('/dev')).toEqual(['note', 'null', 'stderr', 'stdin', 'stdout'])
    fs.remove('/dev/note')
    expect([fs.list('/'), fs.isDir('/dev')]).toEqual([['project'], true])
    expect(new ShellFileSystem({ dev: { 'config.yml': 'a: 1\n' } }).list('/')).toEqual(['dev'])
  })

  it('resolving .. through a missing or regular-file component fails', () => {
    expect(fs.resolvePhysical('/project', 'src/../README.md')).toBe('/project/README.md')
    expect(fs.resolvePhysical('/project', '/project/./src/')).toBe('/project/src')
    expect(fs.resolvePhysical('/project', 'nofile')).toBe('/project/nofile')
    expect(fs.resolvePhysical('/', '..')).toBe('/')
    expect(codeOf(() => fs.resolvePhysical('/project', 'nofile/../README.md'))).toBe('ENOENT')
    expect(codeOf(() => fs.resolvePhysical('/project', 'README.md/.'))).toBe('ENOTDIR')
    expect(codeOf(() => fs.resolvePhysical('/project', 'README.md/x/..'))).toBe('ENOTDIR')
    expect(fs.resolvePhysical('/gone', './x')).toBe('/gone/x')
    expect(fs.resolvePhysical('/project/gone', '../README.md')).toBe('/project/README.md')
    expect(codeOf(() => fs.resolvePhysical('/gone', 'x/..'))).toBe('ENOENT')
    expect(codeOf(() => fs.resolvePhysical('/project', ''))).toBe('ENOENT')
  })

  it('keeps a removed working directory detached whatever later sits at its path, until it is entered again', () => {
    fs.mkdir('/project/d/e', true)
    const cwd = '/project/d/e'
    const spellings = ['.', 'x', '..', '../x', '../..', '../../x', '/project/d', '']
    expect(spellings.map((path) => fs.detached(cwd, path))).toEqual([null, null, null, null, null, null, null, null])
    fs.remove('/project/d', true)
    expect(spellings.map((path) => fs.detached(cwd, path))).toEqual(['self', 'inside', 'self', 'inside', null, null, null, null])
    fs.mkdir('/project/d/e', true)
    expect(spellings.map((path) => fs.detached(cwd, path))).toEqual(['self', 'inside', 'self', 'inside', null, null, null, null])
    fs.revive(cwd)
    expect(spellings.map((path) => fs.detached(cwd, path))).toEqual([null, null, null, null, null, null, null, null])
    fs.rename('/project/src', '/project/lib')
    expect([fs.detached('/project/src', '.'), fs.detached('/', '.')]).toEqual(['self', null])
  })

  it('renames files and whole directory trees', () => {
    fs.rename('/project/README.md', '/project/NOTES.md')
    expect(fs.read('/project/NOTES.md')).toBe('# demo\n')
    expect(fs.exists('/project/README.md')).toBe(false)
    fs.rename('/project/src', '/project/lib')
    expect(fs.list('/project/lib')).toEqual(['config.ts', 'index.ts'])
    expect(fs.read('/project/lib/index.ts')).toBe('export {}\n')
    expect(fs.exists('/project/src')).toBe(false)
    expect(codeOf(() => fs.rename('/project/lib', '/project/lib/inner'))).toBe('EINVAL')
    expect(codeOf(() => fs.rename('/project/missing', '/project/x'))).toBe('ENOENT')
  })

  it('copies files and, when recursive, directory trees', () => {
    fs.copy('/project/README.md', '/project/COPY.md')
    expect(fs.read('/project/COPY.md')).toBe('# demo\n')
    expect(codeOf(() => fs.copy('/project/src', '/project/lib'))).toBe('EISDIR')
    fs.copy('/project/src', '/project/lib', true)
    expect(fs.list('/project/lib')).toEqual(['config.ts', 'index.ts'])
    expect(fs.list('/project/src')).toEqual(['config.ts', 'index.ts'])
    expect(codeOf(() => fs.copy('/project/src', '/project/src/nested', true))).toBe('EINVAL')
  })

  it('a no-clobber recursive copy keeps existing files', () => {
    fs.mkdir('/project/lib')
    fs.write('/project/lib/index.ts', 'kept\n')
    fs.copy('/project/src', '/project/lib', true, true)
    expect(fs.read('/project/lib/index.ts')).toBe('kept\n')
    expect(fs.read('/project/lib/config.ts')).toBe('export const a = 1\n')
    fs.copy('/project/README.md', '/project/lib/index.ts', false, true)
    expect(fs.read('/project/lib/index.ts')).toBe('kept\n')
  })

  it('refuses a recursive merge that would turn a file into a directory or the reverse, changing nothing', () => {
    fs.mkdir('/project/lib')
    fs.write('/project/lib/index.ts', 'kept\n')
    fs.mkdir('/project/other')
    fs.mkdir('/project/other/index.ts')
    expect(codeOf(() => fs.copy('/project/other', '/project/lib', true))).toBe('ENOTDIR')
    expect(fs.read('/project/lib/index.ts')).toBe('kept\n')
    fs.mkdir('/project/dirs')
    fs.mkdir('/project/dirs/README.md')
    fs.mkdir('/project/files')
    fs.write('/project/files/README.md', 'a file\n')
    expect(codeOf(() => fs.copy('/project/files', '/project/dirs', true))).toBe('EISDIR')
    expect(fs.isDir('/project/dirs/README.md')).toBe(true)
    expect(fs.isFile('/project/dirs/README.md')).toBe(false)
    fs.mkdir('/project/plain')
    fs.write('/project/plain/sub', 'a file named sub\n')
    fs.mkdir('/project/tree')
    fs.mkdir('/project/tree/sub')
    fs.write('/project/tree/sub/inner.txt', 'x\n')
    expect(codeOf(() => fs.copy('/project/tree', '/project/plain', true))).toBe('ENOTDIR')
    expect(fs.isFile('/project/plain/sub')).toBe(true)
    expect(fs.isDir('/project/plain/sub')).toBe(false)
    expect(fs.read('/project/plain/sub/inner.txt')).toBeNull()
  })
})
