import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { getMessages } from '../src/messages.js'
import { builtins } from '../src/shell/builtins.js'
import { standardStream, type CommandContext, type ShellCommand } from '../src/shell/context.js'
import { createShellBackend } from '../src/shell/index.js'
import { ShellFileSystem, normalizePath } from '../src/shell/fs.js'
import {
  ShellSyntaxError,
  UnsupportedSyntaxError,
  compilePattern,
  isComplete,
  parse,
  tokenize,
  type Part,
  type Quoting,
  type Token,
} from '../src/shell/parse.js'
import type { Backend, BackendRunResult, RunContext, RunOutcome } from '../src/types.js'

const files = {
  'README.md': 'docsterm\nembeddable terminal\n',
  'data.csv': 'name,region\nalpha,eu\nbeta,us\ngamma,eu\n',
  src: { 'index.ts': 'export const answer = 42\n', 'util.ts': 'export const noop = () => {}\n' },
}

let shell: Backend

beforeEach(() => {
  shell = createShellBackend({ files, cwd: '/', env: { PROJECT: 'orbit' }, colors: false })
})

const run = async (line: string) => plain(shell.run(line))
const plain = async (outcome: Promise<RunOutcome>): Promise<BackendRunResult> => {
  const result = await outcome
  if ('onKey' in result) throw new Error('expected a plain result, got an interactive session')
  return result
}

const literal = (value: string, quoting: Quoting = 'none'): Part => ({ type: 'literal', value, quoting })
const label = (token: Token): string => {
  if (token.type === 'word') return token.word.text
  if (token.type === 'operator') return token.value
  return `${token.fd ?? ''}${token.operator}`
}

const builtinNames = [...new Set([...Object.keys(builtins), 'clear', 'help', 'less', 'more'])].sort()

describe('standardStream', () => {
  it('names the descriptor behind /dev/stdin, /dev/stdout, /dev/stderr and /dev/fd/N', () => {
    const streams = ['/dev/stdin', '/dev/stdout', '/dev/stderr', '/dev/fd/0', '/dev/fd/2', '/dev/fd/12']
    const others = ['/dev/fd/', '/dev/fd/x', '/dev/null', 'dev/stdin']
    expect(streams.map(standardStream)).toEqual([0, 1, 2, 0, 2, 12])
    expect(others.map(standardStream)).toEqual([null, null, null, null])
  })
})

describe('normalizePath', () => {
  it('collapses dots and duplicate slashes', () => {
    expect(normalizePath('/a/b/../c')).toBe('/a/c')
    expect(normalizePath('a//b/./c/')).toBe('/a/b/c')
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('/a/../..')).toBe('/')
  })
})

describe('ShellFileSystem', () => {
  it('seeds nested trees and lists direct children only', () => {
    const fs = new ShellFileSystem(files)
    expect(fs.list('/')).toEqual(['README.md', 'data.csv', 'src'])
    expect(fs.list('/src')).toEqual(['index.ts', 'util.ts'])
    expect(fs.isDir('/src')).toBe(true)
    expect(fs.isFile('/src/index.ts')).toBe(true)
  })

  it('refuses to delete a non-empty directory without recursion', () => {
    const fs = new ShellFileSystem(files)
    expect(() => fs.remove('/src')).toThrow('not empty')
    fs.remove('/src', true)
    expect(fs.exists('/src')).toBe(false)
  })
})

