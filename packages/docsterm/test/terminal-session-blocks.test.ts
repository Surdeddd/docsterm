import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { getMessages } from '../src/messages.js'
import { TerminalSession } from '../src/terminal-session.js'
import type { Backend, DocsTerminalEvent, InteractiveRun, PageContext } from '../src/types.js'
import { loadXtermCodePointWidth, type CodePointWidth } from '../src/width.js'

let xtermWidth: CodePointWidth

beforeAll(async () => {
  xtermWidth = await loadXtermCodePointWidth()
})

const pageContext: PageContext = { title: 'Orbit docs', url: 'https://example.test/', description: '', headings: [] }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const gate = () => {
  let release: () => void = () => {}
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  return { opened, open: () => release() }
}

const cut = (text: string): string[] => {
  const pieces: string[] = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    if (line.startsWith(' ') && pieces.length > 0) pieces[pieces.length - 1] = `${pieces.at(-1)}\n${line}`
    else pieces.push(line)
  }
  return pieces
}

const braces = (source: string) => source.split('{').length === source.split('}').length

const recording = (overrides: Partial<Backend> = {}) => {
  const commands: string[] = []
  const backend: Backend = {
    id: 'blocks',
    prompt: '$ ',
    continuationPrompt: '> ',
    init: async () => {},
    run: async (command) => {
      commands.push(command)
      return { output: `<${commands.length}>`, exitCode: 0 }
    },
    split: (text) => cut(text),
    dispose: () => {},
    ...overrides,
  }
  return { commands, backend }
}

const createHarness = (target: Backend) => {
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: 1000 })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  const events: DocsTerminalEvent[] = []
  const session = new TerminalSession({
    terminal: term,
    backend: target,
    messages: getMessages('en'),
    locale: 'en',
    pageContext,
    welcome: 'welcome',
    width: xtermWidth,
    onEvent: (event) => events.push(event),
  })
  const started = session.start()
  return { term, session, started, events }
}

type Harness = ReturnType<typeof createHarness>

const flush = (term: Terminal) => new Promise<void>((resolve) => term.write('', resolve))

const until = async (check: () => boolean, label: string) => {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(2)
  }
}

const settle = async ({ session, term }: Harness) => {
  await until(() => session.ready, 'a prompt')
  await flush(term)
}

