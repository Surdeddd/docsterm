import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/headless'
import { Worker as NodeWorker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getMessages } from '../src/messages.js'
import { createPyodideBackend, type PyodideWorker } from '../src/pyodide/index.js'
import { TerminalSession } from '../src/terminal-session.js'
import type { DocsTerminalEvent, PageContext } from '../src/types.js'
import { loadXtermCodePointWidth } from '../src/width.js'

const INDEX_URL = new URL('../node_modules/pyodide/', import.meta.url).href
const BOOT_TIMEOUT = 60_000
const RUN_TIMEOUT = 30_000
const INCOMPLETE = 'incomplete command: it needs more lines, so it did not run'

const SHIM = [
  "import { parentPort } from 'node:worker_threads'",
  'globalThis.self = globalThis',
  'const scope = new EventTarget()',
  'self.addEventListener = (type, listener) => scope.addEventListener(type, listener)',
  'self.postMessage = (message) => parentPort.postMessage(message)',
  "parentPort.on('message', (data) => self.onmessage?.({ data }))",
  "globalThis.fetch = async () => new Response('', { status: 404 })",
].join('\n')

const createWorker = (source: string): PyodideWorker => {
  const worker = new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(`${SHIM}\n${source}`)}`))
  const adapter: PyodideWorker = {
    onmessage: null,
    onerror: null,
    postMessage: (message) => worker.postMessage(message),
    terminate: () => void worker.terminate(),
  }
  worker.on('message', (data: unknown) => adapter.onmessage?.({ data }))
  worker.on('error', (error: Error) => adapter.onerror?.({ message: String(error), preventDefault: () => {} }))
  return adapter
}

const pageContext: PageContext = { title: 'Docs', url: 'https://example.test/', description: '', headings: [] }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const paste = (text: string) => `\x1b[200~${text}\x1b[201~`

const PROGRAM = [
  "log = ['start']",
  '# install the helper',
  'pip install six',
  "def add(a, mark=log.append('def')):",
  '',
  '    return a + 1',
  'class Box:',
  "    log.append('class')",
  'if len(log) > 1:',
  "    log.append('if')",
  'else:',
  "    log.append('else')",
  'for step in range(1):',
  "    log.append('for')",
  "with open('/tmp/prefix.txt', 'w') as handle:",
  "    log.append('with')",
  "@(lambda function: log.append('decorated') or function)",
  'def twice(x):',
  '    return 2 * x',
  'try:',
  "    log.append('try') or 1 / 0",
  'except ZeroDivisionError:',
  "    log.append('except')",
  'log.append(add(',
  '    1,',
  '))',
  'len(log)',
]

interface Statement {
  start: number
  end: number
  marks: Array<string | number>
  compound: boolean
}

const STATEMENTS: Statement[] = [
  { start: 0, end: 0, marks: ['start'], compound: false },
  { start: 2, end: 2, marks: ['pip'], compound: false },
  { start: 3, end: 5, marks: ['def'], compound: true },
  { start: 6, end: 7, marks: ['class'], compound: true },
  { start: 8, end: 11, marks: ['if'], compound: true },
  { start: 12, end: 13, marks: ['for'], compound: true },
  { start: 14, end: 15, marks: ['with'], compound: true },
  { start: 16, end: 18, marks: ['decorated'], compound: true },
  { start: 19, end: 22, marks: ['try', 'except'], compound: true },
  { start: 23, end: 25, marks: [2], compound: false },
  { start: 26, end: 26, marks: [], compound: false },
]

const IF_WITHOUT_ELSE = { start: 8, lines: 2 }

const FAKE_PIP = [
  'import sys, types, __main__',
  "fake = types.ModuleType('micropip')",
  'async def install(requirements, **options):',
  "    __main__.log.append('pip')",
  'fake.install = install',
  "sys.modules['micropip'] = fake",
].join('\n')

const listed = (marks: Array<string | number>) =>
  `[${marks.map((mark) => (typeof mark === 'number' ? String(mark) : `'${mark}'`)).join(', ')}]`

const textsOf = (statements: Statement[], count: number) =>
  statements.map((statement, index) => {
    const from = (statements[index - 1]?.end ?? -1) + 1
    const to = index === statements.length - 1 ? count - 1 : statement.end
    const lines = PROGRAM.slice(from, to + 1)
    while (lines[0] === '') lines.shift()
    while (lines.at(-1) === '') lines.pop()
    return lines.join('\n')
  })

const padded = (texts: string[], last: Statement | undefined) =>
  last?.compound === true ? [...texts.slice(0, -1), `${texts.at(-1)}\n`] : texts

const expectationOf = (count: number) => {
  const whole = STATEMENTS.filter((statement) => statement.end < count)
  const cut = STATEMENTS.find((statement) => statement.start < count && count <= statement.end)
  const marks = whole.flatMap((statement) => statement.marks)
  if (cut === undefined) {
    const open = whole.at(-1)?.compound === true
    const ran = open ? whole.slice(0, -1) : whole
    return {
      paste: {
        open,
        commands: textsOf(whole, count).slice(0, ran.length),
        log: listed(ran.flatMap((statement) => statement.marks)),
      },
      run: { exitCode: 0, commands: padded(textsOf(whole, count), whole.at(-1)), log: listed(marks) },
    }
  }
  const closed = cut.start === IF_WITHOUT_ELSE.start && count - cut.start === IF_WITHOUT_ELSE.lines
  const texts = textsOf([...whole, cut], count)
  return {
    paste: { open: true, commands: texts.slice(0, -1), log: listed(marks) },
    run: closed
      ? { exitCode: 0, commands: padded(texts, cut), log: listed([...marks, ...cut.marks]) }
      : { exitCode: 2, commands: texts.slice(0, -1), log: listed(marks) },
  }
}

describe('Python blocks through a terminal session', () => {
  const backend = createPyodideBackend({ indexURL: INDEX_URL, packages: [], createWorker })
  const events: DocsTerminalEvent[] = []
  let term: Terminal
  let session: TerminalSession

  const flush = () => new Promise<void>((resolve) => term.write('', resolve))

  const screen = () => {
    const buffer = term.buffer.active
    const rows: string[] = []
    for (let index = 0; index < buffer.length; index += 1) rows.push(buffer.getLine(index)?.translateToString(true) ?? '')
    while (rows.length > 0 && rows.at(-1) === '') rows.pop()
    return rows
  }

  const until = async (check: () => boolean, label: string) => {
    const deadline = Date.now() + 20_000
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}: ${JSON.stringify(screen().slice(-6))}`)
      await sleep(5)
    }
    await flush()
  }

  const commands = () => events.filter((event) => event.type === 'command').length

  const errors = () => events.filter((event) => event.type === 'error')

  const type = async (keys: string) => {
    session.input(keys)
    await flush()
  }

  const inspect = async (code: string) => (await backend.run(code)).output

  beforeAll(async () => {
    term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: 10_000 })
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    session = new TerminalSession({
      terminal: term,
      backend,
      messages: getMessages('en'),
      locale: 'en',
      pageContext,
      welcome: 'welcome',
      width: await loadXtermCodePointWidth(),
      onEvent: (event) => events.push(event),
    })
    await session.start()
    await until(() => session.ready, 'the prompt')
  }, BOOT_TIMEOUT)

  afterAll(() => {
    session.dispose()
    backend.dispose()
  })

  it('runs the finished statements of an unfinished paste and continues its last one', async () => {
    const rows = screen().length
    const ran = commands()
    session.input(paste('z = 5\nfor i in range(2):'))
    await until(() => commands() === ran + 1 && screen().at(-1) === '>>> for i in range(2):', 'the open loop')
    await type('\r')
    await until(() => screen().at(-1) === '... ', 'a continuation')
    await type('    print(i + z)\r')
    await until(() => screen().at(-1) === '... ', 'the next continuation')
    await type('\r')
    await until(() => commands() === ran + 2 && session.ready && screen().at(-1) === '>>> ', 'the loop to run')
    expect(screen().slice(rows - 1)).toEqual([
      '>>> z = 5',
      '>>> for i in range(2):',
      '...     print(i + z)',
      '... ',
      '5',
      '6',
      '>>> ',
    ])
  }, RUN_TIMEOUT)

  it('runs the finished statements of an unfinished run() and ends it with exit 2', async () => {
    const rows = screen().length
    const failed = errors().length
    const report = await session.run('w = 7\nfor j in range(2):')
    await until(() => session.ready && screen().at(-1) === '>>> ', 'the prompt')
    expect(report).toEqual({ exitCode: 2, output: '' })
    expect(errors().slice(failed)).toEqual([{ type: 'error', phase: 'run', message: INCOMPLETE }])
    expect(await inspect('w')).toBe('7')
    expect(screen().slice(rows - 1)).toEqual(['>>> w = 7', '>>> for j in range(2):', '... ', '^C', '>>> '])
  }, RUN_TIMEOUT)

  it('keeps a continuation open when a line pasted into it starts an unfinished statement after a finished one', async () => {
    await inspect("globals().pop('a', None)")
    const rows = screen().length
    const ran = commands()
    await type('if True:\r')
    await until(() => session.ready && screen().length === rows + 1 && screen().at(-1) === '... ', 'the continuation')
    await type('    a = 1\r')
    await until(
      () => session.ready && screen().length === rows + 2 && screen().at(-1) === '... ',
      'the next continuation',
    )
    session.input(paste('for i in range(2):\n'))
    await until(
      () => session.ready && screen().length >= rows + 3 && ['... ', '>>> '].includes(screen().at(-1) ?? ''),
      'the pasted line',
    )
    await sleep(30)
    expect([commands() - ran, screen().slice(rows - 1)]).toEqual([
      0,
      ['>>> if True:', '...     a = 1', '... for i in range(2):', '... '],
    ])
    await type('\x03')
    await until(() => session.ready && screen().at(-1) === '>>> ', 'the prompt after Ctrl+C')
    expect([commands() - ran, screen().slice(rows - 1)]).toEqual([
      0,
      ['>>> if True:', '...     a = 1', '... for i in range(2):', '... ^C', '>>> '],
    ])
    expect(await inspect("print('a' in globals())")).toBe('False')
  }, RUN_TIMEOUT)

  it('runs a typed block whose last statement starts at column 0 once that statement is complete', async () => {
    const typed = async (lines: string[], rows: number, ran: number) => {
      for (const [index, line] of lines.entries()) {
        await type(`${line}\r`)
        const prompted = () => ['... ', '>>> '].includes(screen().at(-1) ?? '')
        await until(() => session.ready && screen().length > rows + index && prompted(), `the line ${line}`)
        await sleep(30)
        expect([line, commands() - ran, screen().at(-1)]).toEqual([line, 0, '... '])
      }
    }
    await inspect("for name in ('a', 'f', 'x'): globals().pop(name, None)")
    let rows = screen().length
    let ran = commands()
    await typed(['if True:', '    a = 1', 'for i in range(2):', '    print(i)', '    print(i * 10)'], rows, ran)
    await type('\r')
    await until(() => commands() === ran + 1 && session.ready && screen().at(-1) === '>>> ', 'the block to run')
    expect(screen().slice(rows - 1)).toEqual([
      '>>> if True:',
      '...     a = 1',
      '... for i in range(2):',
      '...     print(i)',
      '...     print(i * 10)',
      '... ',
      '0',
      '0',
      '1',
      '10',
      '>>> ',
    ])
    expect(await inspect('print(a)')).toBe('1')
    rows = screen().length
    ran = commands()
    await typed(['def f():', '    return 1'], rows, ran)
    await type('x = 5\r')
    await until(() => commands() === ran + 1 && session.ready && screen().at(-1) === '>>> ', 'the block to run')
    expect(screen().slice(rows - 1)).toEqual(['>>> def f():', '...     return 1', '... x = 5', '>>> '])
    expect(await inspect('print(f() + x)')).toBe('6')
  }, RUN_TIMEOUT)

  it('runs the statements before a trailing backslash and a final line break, through a paste and run()', async () => {
    const blocks: Array<[string, string[], string[], string[], string[]]> = [
      [
        'a = 1\nb = 1 + \\\n',
        ['2\r'],
        ['>>> a = 1', '>>> b = 1 + \\', '... 2', '>>> '],
        ['>>> a = 1', '>>> b = 1 + \\', '... '],
        ['  File "<python-input-N>", line 1', '    b = 1 + \\', '             ^'],
      ],
      [
        'a = 1\nif a:\n    b = 1 + \\\n',
        ['2\r', '\r'],
        ['>>> a = 1', '>>> if a:', '...     b = 1 + \\', '... 2', '... ', '>>> '],
        ['>>> a = 1', '>>> if a:', '...     b = 1 + \\', '... '],
        ['  File "<python-input-N>", line 2', '    b = 1 + \\', '             ^'],
      ],
    ]
    const numbered = (output: string) => output.replace(/<python-input-\d+>/g, '<python-input-N>')
    for (const [text, keys, pasted, ran, where] of blocks) {
      await inspect("for name in ('a', 'b'): globals().pop(name, None)")
      const rows = screen().length
      const before = commands()
      session.input(paste(text))
      await until(
        () => commands() === before + 1 && session.ready && screen().at(-1) === '... ',
        'the open continuation',
      )
      await sleep(30)
      expect([text, commands() - before, screen().at(-1)]).toEqual([text, 1, '... '])
      for (const key of keys) {
        await type(key)
        await until(() => session.ready && ['... ', '>>> '].includes(screen().at(-1) ?? ''), 'the next line')
      }
      await until(
        () => commands() === before + 2 && session.ready && screen().at(-1) === '>>> ',
        'the joined line to run',
      )
      expect([text, screen().slice(rows - 1)]).toEqual([text, pasted])
      expect([text, await inspect('print(a, b)')]).toEqual([text, '1 3'])
      await inspect("for name in ('a', 'b'): globals().pop(name, None)")
      const start = screen().length
      const report = await session.run(text)
      await until(() => session.ready && screen().at(-1) === '>>> ', 'the prompt')
      const error = [...where, 'SyntaxError: unexpected EOF while parsing']
      expect([text, { ...report, output: numbered(report.output) }, screen().slice(start - 1).map(numbered)]).toEqual([
        text,
        { exitCode: 1, output: `${error.join('\n')}\n` },
        [...ran, ...error, '>>> '],
      ])
      expect([text, await inspect("print('a' in globals(), 'b' in globals())")]).toEqual([text, 'True False'])
    }
  }, RUN_TIMEOUT)

  it('reports the real error of an indented wrong block once and runs none of it', async () => {
    const rows = screen().length
    const report = await session.run('    def wrong(:\n        return 1\n    wrong()\n')
    await until(() => session.ready && screen().at(-1) === '>>> ', 'the prompt')
    const error = [
      '  File "<python-input-N>", line 1',
      '    def wrong(:',
      '              ^',
      'SyntaxError: invalid syntax',
    ]
    expect({ ...report, output: report.output.replace(/<python-input-\d+>/g, '<python-input-N>') }).toEqual({
      exitCode: 1,
      output: `${error.join('\n')}\n`,
    })
    expect(screen().slice(rows - 1).map((row) => row.replace(/<python-input-\d+>/g, '<python-input-N>'))).toEqual([
      '>>> def wrong(:',
      '...     return 1',
      '... wrong()',
      ...error,
      '>>> ',
    ])
    expect(await inspect("'wrong' in globals()")).toBe('False')
  }, RUN_TIMEOUT)

  it('reports the error of a long block that does not parse on its first line once and runs none of it', async () => {
    const lines = Array.from({ length: 1000 }, (_, index) => `long${index} = ${index}`)
    lines[0] = 'long0 = = 0'
    const ran = commands()
    const report = await session.run(lines.join('\n'))
    await until(() => session.ready && screen().at(-1) === '>>> ', 'the prompt')
    const error = [
      '  File "<python-input-N>", line 1',
      '    long0 = = 0',
      '            ^',
      'SyntaxError: invalid syntax',
    ]
    expect({ ...report, output: report.output.replace(/<python-input-\d+>/g, '<python-input-N>') }).toEqual({
      exitCode: 1,
      output: `${error.join('\n')}\n`,
    })
    expect(commands() - ran).toBe(1)
    expect(screen().slice(-6).map((row) => row.replace(/<python-input-\d+>/g, '<python-input-N>'))).toEqual([
      '... long999 = 999',
      ...error,
      '>>> ',
    ])
    expect(await inspect("print(sorted(name for name in globals() if name.startswith('long')))")).toBe('[]')
  }, RUN_TIMEOUT)

  it('runs every finished statement of each prefix of a program once and continues an unfinished last one', async () => {
    expect(await inspect(FAKE_PIP)).toBe('')
    const texts = (from: number) =>
      events.slice(from).flatMap((event) => (event.type === 'command' ? [event.command] : []))
    const outcomes: unknown[] = []
    const expected: unknown[] = []
    for (const margin of ['', '    ']) {
      for (let count = 1; count <= PROGRAM.length; count += 1) {
        const text = PROGRAM.slice(0, count)
          .map((line) => (line === '' ? '' : `${margin}${line}`))
          .join('\n')
        const wanted = expectationOf(count)
        await inspect("log = ['stale']")
        const ran = commands()
        const pasteFrom = events.length
        session.input(paste(`${text}\n`))
        const prompt = wanted.paste.open ? '... ' : '>>> '
        await until(
          () => commands() === ran + wanted.paste.commands.length && session.ready && screen().at(-1) === prompt,
          `the paste of ${count} lines with margin ${JSON.stringify(margin)}`,
        )
        await sleep(30)
        const pasted = { commands: texts(pasteFrom), open: screen().at(-1) === '... ' }
        if (pasted.open) {
          await type('\x03')
          await until(() => screen().at(-1) === '>>> ', 'the prompt after Ctrl+C')
        }
        const pasteLog = await inspect('print(log)')
        await inspect("log = ['stale']")
        const runFrom = events.length
        const report = await session.run(text)
        await until(() => session.ready && screen().at(-1) === '>>> ', `the run of ${count} lines`)
        const incomplete = events
          .slice(runFrom)
          .filter((event) => event.type === 'error' && event.message === INCOMPLETE).length
        const runLog = await inspect('print(log)')
        outcomes.push([margin, count, pasted, pasteLog, report.exitCode, texts(runFrom), incomplete, runLog])
        expected.push([
          margin,
          count,
          { commands: wanted.paste.commands, open: wanted.paste.open },
          wanted.paste.log,
          wanted.run.exitCode,
          wanted.run.commands,
          wanted.run.exitCode === 2 ? 1 : 0,
          wanted.run.log,
        ])
      }
    }
    expect(outcomes).toEqual(expected)
  }, 360_000)
})