describe('tokenize', () => {
  it('keeps quoted strings whole and records how each part was quoted', () => {
    expect(tokenize('echo "hello world"')).toEqual([
      { type: 'word', word: { text: 'echo', parts: [literal('echo')] } },
      { type: 'word', word: { text: '"hello world"', parts: [literal('hello world', 'double')] } },
    ])
    expect(tokenize(`a"b"'c'\\d`)).toEqual([
      {
        type: 'word',
        word: {
          text: `a"b"'c'\\d`,
          parts: [literal('a'), literal('b', 'double'), literal('c', 'single'), literal('d', 'escaped')],
        },
      },
    ])
  })

  it('splits operators without spaces', () => {
    expect(tokenize('a|b').map(label)).toEqual(['a', '|', 'b'])
    expect(tokenize('a>>b').map(label)).toEqual(['a', '>>', 'b'])
    expect(tokenize('a;b&&c||d').map(label)).toEqual(['a', ';', 'b', '&&', 'c', '||', 'd'])
  })

  it('reads file descriptor redirects', () => {
    expect(tokenize('cmd 2>/dev/null 2>&1 &>f &>>g >&2 a2>x').map(label)).toEqual([
      'cmd',
      '2>',
      '/dev/null',
      '2>&',
      '1',
      '&>',
      'f',
      '&>>',
      'g',
      '>&',
      '2',
      'a2',
      '>',
      'x',
    ])
  })

  it('turns newlines into separators and drops comments', () => {
    expect(tokenize('echo a # note | ignored\necho b#c').map(label)).toEqual(['echo', 'a', '\n', 'echo', 'b#c'])
    expect(tokenize('echo a \\\nb').map(label)).toEqual(['echo', 'a', 'b'])
  })

  it('parses parameters and command substitutions into parts', () => {
    const [, plainParam, quotedParam, operator, substitution] = tokenize('echo $X "$Y" ${Z:-z} $(pwd)')
    expect(plainParam).toEqual({ type: 'word', word: { text: '$X', parts: [{ type: 'param', name: 'X', quoted: false }] } })
    expect(quotedParam).toEqual({
      type: 'word',
      word: { text: '"$Y"', parts: [{ type: 'param', name: 'Y', quoted: true }] },
    })
    expect(operator).toEqual({
      type: 'word',
      word: {
        text: '${Z:-z}',
        parts: [{ type: 'param', name: 'Z', operator: ':-', word: { text: 'z', parts: [literal('z')] }, quoted: false }],
      },
    })
    expect(substitution?.type === 'word' && substitution.word.parts[0]?.type).toBe('subst')
  })

  it('rejects unbalanced quotes as incomplete input', () => {
    expect(() => tokenize('echo "oops')).toThrow(ShellSyntaxError)
    let caught: unknown
    try {
      tokenize("echo 'oops")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ShellSyntaxError)
    expect((caught as ShellSyntaxError).incomplete).toBe(true)
  })
})

describe('parse', () => {
  it('builds pipelines and records redirects', () => {
    const [item] = parse('cat a.txt | grep x > out.txt')
    expect(item?.first.commands).toHaveLength(2)
    expect(item?.first.commands[1]?.redirects).toEqual([
      { fd: 1, mode: 'write', target: { text: 'out.txt', parts: [literal('out.txt')] } },
    ])
  })

  it('tracks conditional operators between pipelines', () => {
    const [item] = parse('false && echo yes || echo no')
    expect(item?.rest.map((link) => link.operator)).toEqual(['&&', '||'])
  })

  it('separates leading assignments from the command words', () => {
    const [item] = parse('A=1 B+="x y" env A=2')
    const command = item?.first.commands[0]
    expect(command?.assignments.map(({ name, append, value }) => [name, append, value.text])).toEqual([
      ['A', false, '1'],
      ['B', true, '"x y"'],
    ])
    expect(command?.words.map((word) => word.text)).toEqual(['env', 'A=2'])
  })

  it('expands &> and |& into explicit descriptor copies', () => {
    const [item] = parse('a &> log |& b')
    expect(item?.first.commands[0]?.redirects).toEqual([
      { fd: 1, mode: 'write', target: { text: 'log', parts: [literal('log')] } },
      { fd: 2, mode: 'dup', target: 1 },
      { fd: 2, mode: 'dup', target: 1 },
    ])
  })

  it('keeps the word of >& for run time unless it is a plain number, a dash or a file for both streams', () => {
    const redirects = (source: string) => parse(source)[0]?.first.commands[0]?.redirects
    expect(redirects('echo >&$FD')).toEqual([
      { fd: 1, mode: 'dup', target: { text: '$FD', parts: [{ type: 'param', name: 'FD', quoted: false }] } },
    ])
    expect(redirects('echo 2>&file')).toEqual([{ fd: 2, mode: 'dup', target: { text: 'file', parts: [literal('file')] } }])
    expect(redirects('echo >&"2"')).toEqual([{ fd: 1, mode: 'dup', target: { text: '"2"', parts: [literal('2', 'double')] } }])
    expect(redirects('echo >&2 3>&-')).toEqual([
      { fd: 1, mode: 'dup', target: 2 },
      { fd: 3, mode: 'dup', target: 'close' },
    ])
    expect(redirects('echo >&both.log')).toEqual([
      { fd: 1, mode: 'write', target: { text: 'both.log', parts: [literal('both.log')] } },
      { fd: 2, mode: 'dup', target: 1 },
    ])
  })

  it('names unsupported constructs through the message catalog', () => {
    const caught = (source: string): UnsupportedSyntaxError => {
      try {
        parse(source)
      } catch (error) {
        if (error instanceof UnsupportedSyntaxError) return error
        throw error
      }
      throw new Error(`${source}: parsed`)
    }
    const functions = caught('f() { echo hi; }')
    expect(functions.message).toBe('unsupported syntax: functions')
    expect(functions.localized(getMessages('ru'))).toBe('неподдерживаемый синтаксис: функции')
    expect(caught('sleep 1 &').localized(getMessages('en'))).toBe('unsupported syntax: background jobs (&)')
    expect(caught('while true; do :; done').localized(getMessages('ru'))).toBe('неподдерживаемый синтаксис: циклы (while)')
  })

  it.each(['echo $(ls |)', 'echo $(true &&)', 'echo "$(ls |)"', 'echo ${X:-$(ls |)}', 'echo `echo $(ls |)`', 'echo $(ls |\n)'])(
    'rejects %j at the closing paren as a complete line',
    (source) => {
      let caught: unknown
      try {
        parse(source)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ShellSyntaxError)
      const { message, incomplete } = caught as ShellSyntaxError
      expect({ message, incomplete }).toEqual({ message: "syntax error near unexpected token ')'", incomplete: false })
    },
  )
})