const screen = (term: Terminal) => {
  const buffer = term.buffer.active
  const rows: string[] = []
  for (let index = 0; index < buffer.length; index += 1) rows.push(buffer.getLine(index)?.translateToString(true) ?? '')
  while (rows.length > 0 && rows.at(-1) === '') rows.pop()
  return rows
}

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`

const BANNER = ['welcome', 'loading environment...']

const RAN = [...BANNER, '$ a', '>   .b()', '<1>', '$ c', '<2>']

describe('TerminalSession blocks from run()', () => {
  it('runs each piece as one command and resolves with the report of the last', async () => {
    const { commands, backend } = recording()
    const harness = createHarness(backend)
    await settle(harness)
    const report = await harness.session.run('a\n  .b()\nc')
    await settle(harness)
    expect(commands).toEqual(['a\n  .b()', 'c'])
    expect(report).toEqual({ exitCode: 0, output: '<2>' })
    expect(screen(harness.term)).toEqual([...RAN, '$ '])
  })

  it('waits for an asynchronous split and leaves a key typed meanwhile for the prompt after the block', async () => {
    const splitting = gate()
    const { commands, backend } = recording({
      split: async (text) => {
        await splitting.opened
        return cut(text)
      },
    })
    const harness = createHarness(backend)
    await settle(harness)
    const run = harness.session.run('a\n  .b()\nc')
    harness.session.input('x')
    await sleep(5)
    expect(commands).toEqual([])
    splitting.open()
    await run
    await settle(harness)
    expect(commands).toEqual(['a\n  .b()', 'c'])
    expect(screen(harness.term)).toEqual([...RAN, '$ x'])
  })

  it('falls back to lines when split throws', async () => {
    const { commands, backend } = recording({
      split: () => {
        throw new Error('no parser')
      },
    })
    const harness = createHarness(backend)
    await settle(harness)
    await harness.session.run('a\n  .b()\nc')
    expect(commands).toEqual(['a', '.b()', 'c'])
  })

  it('falls back to lines when split rejects or answers something that is not a list of strings', async () => {
    for (const split of [() => Promise.reject(new Error('busy')), () => [1, 2] as unknown as string[]]) {
      const { commands, backend } = recording({ split })
      const harness = createHarness(backend)
      await settle(harness)
      await harness.session.run('a\nb')
      expect(commands).toEqual(['a', 'b'])
      harness.session.dispose()
    }
  })

  it('settles a block that splits into nothing with exit 0', async () => {
    const { commands, backend } = recording({ split: () => [] })
    const harness = createHarness(backend)
    await settle(harness)
    expect(await harness.session.run('a\nb')).toEqual({ exitCode: 0, output: '' })
    expect(commands).toEqual([])
  })

  it('ends an unfinished last piece with exit 2 and the incomplete error', async () => {
    const { commands, backend } = recording({ isComplete: braces })
    const harness = createHarness(backend)
    await settle(harness)
    const report = await harness.session.run('if (x) {\n  y()')
    await settle(harness)
    expect(report).toEqual({ exitCode: 2, output: '' })
    expect(commands).toEqual([])
    expect(harness.events.slice(1)).toEqual([
      { type: 'error', phase: 'run', message: 'incomplete command: it needs more lines, so it did not run' },
    ])
  })

  it('resolves with 130 when Ctrl+C arrives while an asynchronous split is pending, and ignores the late result', async () => {
    const splitting = gate()
    const { commands, backend } = recording({
      split: async (text) => {
        await splitting.opened
        return cut(text)
      },
    })
    const harness = createHarness(backend)
    await settle(harness)
    const run = harness.session.run('a\nb')
    harness.session.input('\x03')
    expect(await run).toEqual({ exitCode: 130, output: '' })
    splitting.open()
    await sleep(5)
    await settle(harness)
    expect(commands).toEqual([])
    harness.session.input('echo ok\r')
    await until(() => commands.length === 1, 'the next command')
    await settle(harness)
    expect(commands).toEqual(['echo ok'])
  })

  it('resolves a block queued behind a running command with 130 on Ctrl+C', async () => {
    const slow = gate()
    const commands: string[] = []
    const { backend } = recording({
      run: async (command) => {
        commands.push(command)
        await slow.opened
        return { output: '', exitCode: 0 }
      },
    })
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input('slow\r')
    await until(() => commands.length === 1, 'the slow command')
    const run = harness.session.run('a\nb')
    harness.session.input('\x03')
    expect(await run).toEqual({ exitCode: 130, output: '' })
    slow.open()
    await settle(harness)
    expect(commands).toEqual(['slow'])
  })

  it('drops a block whose split is pending when Ctrl+C arrives during a reflow', async () => {
    const splitting = gate()
    const { commands, backend } = recording({
      split: async (text) => {
        await splitting.opened
        return cut(text)
      },
    })
    const harness = createHarness(backend)
    await settle(harness)
    const run = harness.session.run('a\nb')
    await sleep(2)
    harness.session.reflow(() => (harness.term.resize(60, 24), true))
    harness.session.input('\x03')
    splitting.open()
    expect(await run).toEqual({ exitCode: 130, output: '' })
    await settle(harness)
    expect(commands).toEqual([])
    expect(screen(harness.term)).toEqual([...BANNER, '$ ^C', '$ '])
  })

  it('cuts a run() that waits when Ctrl+C arrives during a reflow', async () => {
    const { commands, backend } = recording()
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input('abc')
    harness.session.reflow(() => (harness.term.resize(60, 24), true))
    const run = harness.session.run('slow')
    harness.session.input('\x03')
    expect(await run).toEqual({ exitCode: 130, output: '' })
    await settle(harness)
    expect(commands).toEqual([])
    expect(screen(harness.term)).toEqual([...BANNER, '$ abc^C', '$ '])
  })

  it('passes a piece through unchanged, indentation and blank line included', async () => {
    const text = '  def f(self):\n    return 1\n\n  x = 2'
    const { commands, backend } = recording({ split: (block) => [block] })
    const harness = createHarness(backend)
    await settle(harness)
    await harness.session.run(text)
    expect(commands).toEqual([text])
  })
})

describe('TerminalSession pasted blocks', () => {
  it('runs a pasted block the way the backend splits it', async () => {
    const { commands, backend } = recording()
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input(paste('a\n  .b()\nc\n'))
    await until(() => commands.length === 2, 'both commands')
    await settle(harness)
    expect(commands).toEqual(['a\n  .b()', 'c'])
    expect(screen(harness.term)).toEqual([...RAN, '$ '])
  })

  it('leaves the last line of a paste without a final newline in the editor', async () => {
    const { commands, backend } = recording()
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input(paste('a\n  .b()'))
    await settle(harness)
    expect(commands).toEqual([])
    expect(screen(harness.term)).toEqual([...BANNER, '$ a', '>   .b()'])
    harness.session.input('\r')
    await until(() => commands.length === 1, 'the command')
    await settle(harness)
    expect(commands).toEqual(['a\n  .b()'])
  })

  it('opens a continuation for an unfinished pasted block', async () => {
    const { commands, backend } = recording({ isComplete: braces })
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input(paste('function f() {\n  return 1\n'))
    await settle(harness)
    expect(commands).toEqual([])
    expect(harness.session.ready).toBe(true)
    expect(screen(harness.term)).toEqual([...BANNER, '$ function f() {', '>   return 1', '> '])
  })

  it('hands the pieces after a program starts to it as keys, each followed by Enter', async () => {
    const keys: string[] = []
    const commands: string[] = []
    const program: InteractiveRun = {
      onKey: (data) => {
        keys.push(data)
      },
      done: new Promise(() => {}),
    }
    const { backend } = recording({
      run: async (command) => {
        commands.push(command)
        return command === 'prog' ? program : { output: '', exitCode: 0 }
      },
    })
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input(paste('prog\nx\ny\n'))
    await until(() => keys.length >= 2, 'the keys')
    await sleep(10)
    expect(commands).toEqual(['prog'])
    expect(keys).toEqual(['x', '\r', 'y', '\r'])
  })

  it('pastes line by line into a line the reader started', async () => {
    const split = vi.fn(cut)
    const { commands, backend } = recording({ split })
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input('foo(')
    harness.session.input(paste('a\nb\n'))
    await until(() => commands.length === 2, 'both commands')
    await settle(harness)
    expect(split).not.toHaveBeenCalled()
    expect(commands).toEqual(['foo(a', 'b'])
    expect(screen(harness.term)).toEqual([...BANNER, '$ foo(a', '<1>', '$ b', '<2>', '$ '])
  })

  it('pastes line by line inside an open continuation', async () => {
    const split = vi.fn(cut)
    const { commands, backend } = recording({ split, isComplete: (source) => !source.endsWith('\\') })
    const harness = createHarness(backend)
    await settle(harness)
    harness.session.input('x \\\r')
    await settle(harness)
    harness.session.input(paste('a\nb\n'))
    await until(() => commands.length === 2, 'both commands')
    expect(split).not.toHaveBeenCalled()
    expect(commands).toEqual(['x \\\na', 'b'])
  })
})