describe('bracket expressions', () => {
  const subjects = ['a', 'b', 'c', 'd', 'x', 'z', 'A', 'Z', '1', '-', '!', ']', '[', ':', 'q']
  const except = (...missing: string[]): string[] => subjects.filter((subject) => !missing.includes(subject))

  it.each([
    ['[z-a]', []],
    ['[!z-a]', subjects],
    ['[a-cz-x]', ['a', 'b', 'c']],
    ['[z-ab]', ['b']],
    ['[bx--]', ['b']],
    ['[!a-cz-x]', except('a', 'b', 'c')],
    ['[!]-!]', subjects],
    ['[!z-a[:digit:]]', except('1')],
    ['[a-b-c]', ['a', 'b', 'c', '-']],
    ['[a-b--z]', except('!')],
    ['[[:alpha:]-z]', []],
    ['[[:upper:]-a]', []],
    ['[a-[:digit:]]', []],
    ['[x[:alpha:]-z]', ['x']],
    ['[!x[:alpha:]-z]', []],
    ['[-[:alpha:]-z1]', ['-']],
    ['[!z-a[:alpha:]-z]', []],
    ['[ab[:digit:]-z]', ['a', 'b']],
    ['[z-[:alpha:]q]', []],
    ['[!a-[:digit:]]', []],
    ['[qz-[:alpha:]x]', ['q']],
    ['[1-[:alpha:]q]', []],
    ['[[:digit:]z-[:alpha:]q]', ['1']],
    ['[!qz-[:alpha:]]', []],
  ])('%s matches the single characters dash matches', (pattern, expected) => {
    const matches = compilePattern([...pattern].map((char) => ({ char, active: true })))
    expect(subjects.filter((subject) => matches([subject]))).toEqual(expected)
  })
})

describe('shell backend basics', () => {
  it('reports the working directory and navigates', async () => {
    expect(await run('pwd')).toEqual({ output: '/', exitCode: 0 })
    expect(await run('cd src')).toEqual({ output: '', exitCode: 0 })
    expect(await run('pwd')).toEqual({ output: '/src', exitCode: 0 })
    expect(shell.prompt).toBe('/src $ ')
    expect(await run('cd ..')).toEqual({ output: '', exitCode: 0 })
    expect(await run('pwd')).toEqual({ output: '/', exitCode: 0 })
  })

  it('fails cd into a missing directory with exit 1', async () => {
    const result = await run('cd nowhere')
    expect(result.exitCode).toBe(1)
    expect(result.output).toContain('nowhere')
  })

  it('lists files and reads them', async () => {
    expect((await run('ls')).output).toBe('data.csv  README.md  src')
    expect((await run('cat README.md')).output).toBe('docsterm\nembeddable terminal')
  })

  it('returns 127 for an unknown command', async () => {
    expect(await run('teleport now')).toEqual({
      output: 'teleport: command not found',
      exitCode: 127,
    })
  })

  it('reports a missing file through cat with exit 1', async () => {
    const result = await run('cat nope.txt')
    expect(result.exitCode).toBe(1)
    expect(result.output).toContain('nope.txt')
  })

  it('keeps the exit status between lines', async () => {
    await run('false')
    expect(await run('echo $?')).toEqual({ output: '1', exitCode: 0 })
    await run('nope')
    expect(await run('echo $?')).toEqual({ output: '127', exitCode: 0 })
  })

  it('normalizes the starting directory', async () => {
    const trailing = createShellBackend({ files, cwd: '/src/' })
    expect(trailing.prompt).toBe('/src $ ')
    expect(await plain(trailing.run('pwd'))).toEqual({ output: '/src', exitCode: 0 })
    const relative = createShellBackend({ files, cwd: 'src' })
    expect(relative.prompt).toBe('/src $ ')
    expect(await plain(relative.run('echo $PWD'))).toEqual({ output: '/src', exitCode: 0 })
  })
})

describe('shell pipelines and redirects', () => {
  it('pipes output between commands', async () => {
    expect((await run('cat data.csv | grep eu | wc -l')).output.trim()).toBe('2')
  })

  it('writes and appends to files', async () => {
    await run('echo first > notes.txt')
    await run('echo second >> notes.txt')
    expect((await run('cat notes.txt')).output).toBe('first\nsecond')
  })

  it('reads stdin from a file redirect', async () => {
    expect((await run('grep alpha < data.csv')).output).toBe('alpha,eu')
  })

  it('honours && and || by exit code', async () => {
    expect((await run('true && echo reached')).output).toBe('reached')
    expect((await run('false && echo skipped')).output).toBe('')
    expect((await run('false || echo fallback')).output).toBe('fallback')
    expect((await run('true || echo skipped')).output).toBe('')
  })

  it('runs sequences separated by semicolons', async () => {
    expect((await run('echo one; echo two')).output).toBe('one\ntwo')
  })

  it('runs every command of a multi-line suggestion', async () => {
    expect(await run('cd src\npwd')).toEqual({ output: '/src', exitCode: 0 })
    expect(await run('echo one\necho two')).toEqual({ output: 'one\ntwo', exitCode: 0 })
  })
})

describe('shell expansion', () => {
  it('expands environment variables inside double quotes but not single quotes', async () => {
    expect((await run('echo $PROJECT')).output).toBe('orbit')
    expect((await run('echo "${PROJECT}-cli"')).output).toBe('orbit-cli')
    expect((await run("echo '${PROJECT}-cli'")).output).toBe('${PROJECT}-cli')
    expect((await run('echo ${PROJECT}-cli')).output).toBe('orbit-cli')
  })

  it('expands every glob match', async () => {
    expect((await run('echo src/*.ts')).output).toBe('src/index.ts src/util.ts')
    expect((await run('echo *.md')).output).toBe('README.md')
  })

  it('picks up variables set with export', async () => {
    await run('export GREETING=hi')
    expect((await run('echo $GREETING')).output).toBe('hi')
  })
})

describe('shell file manipulation', () => {
  it('creates, copies, moves and removes files', async () => {
    await run('mkdir -p build/out')
    await run('echo hello > build/out/a.txt')
    expect((await run('cat build/out/a.txt')).output).toBe('hello')
    await run('cp build/out/a.txt build/out/b.txt')
    expect((await run('ls build/out')).output).toBe('a.txt  b.txt')
    await run('mv build/out/b.txt build/out/c.txt')
    expect((await run('ls build/out')).output).toBe('a.txt  c.txt')
    await run('rm -r build')
    expect((await run('echo *')).output).toBe('data.csv README.md src')
  })

  it('refuses to remove a directory without -r', async () => {
    const result = await run('rm src')
    expect(result.exitCode).toBe(1)
    expect((await run('echo src/*')).output).toBe('src/index.ts src/util.ts')
  })

  it('slices files with head and tail', async () => {
    expect((await run('head -n 1 data.csv')).output).toBe('name,region')
    expect((await run('tail -n 1 data.csv')).output).toBe('gamma,eu')
  })

  it('sorts and dedupes piped text', async () => {
    await run('echo b > list.txt')
    await run('echo a >> list.txt')
    await run('echo a >> list.txt')
    expect((await run('cat list.txt | sort | uniq')).output).toBe('a\nb')
  })

  it('finds files by a quoted name pattern', async () => {
    expect((await run('find / -name "*.ts"')).output.split('\n').sort()).toEqual(['/src/index.ts', '/src/util.ts'])
  })
})

describe('redirects in a removed working directory', () => {
  type Kind = 'gone' | 'inside' | 'live' | 'new'
  const MODES: Record<string, { setup: string; spellings: Record<string, [Kind, string?]> }> = {
    removed: {
      setup: 'mkdir -p /w/d; cd /w/d; rm -r /w/d',
      spellings: { '.': ['gone'], './': ['gone'], './.': ['gone'], './x': ['inside'], x: ['inside'], '..': ['live'], '../x': ['new', '/w/x'] },
    },
    'file in its place': {
      setup: 'mkdir -p /w/d; cd /w/d; rm -r /w/d; echo kept > /w/d',
      spellings: { '.': ['gone'], x: ['inside'] },
    },
    'directory in its place': {
      setup: 'mkdir -p /w/d; cd /w/d; rm -r /w/d; mkdir /w/d',
      spellings: { '.': ['gone'], x: ['inside'] },
    },
    'removed parent': {
      setup: 'mkdir -p /w/d/e; cd /w/d/e; rm -r /w/d',
      spellings: { '..': ['gone'], '../x': ['inside'], './../.': ['gone'], '../../x': ['new', '/w/x'] },
    },
    ordinary: { setup: 'mkdir -p /w/d/e; cd /w/d/e', spellings: { '.': ['live'], x: ['new', '/w/d/e/x'], '..': ['live'] } },
    root: { setup: 'cd /', spellings: { '.': ['live'], '..': ['live'], x: ['new', '/x'] } },
  }
  const rows = Object.entries(MODES).flatMap(([mode, { setup, spellings }]) =>
    Object.entries(spellings).flatMap(([spelling, [kind, target = '']]) =>
      ['>', '>>'].map((operator): [string, string, string, Kind, string, string] => [
        mode,
        setup,
        `echo hi ${operator} ${spelling}`,
        kind,
        spelling,
        target,
      ]),
    ),
  )

  it.each(rows)('%s: %s; %s', async (_mode, setup, line, kind, spelling, target) => {
    let fs: ShellFileSystem | undefined
    const shell = createShellBackend({
      files: { w: {} },
      cwd: '/w',
      commands: {
        grab: (ctx) => {
          fs = ctx.fs
          return ''
        },
      },
    })
    await shell.run(`grab; ${setup}`)
    const tree = (): string[] =>
      (fs as ShellFileSystem)
        .entries()
        .map((path) => `${path}=${(fs as ShellFileSystem).read(path)}`)
        .sort()
    const before = tree()
    const result = await plain(shell.run(line))
    const after = tree()
    const reason = kind === 'inside' ? 'No such file or directory' : 'Is a directory'
    expect({ result, after }).toEqual(
      kind === 'new'
        ? { result: { output: '', exitCode: 0 }, after: [...before, `${target}=hi\n`].sort() }
        : { result: { output: `docsterm: ${spelling}: ${reason}`, exitCode: 1 }, after: before },
    )
  })
})

describe('custom commands', () => {
  it('receives argv, stdin, cwd and the filesystem', async () => {
    const seen: string[][] = []
    const custom = createShellBackend({
      files,
      commands: {
        orbit: (ctx) => {
          seen.push(ctx.argv)
          if (ctx.argv[1] === 'deploy') {
            ctx.fs.write(ctx.fs.resolve(ctx.cwd, 'orbit.lock'), 'deployed')
            return 'Deployed to https://demo.orbit.app\n'
          }
          return { stderr: `orbit: unknown command ${ctx.argv[1] ?? ''}\n`, exitCode: 2 }
        },
      },
    })
    expect(await plain(custom.run('orbit deploy'))).toEqual({ output: 'Deployed to https://demo.orbit.app', exitCode: 0 })
    expect(seen[0]).toEqual(['orbit', 'deploy'])
    expect((await plain(custom.run('cat orbit.lock'))).output).toBe('deployed')
    expect(await plain(custom.run('orbit fly'))).toEqual({ output: 'orbit: unknown command fly', exitCode: 2 })
  })

  it('supports async commands and piping into them', async () => {
    const custom = createShellBackend({
      commands: {
        upper: async (ctx) => ({ stdout: ctx.stdin.toUpperCase() }),
      },
    })
    expect((await plain(custom.run('echo hello | upper'))).output).toBe('HELLO')
  })

  it('turns a thrown error into a non-zero exit code', async () => {
    const custom = createShellBackend({
      commands: {
        boom: () => {
          throw new Error('exploded')
        },
      },
    })
    expect(await plain(custom.run('boom'))).toEqual({ output: 'boom: exploded', exitCode: 1 })
  })

  it('treats any non-result return value as success', async () => {
    const custom = createShellBackend({
      commands: {
        nothing: (() => undefined) as never,
        number: (() => 42) as never,
      },
    })
    expect(await plain(custom.run('echo ok; nothing; number; echo after'))).toEqual({ output: 'ok\nafter', exitCode: 0 })
  })

  it('lists the page commands in ctx.customCommands, so env runs a page help', async () => {
    let names: readonly string[] | undefined
    const custom = createShellBackend({
      commands: {
        help: () => 'page help\n',
        probe: (ctx) => {
          names = ctx.customCommands
          return ''
        },
      },
    })
    expect(await plain(custom.run('probe; env help; env cd /; echo $?'))).toEqual({
      output: "page help\nenv: 'cd': No such file or directory\n127",
      exitCode: 0,
    })
    expect(names).toEqual(['help', 'probe'])
  })
})

describe('ctx.exec', () => {
  const runContext = () => {
    const written: string[] = []
    const aborter = new AbortController()
    const context: RunContext = { write: (text) => written.push(text), signal: aborter.signal, columns: 80, rows: 24 }
    return { written, aborter, context }
  }
  const cancelled: string[] = []
  const commands: Record<string, ShellCommand> = {
    run: async (ctx) => {
      const status = await ctx.exec?.(ctx.argv.slice(1))
      ctx.write?.(`[${status}]\n`)
      return { exitCode: status ?? 0 }
    },
    runwith: async (ctx) => {
      const status = await ctx.exec?.(ctx.argv.slice(1), { env: { ...ctx.env, GREETING: 'hi' }, stdin: 'data' })
      return `[${status}]\n`
    },
    seeit: (ctx) => `${ctx.env.GREETING ?? 'unset'}:${ctx.stdin}:${ctx.cwd}\n`,
    prog: () => ({
      onKey: () => {},
      cancel: () => {
        cancelled.push('prog')
      },
      done: new Promise(() => {}),
    }),
    block: (ctx) =>
      new Promise((resolve) => {
        ctx.signal?.addEventListener('abort', () => resolve({ stdout: 'too late\n' }))
      }),
  }
  const execShell = () => createShellBackend({ files, cwd: '/src', env: { HOME: '/' }, colors: false, commands })

  it('runs a builtin or custom command with the caller streams and resolves to its status', async () => {
    const custom = execShell()
    const outputs: Array<[string, BackendRunResult]> = []
    for (const line of [
      'run echo hi',
      'run false',
      'run nope x',
      "run echo '$HOME' '*'",
      'run echo hi | wc -l',
      'run less index.ts | wc -l',
      'run echo saved > out.txt; cat out.txt',
      'run cat missing 2>/dev/null',
      'echo piped | run seeit',
      'GREETING=prefix run seeit',
      'echo piped | runwith seeit',
    ]) {
      outputs.push([line, await plain(custom.run(line))])
    }
    expect(outputs).toEqual([
      ['run echo hi', { output: 'hi\n[0]', exitCode: 0 }],
      ['run false', { output: '[1]', exitCode: 1 }],
      ['run nope x', { output: 'nope: command not found\n[127]', exitCode: 127 }],
      ["run echo '$HOME' '*'", { output: '$HOME *\n[0]', exitCode: 0 }],
      ['run echo hi | wc -l', { output: '2', exitCode: 0 }],
      ['run less index.ts | wc -l', { output: '2', exitCode: 0 }],
      ['run echo saved > out.txt; cat out.txt', { output: 'saved\n[0]', exitCode: 0 }],
      ['run cat missing 2>/dev/null', { output: '[1]', exitCode: 1 }],
      ['echo piped | run seeit', { output: 'unset::/src\n[0]', exitCode: 0 }],
      ['GREETING=prefix run seeit', { output: 'prefix::/src\n[0]', exitCode: 0 }],
      ['echo piped | runwith seeit', { output: 'hi:data:/src\n[0]', exitCode: 0 }],
    ])
  })

  it('lets a command and the commands it runs see the directory that setCwd sets', async () => {
    const show = (ctx: CommandContext): string => `PWD=${ctx.env.PWD} OLDPWD=${ctx.env.OLDPWD}\n`
    const custom = createShellBackend({
      files,
      cwd: '/',
      env: { HOME: '/' },
      colors: false,
      commands: {
        go: (ctx) => {
          ctx.setCwd('/src')
          return show(ctx)
        },
        goback: async (ctx) => {
          ctx.setCwd('/src')
          return { exitCode: await ctx.exec?.(['cd', '-']) }
        },
        twice: async (ctx) => {
          const first = await ctx.exec?.(['cd', 'src'])
          await ctx.exec?.(['seen'])
          const second = await ctx.exec?.(['cd', '-'])
          return `[${first}][${second}]\n${show(ctx)}`
        },
        seen: show,
      },
    })
    const outputs: Array<[string, BackendRunResult]> = []
    for (const line of ['go; cd /', 'goback; pwd', 'twice; pwd; echo "$PWD $OLDPWD"']) {
      outputs.push([line, await plain(custom.run(line))])
    }
    expect(outputs).toEqual([
      ['go; cd /', { output: 'PWD=/src OLDPWD=/', exitCode: 0 }],
      ['goback; pwd', { output: '/\n/', exitCode: 0 }],
      ['twice; pwd; echo "$PWD $OLDPWD"', { output: 'PWD=/src OLDPWD=/\n/\n[0][0]\nPWD=/ OLDPWD=/src\n/\n/ /src', exitCode: 0 }],
    ])
  })

  it('does not commit a directory that a later setCwd replaced as a change of the command', async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
    const custom = createShellBackend({
      files: { src: {}, x: {} },
      cwd: '/',
      env: { HOME: '/' },
      colors: false,
      commands: {
        both: async (ctx) => {
          await Promise.all([ctx.exec?.(['first']), ctx.exec?.(['second'])])
          return `${ctx.env.PWD} ${ctx.env.OLDPWD} ${ctx.env.A}\n`
        },
        first: async (ctx) => {
          ctx.setCwd('/src')
          ctx.env.A = '1'
          await tick()
          await tick()
          return {}
        },
        second: async (ctx) => {
          await tick()
          ctx.setCwd('/x')
          return {}
        },
      },
    })
    expect(await plain(custom.run('both; pwd; echo "$PWD $OLDPWD $A"'))).toEqual({ output: '/x /src 1\n/x\n/x /src 1', exitCode: 0 })
  })

  it('refuses an interactive program the way a pipeline does', async () => {
    const custom = execShell()
    const { written, context } = runContext()
    expect(await custom.run('run less index.ts; run prog', context)).toEqual({ output: '', exitCode: 1 })
    expect(written).toEqual([
      'less: interactive commands cannot be piped\n',
      '[1]\n',
      'prog: interactive commands cannot be piped\n',
      '[1]\n',
    ])
    expect(cancelled).toEqual(['prog'])
  })

  it('stops the command it runs on Ctrl+C', async () => {
    const statuses: Array<number | undefined> = []
    const probed: string[] = []
    const { written, aborter, context } = runContext()
    const late = runContext()
    const custom = createShellBackend({
      files,
      commands: {
        ...commands,
        record: async (ctx) => {
          statuses.push(await ctx.exec?.(ctx.argv.slice(1)))
          return {}
        },
        halt: async (ctx) => {
          late.aborter.abort()
          statuses.push(await ctx.exec?.(['probe']))
          return {}
        },
        probe: () => {
          probed.push('probe')
          return 'ran\n'
        },
      },
    })
    const pending = custom.run('record block > out.txt; echo after', context)
    await new Promise((resolve) => setTimeout(resolve, 0))
    aborter.abort()
    await expect(pending).resolves.toEqual({ output: '', exitCode: 130 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await custom.run('halt; echo after', late.context)).toEqual({ output: '', exitCode: 130 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect([written, late.written, statuses, probed, await plain(custom.run('cat out.txt'))]).toEqual([
      [],
      [],
      [130, 130],
      [],
      { output: '', exitCode: 0 },
    ])
  })
})

describe('shell startup', () => {
  it('writes the banner during init', async () => {
    const custom = createShellBackend({ banner: 'docsterm shell 1.0' })
    const writes: string[] = []
    await custom.init({ write: (text) => writes.push(text) })
    expect(writes).toEqual(['docsterm shell 1.0\n'])
  })

  it('reports syntax errors instead of throwing', async () => {
    expect(await run('echo "unterminated')).toEqual({
      output: `docsterm: syntax error: unexpected end of file while looking for matching '"'`,
      exitCode: 2,
    })
  })
})

describe('continuation', () => {
  it('asks for a "> " continuation line', () => {
    expect(shell.continuationPrompt).toBe('> ')
  })

  it.each([
    ['echo a \\', false],
    ['echo "abc', false],
    ["echo 'abc", false],
    ['echo `pwd', false],
    ['echo $(pwd', false],
    ['echo $(ls |', false],
    ['echo $(ls |\n', false],
    ['echo ${X', false],
    ['echo ${', false],
    ['echo "${', false],
    ['echo ${#', false],
    ['echo ${X:-${', false],
    ['ls |', false],
    ['ls | ', false],
    ['ls &&', false],
    ['ls ||\n', false],
    ['ls | # comment', false],
    ['echo "a\nb', false],
    ['echo a', true],
    ['echo "a b" \'c\'', true],
    ['echo a \\\\', true],
    ["echo 'a\\'", true],
    ['ls |\nwc -l', true],
    ['echo $(ls |\nwc -l)', true],
    ['echo $(ls |)', true],
    ['echo $(true &&)', true],
    ['echo $(ls |\n)', true],
    ['echo $(ls |)\nwc -l', true],
    ['echo "$(ls |)"', true],
    ['echo ${X:-$(ls |)}', true],
    ['echo $(echo $(ls ||))', true],
    ['echo `echo $(ls |)`', true],
    ['echo `ls |`', true],
    ['ls # trailing |', true],
    ['&& echo x', true],
    ['sleep 1 &', true],
    ['cat <<EOF', true],
    ['for i in 1 2; do', true],
  ])('isComplete(%j) is %s', (source, expected) => {
    expect(isComplete(source)).toBe(expected)
    expect(shell.isComplete?.(source)).toBe(expected)
  })

  it('drops a trailing backslash when the line is run as is', async () => {
    expect(await run('echo a \\')).toEqual({ output: 'a', exitCode: 0 })
  })
})

describe('help and describe', () => {
  it('lists builtins and page commands on one line', async () => {
    const custom = createShellBackend({ commands: { orbit: () => 'ok\n', build: () => 'ok\n' } })
    expect(await plain(custom.run('help'))).toEqual({
      output: `shell builtins: ${builtinNames.join(' ')}; page commands: build orbit`,
      exitCode: 0,
    })
    expect(await plain(shell.run('help'))).toEqual({ output: `shell builtins: ${builtinNames.join(' ')}`, exitCode: 0 })
  })

  it('answers help in the run locale', async () => {
    const custom = createShellBackend({ commands: { orbit: () => 'ok\n' } })
    const writes: string[] = []
    const result = await custom.run('help', {
      write: (text) => writes.push(text),
      signal: new AbortController().signal,
      columns: 80,
      rows: 24,
      locale: 'ru',
    })
    expect(result).toEqual({ output: '', exitCode: 0 })
    expect(writes.join('')).toBe(`встроенные команды оболочки: ${builtinNames.join(' ')}; команды страницы: orbit\n`)
  })

  it('describes the environment for the AI in plain text', async () => {
    const custom = createShellBackend({ commands: { orbit: () => 'ok\n' } })
    const expected = getMessages('en').shellDescription.replace('{builtins}', builtinNames.join(' '))
    expect(custom.describe?.()).toBe(`${expected} Page commands: orbit.`)
    expect(shell.describe?.()).toBe(expected)
    expect(expected).not.toMatch(/\x1b/)
    expect(expected.startsWith('POSIX-like shell')).toBe(true)
  })

  it('describes the environment in the locale the widget passed at init', async () => {
    const custom = createShellBackend()
    await custom.init({ write: () => {}, locale: 'ru' })
    expect(custom.describe?.()).toBe(getMessages('ru').shellDescription.replace('{builtins}', builtinNames.join(' ')))
  })
})

describe('repository hygiene', () => {
  it('keeps the shell sources free of raw NUL bytes', () => {
    for (const file of ['../src/shell/index.ts', '../src/shell/parse.ts']) {
      expect(readFileSync(new URL(file, import.meta.url)).includes(0)).toBe(false)
    }
  })
})
