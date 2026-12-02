import { spawn, spawnSync, type Serializable } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { Worker as NodeWorker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  createPyodideBackend,
  DEFAULT_PYODIDE_VERSION,
  PYODIDE_VERSION,
  PYODIDE_WORKER_SOURCE,
  type PyodideBackendOptions,
  type PyodideWorker,
} from '../src/pyodide/index.js'
import type { BackendHost, Locale, SimpleBackend } from '../src/types.js'
import { excess } from './timing.js'

const INDEX_URL = new URL('../node_modules/pyodide/', import.meta.url).href
const CDN = 'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/'
const MICROPIP_WHEEL = `${CDN}micropip-0.11.1-py3-none-any.whl`
const BANNER = 'Python 3.14.2 (pyodide 314.0.7)\n'
const RESTARTED = 'runtime restarted, variables, installed packages and files were reset\n'
const RESTARTED_RU = 'среда перезапущена, переменные, установленные пакеты и файлы сброшены\n'
const DESCRIPTION_EN =
  "CPython compiled to WebAssembly, running in a web worker. Type Python statements; expression results print with repr(). Blocks continue on '... ' lines and end with an empty line. Top-level await works. Imports of Pyodide packages load automatically; pip install <package> (or %pip install) installs pure-Python wheels through micropip. input() and shell commands are not available; files live in an in-memory filesystem."
const DESCRIPTION_RU =
  "CPython, скомпилированный в WebAssembly, работает в Web Worker. Вводи инструкции Python; результаты выражений печатаются через repr(). Блоки продолжаются на строках '... ' и заканчиваются пустой строкой. await работает на верхнем уровне. Пакеты Pyodide загружаются автоматически при импорте; pip install <пакет> (или %pip install) ставит wheel-пакеты на чистом Python через micropip. input() и команды оболочки недоступны; файлы хранятся в файловой системе в памяти."
const DESCRIPTION_LIMIT = 600
const BOOT_TIMEOUT = 60_000
const RUN_TIMEOUT = 30_000

const THREAD_TRANSPORT = [
  "import { parentPort } from 'node:worker_threads'",
  'const send = (message) => parentPort.postMessage(message)',
  "const listen = (handler) => parentPort.on('message', handler)",
]

const PROCESS_TRANSPORT = [
  'const send = (message) => void (process.connected && process.send(message))',
  "const listen = (handler) => process.on('message', handler)",
  "process.on('disconnect', () => process.exit(0))",
]

const workerShim = (transport: readonly string[]): string =>
  [
    ...transport,
    'globalThis.self = globalThis',
    'const scope = new EventTarget()',
    'self.addEventListener = (type, listener) => scope.addEventListener(type, listener)',
    'self.postMessage = send',
    'listen((data) => self.onmessage?.({ data }))',
    'const unprevented = (type, init) => {',
    '  const event = Object.assign(new Event(type, { cancelable: true }), init)',
    '  scope.dispatchEvent(event)',
    '  return !event.defaultPrevented',
    '}',
    "process.on('uncaughtException', (error) => {",
    "  if (unprevented('error', { error, message: `Uncaught ${error}` })) send({ uncaught: String(error) })",
    '})',
    "process.on('unhandledRejection', (reason, promise) => {",
    "  if (unprevented('unhandledrejection', { reason, promise })) send({ unhandled: String(reason) })",
    '})',
    'globalThis.fetch = async (url) => {',
    '  send({ fetched: String(url) })',
    '  const delay = Number(globalThis.docstermFetchDelay ?? 0)',
    '  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))',
    "  return new Response('', { status: 404 })",
    '}',
  ].join('\n')

const JSPI_PROBE = "process.exit(typeof WebAssembly.Suspending === 'function' ? 0 : 1)"
const JSPI_ARGS = [[], ['--experimental-wasm-jspi']].find(
  (args) => spawnSync(process.execPath, [...args, '-e', JSPI_PROBE]).status === 0,
)
const JSPI_REQUIRED = Number(process.versions.node.split('.')[0]) >= 24
const JSPI_SUITE =
  JSPI_ARGS === undefined && !JSPI_REQUIRED
    ? `pyodide backend Ctrl+C with stack switching (skipped: Node ${process.versions.node} has no WebAssembly.Suspending, even with --experimental-wasm-jspi)`
    : 'pyodide backend Ctrl+C with stack switching and without cross-origin isolation'

interface Probe {
  workers: number
  terminated: number
  errors: unknown[]
  unhandled: string[]
  fetched: string[]
}

const newProbe = (): Probe => ({ workers: 0, terminated: 0, errors: [], unhandled: [], fetched: [] })

const report = (data: unknown, key: string): string | null => {
  if (typeof data !== 'object' || data === null || !(key in data)) return null
  return String((data as Record<string, unknown>)[key])
}

class WorkerErrorEvent extends Event {
  readonly colno = 0
  readonly filename = ''
  readonly lineno = 0

  constructor(
    readonly message: string,
    readonly error: unknown = undefined,
  ) {
    super('error', { cancelable: true })
  }
}

const deliver = (probe: Probe, adapter: PyodideWorker, data: unknown): void => {
  const fetched = report(data, 'fetched')
  const uncaught = report(data, 'uncaught')
  const unhandled = report(data, 'unhandled')
  if (fetched !== null) probe.fetched.push(fetched)
  else if (unhandled !== null) probe.unhandled.push(unhandled)
  else if (uncaught !== null) {
    probe.errors.push(uncaught)
    adapter.onerror?.(new WorkerErrorEvent(`Uncaught ${uncaught}`))
  } else adapter.onmessage?.(new MessageEvent('message', { data }))
}

const failed = (probe: Probe, adapter: PyodideWorker, error: Error): void => {
  probe.errors.push(error)
  adapter.onerror?.(new WorkerErrorEvent(error.message, error))
}

const nodeWorkers =
  (probe: Probe) =>
  (source: string): PyodideWorker => {
    const shimmed = `${workerShim(THREAD_TRANSPORT)}\n${source}`
    const worker = new NodeWorker(new URL(`data:text/javascript,${encodeURIComponent(shimmed)}`))
    probe.workers += 1
    const adapter: PyodideWorker = {
      onmessage: null,
      onerror: null,
      postMessage: (message) => worker.postMessage(message),
      terminate: () => {
        probe.terminated += 1
        void worker.terminate()
      },
    }
    worker.on('message', (data: unknown) => deliver(probe, adapter, data))
    worker.on('error', (error: Error) => failed(probe, adapter, error))
    return adapter
  }

const jspiProcesses =
  (probe: Probe) =>
  (source: string): PyodideWorker => {
    const args = [...(JSPI_ARGS ?? []), '--input-type=module', '-e', `${workerShim(PROCESS_TRANSPORT)}\n${source}`]
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    probe.workers += 1
    const adapter: PyodideWorker = {
      onmessage: null,
      onerror: null,
      postMessage: (message) => {
        if (child.connected) child.send(message as Serializable)
      },
      terminate: () => {
        probe.terminated += 1
        child.kill()
      },
    }
    child.on('message', (data: unknown) => deliver(probe, adapter, data))
    child.on('error', (error: Error) => failed(probe, adapter, error))
    return adapter
  }

interface RecordingHost extends BackendHost {
  writes: string[]
}

const recordingHost = (locale?: Locale): RecordingHost => {
  const writes: string[] = []
  return { writes, write: (text) => void writes.push(text), locale }
}

interface Captured {
  text: string
  exitCode: number
}

const capture = async (
  backend: SimpleBackend,
  code: string,
  options: { locale?: Locale; signal?: AbortSignal } = {},
): Promise<Captured> => {
  const chunks: string[] = []
  const result = await backend.run(code, {
    write: (text) => void chunks.push(text),
    signal: options.signal ?? new AbortController().signal,
    columns: 80,
    rows: 24,
    locale: options.locale,
  })
  return { text: chunks.join('') + result.output, exitCode: result.exitCode }
}

const numberedText = (text: string): string => text.replace(/<python-input-\d+>/g, '<python-input-N>')

const numbered = (captured: Captured): Captured => ({ ...captured, text: numberedText(captured.text) })

const hostWritesAfter = async (host: RecordingHost, seen: number): Promise<string[]> => {
  await vi.waitFor(
    () => {
      if (host.writes.length === seen) throw new Error('no host output yet')
    },
    { timeout: 5000, interval: 20 },
  )
  return host.writes.slice(seen).map(numberedText)
}

const abortAfter = (backend: SimpleBackend, code: string, delay: number): Promise<Captured> => {
  const controller = new AbortController()
  const pending = capture(backend, code, { signal: controller.signal })
  setTimeout(() => controller.abort(), delay)
  return pending
}

const abortWhen = async (backend: SimpleBackend, code: string, marker: string): Promise<Captured> => {
  const controller = new AbortController()
  const chunks: string[] = []
  const pending = backend.run(code, {
    write: (text) => void chunks.push(text),
    signal: controller.signal,
    columns: 80,
    rows: 24,
  })
  await vi.waitFor(
    () => {
      if (!chunks.join('').includes(marker)) throw new Error(`no ${JSON.stringify(marker)} yet`)
    },
    { timeout: 10_000, interval: 5 },
  )
  controller.abort()
  const result = await pending
  return { text: chunks.join('') + result.output, exitCode: result.exitCode }
}

const realBackend = (probe: Probe, options: PyodideBackendOptions = {}) =>
  createPyodideBackend({ indexURL: INDEX_URL, createWorker: nodeWorkers(probe), ...options })

const AWAITING_HANDLER = [
  'import asyncio, time',
  'try:',
  "    print('looping')",
  '    while True:',
  '        time.sleep(0.01)',
  'except KeyboardInterrupt:',
  "    print('handler start')",
  '    await asyncio.sleep(0.2)',
  '    time.sleep(0.05)',
  "    print('cleanup done')",
].join('\n')

const SELF_SIGNAL_THEN_AWAIT = [
  'import asyncio, signal',
  'try:',
  '    signal.raise_signal(signal.SIGINT)',
  'except KeyboardInterrupt:',
  "    print('simulated')",
  'await asyncio.sleep(30)',
].join('\n')

const SLEEP_PROBE = [
  'import time',
  "for value in (-1, -0.5, float('nan'), '1', None, 2**70, float('inf'), False, 0):",
  '    try:',
  '        time.sleep(value)',
  "        print('ok')",
  '    except Exception as error:',
  "        print(f'{type(error).__name__}: {error}')",
].join('\n')

const SLEEP_VERDICTS = [
  'ValueError: sleep length must be non-negative',
  'ValueError: sleep length must be non-negative',
  'ValueError: Invalid value NaN (not a number)',
  "TypeError: 'str' object cannot be interpreted as an integer or float",
  "TypeError: 'NoneType' object cannot be interpreted as an integer or float",
  'OverflowError: timestamp too large to convert to C PyTime_t',
  'OverflowError: timestamp out of range for platform time_t',
  'ok',
  'ok',
  '',
].join('\n')

const OFFLINE_MICROPIP = [
  'Loading micropip',
  `Didn't find package micropip-0.11.1-py3-none-any.whl locally, attempting to load from ${CDN}`,
  'Failed to load micropip',
  'The following error occurred while loading micropip:',
  `Failed to load '${MICROPIP_WHEEL}': request failed.`,
  '',
].join('\n')

describe('pyodide backend REPL', () => {
  const probe = newProbe()
  const host = recordingHost()
  const backend = realBackend(probe)
  let booted: { writes: string[]; fetched: string[] } | null = null

  beforeAll(async () => {
    await backend.init(host)
    booted = { writes: [...host.writes], fetched: [...probe.fetched] }
  }, BOOT_TIMEOUT)
  afterAll(() => {
    const escaped = [probe.errors, probe.unhandled]
    backend.dispose()
    expect(escaped).toEqual([[], []])
  })

  it('prints the loaded runtime version and preloads micropip from the package index', () => {
    expect(booted).toEqual({ writes: [BANNER], fetched: [MICROPIP_WHEEL] })
  })

  it('shows expression results with repr()', async () => {
    const cases: Array<[string, string]> = [
      ['True', 'True\n'],
      ['1.0', '1.0\n'],
      ["'abc'", "'abc'\n"],
      ["float('nan')", 'nan\n'],
      ['1e20', '1e+20\n'],
      ["'a\\nb'", "'a\\nb'\n"],
      ['[1, 2.5]', '[1, 2.5]\n'],
      ['None', ''],
      ['1 + 1;', '2\n'],
      ['[1,\n 2];', '[1, 2]\n'],
      ['semi = 5', ''],
      ['semi;  # quiet?', '5\n'],
    ]
    for (const [code, text] of cases) {
      expect([code, await capture(backend, code)]).toEqual([code, { text, exitCode: 0 }])
    }
  }, RUN_TIMEOUT)

  it('echoes expressions inside a top-level for/if/with like the CPython REPL', async () => {
    const context = [
      'import contextlib',
      '@contextlib.asynccontextmanager',
      'async def ctx():',
      '    yield 7',
      '',
    ].join('\n')
    const cases: Array<[string, string]> = [
      ['for i in range(3): i\n', '0\n1\n2\n'],
      ['if True: 42\n', '42\n'],
      [context, ''],
      ['async with ctx() as value:\n    value\n', '7\n'],
      ['x = 1\n2\n3', '3\n'],
      ['1; 2', '2\n'],
      ['def f():\n    1\n', ''],
      ['f()', ''],
    ]
    for (const [code, text] of cases) {
      expect([code, await capture(backend, code)]).toEqual([code, { text, exitCode: 0 }])
    }
  }, RUN_TIMEOUT)

  it('keeps the last shown value in _', async () => {
    expect(await capture(backend, '6 * 7')).toEqual({ text: '42\n', exitCode: 0 })
    expect(await capture(backend, 'x = 5')).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, '_ + 1')).toEqual({ text: '43\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('keeps output without a trailing newline in the same command', async () => {
    expect(await capture(backend, "print('a', end='')")).toEqual({ text: 'a', exitCode: 0 })
    expect(await capture(backend, "import sys; sys.stdout.write('no newline')")).toEqual({
      text: 'no newline10\n',
      exitCode: 0,
    })
  }, RUN_TIMEOUT)

  it('keeps sys.stdout a CPython-like text stream whose raw bytes stay in the command', async () => {
    expect(
      await capture(backend, 'import sys; sys.stdout, sys.stderr is sys.__stderr__, sys.stdout.isatty(), sys.stdout.buffer'),
    ).toEqual({
      text: "(<_io.TextIOWrapper name='<stdout>' mode='w' encoding='utf-8'>, True, False, <_io.BufferedWriter name='<stdout>'>)\n",
      exitCode: 0,
    })
    expect(await capture(backend, "import sys; sys.stdout.buffer.write(b'raw bytes\\n'); sys.stdout.flush()")).toEqual({
      text: 'raw bytes\n',
      exitCode: 0,
    })
    expect(await capture(backend, "sys.stdout.reconfigure(errors='replace'); print('after reconfigure')")).toEqual({
      text: 'after reconfigure\n',
      exitCode: 0,
    })
  }, RUN_TIMEOUT)

  it('streams lines while the command is still running', async () => {
    const chunks: Array<[string, number]> = []
    const result = await backend.run("import asyncio\nprint('start')\nawait asyncio.sleep(0.4)\nprint('end')", {
      write: (text) => void chunks.push([text, performance.now()]),
      signal: new AbortController().signal,
      columns: 80,
      rows: 24,
    })
    const finished = performance.now()
    expect([result, chunks.map(([text]) => text)]).toEqual([{ output: '', exitCode: 0 }, ['start\n', 'end\n']])
    expect(finished - (chunks[0]?.[1] ?? finished)).toBeGreaterThan(300)
  }, RUN_TIMEOUT)

  it('returns all output when the caller gives no run context', async () => {
    expect(await backend.run('print(1); 2')).toEqual({ output: '1\n2', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('asks for more lines until a block is complete', async () => {
    expect(backend.prompt).toBe('>>> ')
    expect(backend.continuationPrompt).toBe('... ')
    const checks: Array<[string, boolean]> = [
      ['def f():', false],
      ['def f():\n  return 1', false],
      ['def f():\n  return 1\n', true],
      ['for i in range(2):\n    await asyncio.sleep(0)', false],
      ['1 +', true],
      ['pip install six', true],
      ['x = 1', true],
      ['z = 5\nfor i in range(2):', false],
      ['x = 1\ns = """abc', false],
      ['x = 1\ny = 2', true],
      ['z = 5\ndef f(:\n  pass', true],
      ['if True:\n    a = 1\nfor i in range(2):\n    print(i)', false],
      ['if True:\n    a = 1\nfor i in range(2):\n    print(i)\n', true],
      ['if True:\n    a = 1\n@staticmethod\ndef g():\n    pass', false],
      ['def f():\n  return 1\nx = 5', true],
    ]
    for (const [source, complete] of checks) {
      expect([source, await backend.isComplete?.(source)]).toEqual([source, complete])
    }
    expect(await capture(backend, 'def f():\n  return 1\n')).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'f()')).toEqual({ text: '1\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('splits a PEP 8 class with a blank line between its methods into one piece that runs whole', async () => {
    const point = [
      'class Point:',
      '    def __init__(self, x):',
      '        self.x = x',
      '',
      '    def norm(self):',
      '        return abs(self.x)',
    ].join('\n')
    const pieces = await backend.split?.(`${point}\n\nPoint(-3).norm()\n`)
    expect(pieces).toEqual([point, 'Point(-3).norm()'])
    expect(await capture(backend, point)).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'Point(-3).norm()')).toEqual({ text: '3\n', exitCode: 0 })
    expect(await capture(backend, `${point}\n\nPoint(-4).norm()`)).toEqual({ text: '4\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('splits two statements into two pieces and keeps statements that share a line together', async () => {
    expect(await backend.split?.('x = 1\ny = 2')).toEqual(['x = 1', 'y = 2'])
    expect(await backend.split?.('a = 1; b = 2\nc = (a,\n\n     b)\n')).toEqual(['a = 1; b = 2', 'c = (a,\n\n     b)'])
  }, RUN_TIMEOUT)

  it('keeps a decorator and the comments above a statement with it, and trailing comments with the last piece', async () => {
    const source = [
      'import functools',
      '',
      '# cached',
      '@functools.cache',
      '@functools.wraps(print)',
      'def f():',
      '    return 1',
      '',
      '',
      'f()  # one',
      '# the end',
      '',
    ].join('\n')
    expect(await backend.split?.(source)).toEqual([
      'import functools',
      '# cached\n@functools.cache\n@functools.wraps(print)\ndef f():\n    return 1',
      'f()  # one\n# the end',
    ])
  }, RUN_TIMEOUT)

  it('dedents an indented block before splitting it', async () => {
    expect(await backend.split?.('    x = 1\n    if x:\n\n        y = 2\n')).toEqual(['x = 1', 'if x:\n\n    y = 2'])
  }, RUN_TIMEOUT)

  it('keeps whitespace-only lines inside strings, removing only a common margin', async () => {
    expect(await backend.split?.('s = """a\n    \nb"""\nlen(s)')).toEqual(['s = """a\n    \nb"""', 'len(s)'])
    expect(await capture(backend, 's = """a\n    \nb"""')).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'len(s)')).toEqual({ text: '8\n', exitCode: 0 })
    expect(await backend.split?.('    t = """a\n      \n    b"""\n    len(t)\n')).toEqual(['t = """a\n  \nb"""', 'len(t)'])
  }, RUN_TIMEOUT)

  it('does not cut a block at a pip-like line inside a string', async () => {
    expect(await backend.split?.('pip install six\ndoc = """\npip install foo\n"""\n')).toEqual([
      'pip install six',
      'doc = """\npip install foo\n"""',
    ])
  }, RUN_TIMEOUT)

  it('splits the finished statements off an unfinished last one, which stays one piece', async () => {
    const cases: Array<[string, string[]]> = [
      ['z = 5\nfor i in range(2):', ['z = 5', 'for i in range(2):']],
      ['x = 1\n# loop\nfor i in range(2):\n', ['x = 1', '# loop\nfor i in range(2):']],
      ['x = 1\ns = """abc', ['x = 1', 's = """abc']],
      ['pip install six\n@property\ndef f(self):', ['pip install six', '@property\ndef f(self):']],
      ['x = 1\nif x:\n    a = 1\nelse:', ['x = 1', 'if x:\n    a = 1\nelse:']],
      ['for i in range(2):', ['for i in range(2):']],
      ['a = 1\nb = 1 + \\\n', ['a = 1', 'b = 1 + \\']],
      ['a = 1\nif a:\n    b = 1 + \\\n\n', ['a = 1', 'if a:\n    b = 1 + \\']],
    ]
    for (const [text, pieces] of cases) {
      expect([text, await backend.split?.(text)]).toEqual([text, pieces])
    }
  }, RUN_TIMEOUT)

  it('gives a block with a syntax error back as one dedented piece without blank lines around it', async () => {
    const cases: Array<[string, string[]]> = [
      ['x = 1\ndef f(:\n    pass\n', ['x = 1\ndef f(:\n    pass']],
      ['    def f(:\n        return 1\n    f()\n', ['def f(:\n    return 1\nf()']],
      ['\n\n    def f(:\n\n        pass\n\n', ['def f(:\n\n    pass']],
    ]
    for (const [text, pieces] of cases) {
      expect([text, await backend.split?.(text)]).toEqual([text, pieces])
    }
  }, RUN_TIMEOUT)

  it('answers an empty list for a text of spaces Python does not accept and nothing else', async () => {
    expect(await backend.split?.(' \n ')).toEqual([])
    expect(await backend.split?.(' \n\n \n')).toEqual([])
  }, RUN_TIMEOUT)

  it('splits a long block that does not parse or ends unfinished about as fast as a valid block of the same size', async () => {
    const size = 400
    const assignments = Array.from({ length: size }, (_, index) => `v${index} = ${index}`)
    const rows = Array.from({ length: size }, (_, index) => `${index},`)
    const valid = assignments.join('\n')
    const blocks: Array<[string, string, string[]]> = [
      ['wrong first line', valid.replace('v0 = 0', 'v0 = = 0'), [valid.replace('v0 = 0', 'v0 = = 0')]],
      ['open bracket', ['a = 1', 'data = [', ...rows].join('\n'), ['a = 1', ['data = [', ...rows].join('\n')]],
      ['unfinished last', [...assignments, 'for i in range(2):'].join('\n'), [...assignments, 'for i in range(2):']],
    ]
    for (const [name, text, pieces] of blocks) {
      expect([name, await backend.split?.(text)]).toEqual([name, pieces])
      const ratio = await excess(
        async () => backend.split?.(text),
        async () => backend.split?.(valid),
        10,
        20,
      )
      expect(ratio, name).toBeLessThan(1)
    }
  }, 120_000)

  it('keeps pip commands as pieces of their own', async () => {
    expect(await backend.split?.('pip install six\nimport sys\n%pip install -q attrs\nsys.version_info > (3,)')).toEqual([
      'pip install six',
      'import sys',
      '%pip install -q attrs',
      'sys.version_info > (3,)',
    ])
    expect(await backend.split?.('# install the dependency first\npip install six\nimport six\n')).toEqual([
      '# install the dependency first\npip install six',
      'import six',
    ])
    expect(await backend.split?.('import sys\npip install six\n# done\n')).toEqual(['import sys', 'pip install six\n# done'])
  }, RUN_TIMEOUT)

  it('prints a compiler warning once, from the command and not from the completeness or import checks', async () => {
    const seen = host.writes.length
    expect(await backend.isComplete?.('"\\d"')).toBe(true)
    expect(numbered(await capture(backend, '"\\d"'))).toEqual({
      text: [
        '<python-input-N>:1: SyntaxWarning: "\\d" is an invalid escape sequence. Such sequences will not work in the future. Did you mean "\\\\d"? A raw string is also an option.',
        '  "\\d"',
        "'\\\\d'",
        '',
      ].join('\n'),
      exitCode: 0,
    })
    expect(host.writes.length).toBe(seen)
  }, RUN_TIMEOUT)

  it('ends exit(), quit() and sys.exit(n) with their code and no traceback', async () => {
    const cases: Array<[string, Captured]> = [
      ['exit()', { text: '', exitCode: 0 }],
      ['quit()', { text: '', exitCode: 0 }],
      ['import sys; sys.exit(3)', { text: '', exitCode: 3 }],
      ['sys.exit(0)', { text: '', exitCode: 0 }],
      ['sys.exit(False)', { text: '', exitCode: 0 }],
      ['sys.exit(True)', { text: '', exitCode: 1 }],
      ['sys.exit(256)', { text: '', exitCode: 0 }],
      ['sys.exit(-1)', { text: '', exitCode: 255 }],
      ['sys.exit(2**64)', { text: '', exitCode: 255 }],
      ["sys.exit('bye')", { text: 'bye\n', exitCode: 1 }],
      ['raise SystemExit', { text: '', exitCode: 0 }],
    ]
    for (const [code, expected] of cases) {
      const captured = await capture(backend, code)
      expect([code, captured, typeof captured.exitCode]).toEqual([code, expected, 'number'])
    }
    expect(await capture(backend, 'sys.stdin.closed, repr(exit), repr(quit)')).toEqual({
      text: "(False, 'Use exit() to exit', 'Use quit() to exit')\n",
      exitCode: 0,
    })
    expect(probe.errors).toEqual([])
  }, RUN_TIMEOUT)

  it('prints the traceback of a KeyboardInterrupt that user code raises and exits with 130', async () => {
    expect(numbered(await capture(backend, 'raise KeyboardInterrupt'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    raise KeyboardInterrupt',
        'KeyboardInterrupt',
        '',
      ].join('\n'),
      exitCode: 130,
    })
    await capture(backend, "def stop():\n    raise KeyboardInterrupt('stopped by the code')\n")
    expect(numbered(await capture(backend, 'stop()'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    stop()',
        '    ~~~~^^',
        '  File "<python-input-N>", line 2, in stop',
        "    raise KeyboardInterrupt('stopped by the code')",
        'KeyboardInterrupt: stopped by the code',
        '',
      ].join('\n'),
      exitCode: 130,
    })
  }, RUN_TIMEOUT)

  it('prints CPython tracebacks without runtime frames', async () => {
    expect(numbered(await capture(backend, '1/0'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    1/0',
        '    ~^~',
        'ZeroDivisionError: division by zero',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(numbered(await capture(backend, '1 +'))).toEqual({
      text: ['  File "<python-input-N>", line 1', '    1 +', '       ^', 'SyntaxError: invalid syntax', ''].join('\n'),
      exitCode: 1,
    })
    await capture(backend, 'def g():\n    return 1 / 0\n')
    expect(numbered(await capture(backend, 'g()'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    g()',
        '    ~^^',
        '  File "<python-input-N>", line 2, in g',
        '    return 1 / 0',
        '           ~~^~~',
        'ZeroDivisionError: division by zero',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    await capture(backend, 'class R:\n    def __repr__(self):\n        raise ValueError("bad repr")\n')
    expect(numbered(await capture(backend, 'R()'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    R()',
        '    ~^^',
        '  File "<python-input-N>", line 3, in __repr__',
        '    raise ValueError("bad repr")',
        'ValueError: bad repr',
        '',
      ].join('\n'),
      exitCode: 1,
    })
  }, RUN_TIMEOUT)

  it('uses a replaced sys.excepthook and sets sys.last_exc like the CPython REPL', async () => {
    expect(numbered(await capture(backend, '1/0'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    1/0',
        '    ~^~',
        'ZeroDivisionError: division by zero',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(
      await capture(
        backend,
        'import sys\nsys.last_exc.__class__.__name__, sys.last_type.__name__, sys.last_value is sys.last_exc, sys.last_traceback is sys.last_exc.__traceback__, sys.last_traceback.tb_frame.f_code.co_name',
      ),
    ).toEqual({ text: "('ZeroDivisionError', 'ZeroDivisionError', True, True, '<module>')\n", exitCode: 0 })
    expect(await capture(backend, 'sys.excepthook = lambda *a: print("HOOKED", a[0].__name__)')).toEqual({
      text: '',
      exitCode: 0,
    })
    expect(await capture(backend, '1/0')).toEqual({ text: 'HOOKED ZeroDivisionError\n', exitCode: 1 })
    expect(await capture(backend, 'sys.excepthook = lambda *a: 1/0')).toEqual({ text: '', exitCode: 0 })
    expect(numbered(await capture(backend, "raise ValueError('x')"))).toEqual({
      text: [
        'Error in sys.excepthook:',
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <lambda>',
        '    sys.excepthook = lambda *a: 1/0',
        `${' '.repeat(32)}~^~`,
        'ZeroDivisionError: division by zero',
        '',
        'Original exception was:',
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        "    raise ValueError('x')",
        'ValueError: x',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(await capture(backend, 'sys.excepthook = sys.__excepthook__')).toEqual({ text: '', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('shows a CancelledError from user code as a traceback, not as Ctrl+C', async () => {
    const awaited = 'import asyncio\nt = asyncio.ensure_future(asyncio.sleep(10))\nt.cancel()\nawait t'
    expect(numbered(await capture(backend, awaited))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 4, in <module>',
        '    await t',
        '  File "/lib/python314.zip/asyncio/tasks.py", line 687, in sleep',
        '    async def sleep(delay, result=None):',
        'asyncio.exceptions.CancelledError',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(numbered(await capture(backend, 'raise asyncio.CancelledError()'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    raise asyncio.CancelledError()',
        'asyncio.exceptions.CancelledError',
        '',
      ].join('\n'),
      exitCode: 1,
    })
  }, RUN_TIMEOUT)

  it('raises a clear localized error from input() instead of opening a dialog', async () => {
    expect(numbered(await capture(backend, "input('your name? ')"))).toEqual({
      text: [
        'your name? ',
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        "    input('your name? ')",
        '    ~~~~~^^^^^^^^^^^^^^^',
        'EOFError: reading input is not supported in this terminal',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(numbered(await capture(backend, 'input()', { locale: 'ru' }))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    input()',
        '    ~~~~~^^',
        'EOFError: чтение ввода в этом терминале не поддерживается',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(await capture(backend, 'import sys; sys.stdin.readline()')).toEqual({ text: "''\n", exitCode: 0 })
  }, RUN_TIMEOUT)

  it('installs requirements through micropip for pip install and %pip install', async () => {
    const fake = [
      'import sys, types',
      "fake = types.ModuleType('micropip')",
      'async def install(requirements, **options):',
      "    print('install', requirements, sorted(options.items()))",
      'fake.install = install',
      "fake.list = lambda: {'six': types.SimpleNamespace(name='six', version='1.17.0'), 'attrs': types.SimpleNamespace(name='attrs', version='25.4.0')}",
      "fake.uninstall = lambda packages, **options: print('uninstall', packages, sorted(options.items()))",
      "sys.modules['micropip'] = fake",
      '',
    ].join('\n')
    expect(await capture(backend, fake)).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'pip install six')).toEqual({
      text: "install ['six'] [('deps', True), ('pre', False), ('verbose', True)]\n",
      exitCode: 0,
    })
    expect(await capture(backend, 'pip install six  # the six package')).toEqual({
      text: "install ['six'] [('deps', True), ('pre', False), ('verbose', True)]\n",
      exitCode: 0,
    })
    for (const piece of ['# install the dependency first\npip install six', 'pip install six\n# done', '\n  # a\n\n!pip install six\n']) {
      expect([piece, await capture(backend, piece)]).toEqual([
        piece,
        { text: "install ['six'] [('deps', True), ('pre', False), ('verbose', True)]\n", exitCode: 0 },
      ])
    }
    expect(await capture(backend, 'pip3 install --user --no-cache-dir six', { locale: 'ru' })).toEqual({
      text: [
        'pip: --user в браузере ни на что не влияет, пропущен',
        'pip: --no-cache-dir в браузере ни на что не влияет, пропущен',
        "install ['six'] [('deps', True), ('pre', False), ('verbose', True)]",
        '',
      ].join('\n'),
      exitCode: 0,
    })
    expect(await capture(backend, '!pip3 install --disable-pip-version-check six')).toEqual({
      text: [
        'pip: --disable-pip-version-check has no effect in the browser, ignored',
        "install ['six'] [('deps', True), ('pre', False), ('verbose', True)]",
        '',
      ].join('\n'),
      exitCode: 0,
    })
    expect(await capture(backend, 'pip list')).toEqual({
      text: 'Package Version\n------- -------\nattrs   25.4.0\nsix     1.17.0\n',
      exitCode: 0,
    })
    expect(await capture(backend, 'pip show six attrs')).toEqual({
      text: 'Name: six\nVersion: 1.17.0\n---\nName: attrs\nVersion: 25.4.0\n',
      exitCode: 0,
    })
    expect(await capture(backend, 'pip show nope')).toEqual({
      text: 'WARNING: Package(s) not found: nope\n',
      exitCode: 1,
    })
    expect(await capture(backend, 'pip uninstall -y six')).toEqual({
      text: "uninstall ['six'] [('verbose', True)]\n",
      exitCode: 0,
    })
    expect(await capture(backend, 'pip show')).toEqual({
      text: 'ERROR: Please provide a package name or names.\n',
      exitCode: 1,
    })
    for (const line of ['pip uninstall', 'pip uninstall -y']) {
      expect([line, await capture(backend, line)]).toEqual([
        line,
        { text: 'ERROR: You must give at least one requirement to uninstall (see "pip help uninstall")\n', exitCode: 1 },
      ])
    }
    expect(await capture(backend, '%pip install -q --pre --no-deps -U a "b>=1"')).toEqual({
      text: "install ['a', 'b>=1'] [('deps', False), ('pre', True), ('verbose', False)]\n",
      exitCode: 0,
    })
    expect(await capture(backend, 'pip install --bogus x')).toEqual({
      text: 'ERROR: no such option: --bogus\n',
      exitCode: 2,
    })
    expect(await capture(backend, 'pip install')).toEqual({
      text: 'ERROR: You must give at least one requirement to install (see "pip help install")\n',
      exitCode: 1,
    })
    const failing = [
      'async def install(requirements, **options):',
      "    raise ValueError(\"Can't find a pure Python 3 wheel for: 'nope'\\nSee: https://pyodide.org\\n\")",
      'fake.install = install',
      '',
    ].join('\n')
    expect(await capture(backend, failing)).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'pip install nope')).toEqual({
      text: "ERROR: Can't find a pure Python 3 wheel for: 'nope'\nSee: https://pyodide.org\n",
      exitCode: 1,
    })
  }, RUN_TIMEOUT)

  it('loads micropip on demand for pip install and reports why it failed', async () => {
    expect(await capture(backend, "import sys; removed = sys.modules.pop('micropip', None)")).toEqual({
      text: '',
      exitCode: 0,
    })
    const before = probe.fetched.length
    expect(await capture(backend, 'pip install six')).toEqual({ text: OFFLINE_MICROPIP, exitCode: 1 })
    expect(probe.fetched.slice(before)).toEqual([MICROPIP_WHEEL])
  }, RUN_TIMEOUT)

  it('loads the Pyodide packages a command imports before running it', async () => {
    expect(await capture(backend, "import sys; removed = sys.modules.pop('micropip', None)")).toEqual({
      text: '',
      exitCode: 0,
    })
    expect(numbered(await capture(backend, 'import micropip'))).toEqual({
      text:
        OFFLINE_MICROPIP +
        [
          'Traceback (most recent call last):',
          '  File "<python-input-N>", line 1, in <module>',
          '    import micropip',
          "ModuleNotFoundError: No module named 'micropip'",
          '',
        ].join('\n'),
      exitCode: 1,
    })
  }, RUN_TIMEOUT)

  it('stays quiet about imported packages that are already loaded', async () => {
    expect(await capture(backend, "import pyodide_js; pyodide_js.loadedPackages.six = 'default channel'")).toEqual({
      text: '',
      exitCode: 0,
    })
    expect(numbered(await capture(backend, 'import six'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    import six',
        "ModuleNotFoundError: No module named 'six'",
        '',
      ].join('\n'),
      exitCode: 1,
    })
  }, RUN_TIMEOUT)

  it('caps a flood of prints at 1 MiB with a note and keeps the session', async () => {
    const note = 'output limit reached (1048576 characters), the rest is dropped\n'
    const printed = Array.from({ length: 200_000 }, (_, index) => `${index}\n`).join('').slice(0, 1_048_576)
    expect(await capture(backend, 'for i in range(200000): print(i)')).toEqual({
      text: `${printed}${printed.endsWith('\n') ? '' : '\n'}${note}`,
      exitCode: 0,
    })
    expect(await capture(backend, "'x' * 10_000_000")).toEqual({ text: `'${'x'.repeat(1_048_575)}\n${note}`, exitCode: 0 })
    expect(await capture(backend, '1 + 1')).toEqual({ text: '2\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('time.sleep rejects negative, non-number and out-of-range delays like CPython 3.14', async () => {
    expect(await capture(backend, SLEEP_PROBE)).toEqual({ text: SLEEP_VERDICTS, exitCode: 0 })
  }, RUN_TIMEOUT)

  it("time.sleep fails with the same errors as the runtime's own time.sleep", async () => {
    const code = [
      'import time',
      "values = (-1, -0.5, float('nan'), '1', None, 2**70, -2**70, 2**63, float('inf'), float('-inf'), 1e300, -1e300)",
      'def failure(call, value):',
      '    try:',
      '        call(value)',
      '    except Exception as error:',
      "        return f'{type(error).__name__}: {error}'",
      'import pyodide.webloop',
      'native = pyodide.webloop._orig_sleep',
      '[(value, failure(time.sleep, value)) for value in values if failure(time.sleep, value) != failure(native, value)]',
    ].join('\n')
    expect(await capture(backend, code)).toEqual({ text: '[]\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('runs in a worker realm that cannot reach page globals or the DOM', async () => {
    vi.stubGlobal('docstermPageSecret', 'sk-page-secret')
    try {
      expect(
        await capture(backend, "import js; getattr(js, 'docstermPageSecret', None), getattr(js, 'document', None)"),
      ).toEqual({ text: '(None, None)\n', exitCode: 0 })
    } finally {
      vi.unstubAllGlobals()
    }
  }, RUN_TIMEOUT)

  it('describes the environment for AI prompts', () => {
    expect(backend.describe?.()).toBe(`Python 3.14.2 on Pyodide 314.0.7: ${DESCRIPTION_EN}`)
  })

  it('sends output that arrives after a command ended to the host', async () => {
    const code = [
      'import asyncio',
      'async def later():',
      '    await asyncio.sleep(0.2)',
      "    print('late')",
      'background = asyncio.ensure_future(later())',
      '',
    ].join('\n')
    const seen = host.writes.length
    expect(await capture(backend, code)).toEqual({ text: '', exitCode: 0 })
    expect(await hostWritesAfter(host, seen)).toEqual(['late\n'])
  }, RUN_TIMEOUT)

  it('ends a background task that calls sys.exit without printing runtime frames', async () => {
    const seen = host.writes.length
    const code = [
      'import asyncio, sys',
      'async def f():',
      '    sys.exit(3)',
      't = asyncio.ensure_future(f())',
      'await asyncio.sleep(0.05)',
      "print('after')",
    ].join('\n')
    expect(await capture(backend, code)).toEqual({ text: 'after\n', exitCode: 0 })
    expect(await capture(backend, 't.done(), type(t.exception()).__name__, t.exception().code')).toEqual({
      text: "(True, 'SystemExit', 3)\n",
      exitCode: 0,
    })
    expect(await capture(backend, "del t\nimport gc\ngc.collect()\nprint('collected')")).toEqual({
      text: 'collected\n',
      exitCode: 0,
    })
    expect([host.writes.slice(seen), probe.errors, probe.unhandled]).toEqual([[], [], []])
  }, RUN_TIMEOUT)

  it('prints an exception raised in a JS callback and keeps every variable', async () => {
    expect(await capture(backend, "kept = 'v'")).toEqual({ text: '', exitCode: 0 })
    const seen = host.writes.length
    const code = [
      'from js import setTimeout',
      'from pyodide.ffi import create_once_callable',
      'timer = setTimeout(create_once_callable(lambda: 1/0), 50)',
    ].join('\n')
    expect(await capture(backend, code)).toEqual({ text: '', exitCode: 0 })
    expect(await hostWritesAfter(host, seen)).toEqual([
      [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 3, in <lambda>',
        '    timer = setTimeout(create_once_callable(lambda: 1/0), 50)',
        `${' '.repeat(52)}~^~`,
        'ZeroDivisionError: division by zero',
        '',
      ].join('\n'),
    ])
    expect(await capture(backend, 'kept')).toEqual({ text: "'v'\n", exitCode: 0 })
    expect([probe.workers, probe.errors]).toEqual([1, []])
  }, RUN_TIMEOUT)

  it('prints a failed coroutine that a JS callback started and nobody awaited', async () => {
    const seen = host.writes.length
    const code = [
      'from js import setTimeout',
      'from pyodide.ffi import create_once_callable',
      'async def later():',
      "    raise ValueError('later')",
      'timer = setTimeout(create_once_callable(later), 50)',
    ].join('\n')
    expect(await capture(backend, code)).toEqual({ text: '', exitCode: 0 })
    expect(await hostWritesAfter(host, seen)).toEqual([
      [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 4, in later',
        "    raise ValueError('later')",
        'ValueError: later',
        '',
      ].join('\n'),
    ])
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)
})

describe('pyodide backend Ctrl+C without cross-origin isolation', () => {
  const probe = newProbe()
  const host = recordingHost()
  const backend = realBackend(probe, { packages: [] })

  beforeAll(() => backend.init(host), BOOT_TIMEOUT)
  afterAll(() => backend.dispose())

  it('runs one command at a time so each gets only its own output', async () => {
    const first = capture(backend, "import asyncio\nawait asyncio.sleep(0.3)\nprint('first')")
    const second = capture(backend, "print('second'); 7 * 6")
    expect(await first).toEqual({ text: 'first\n', exitCode: 0 })
    expect(await second).toEqual({ text: 'second\n42\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('answers an already aborted signal without running the command', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await capture(backend, 'ran = True', { signal: controller.signal })).toEqual({ text: '', exitCode: 130 })
    expect(numbered(await capture(backend, 'ran'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    ran',
        "NameError: name 'ran' is not defined",
        '',
      ].join('\n'),
      exitCode: 1,
    })
  }, RUN_TIMEOUT)

  it('cancels an awaiting command and keeps the session', async () => {
    const [seen, workers] = [host.writes.length, probe.workers]
    expect(await capture(backend, "kept = 'state'")).toEqual({ text: '', exitCode: 0 })
    const controller = new AbortController()
    const started = performance.now()
    const pending = capture(backend, "import asyncio\nawait asyncio.sleep(30)\nprint('old')", {
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 50)
    expect(await pending).toEqual({ text: '', exitCode: 130 })
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(
      await capture(backend, "print('second starts'); await asyncio.sleep(0.2); print('second ends'); 7 * 6"),
    ).toEqual({ text: 'second starts\nsecond ends\n42\n', exitCode: 0 })
    expect(await capture(backend, 'kept')).toEqual({ text: "'state'\n", exitCode: 0 })
    expect([host.writes.slice(seen), probe.workers - workers]).toEqual([[], 0])
  }, RUN_TIMEOUT)

  it('shows what a finally block prints when Ctrl+C cancels an awaiting command, and nothing printed before', async () => {
    const seen = host.writes.length
    const code = [
      'import asyncio',
      "print('before')",
      'try:',
      '    await asyncio.sleep(30)',
      'finally:',
      "    print('cleaned up')",
    ].join('\n')
    expect(await abortWhen(backend, code, 'before\n')).toEqual({ text: 'before\n', exitCode: 130 })
    expect(await hostWritesAfter(host, seen)).toEqual(['cleaned up\n'])
  }, RUN_TIMEOUT)

  it('lets a finally block sleep after Ctrl+C cancels an await, without a second interrupt', async () => {
    const seen = host.writes.length
    const code = [
      'import asyncio, time',
      'try:',
      "    print('waiting')",
      '    await asyncio.sleep(30)',
      'finally:',
      "    print('f start')",
      '    time.sleep(0.1)',
      "    print('f done')",
    ].join('\n')
    expect(await abortWhen(backend, code, 'waiting\n')).toEqual({ text: 'waiting\n', exitCode: 130 })
    expect(host.writes.slice(seen)).toEqual(['f start\n', 'f done\n'])
  }, RUN_TIMEOUT)

  it('cancels an await in place after the program raised and caught a SIGINT itself', async () => {
    const [seen, workers] = [host.writes.length, probe.workers]
    expect(await capture(backend, 'kept_after_signal = 1')).toEqual({ text: '', exitCode: 0 })
    expect(await abortWhen(backend, SELF_SIGNAL_THEN_AWAIT, 'simulated\n')).toEqual({ text: 'simulated\n', exitCode: 130 })
    expect(await capture(backend, 'kept_after_signal')).toEqual({ text: '1\n', exitCode: 0 })
    expect([host.writes.slice(seen), probe.workers - workers]).toEqual([[], 0])
    expect(numbered(await capture(backend, 'signal.raise_signal(signal.SIGINT)'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    signal.raise_signal(signal.SIGINT)',
        '    ~~~~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^',
        'KeyboardInterrupt',
        '',
      ].join('\n'),
      exitCode: 130,
    })
  }, RUN_TIMEOUT)

  it('restarts a busy runtime on Ctrl+C while the page stays responsive', async () => {
    const [seen, workers, terminated] = [host.writes.length, probe.workers, probe.terminated]
    expect(await capture(backend, 'restart_marker = 1')).toEqual({ text: '', exitCode: 0 })
    const controller = new AbortController()
    let settled = false
    const pending = capture(backend, 'while True: pass', { signal: controller.signal }).finally(() => {
      settled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(settled).toBe(false)
    controller.abort()
    expect(await pending).toEqual({ text: '', exitCode: 130 })
    expect(host.writes.slice(seen)).toEqual([RESTARTED])
    expect(numbered(await capture(backend, 'restart_marker'))).toEqual({
      text: [
        'Traceback (most recent call last):',
        '  File "<python-input-N>", line 1, in <module>',
        '    restart_marker',
        "NameError: name 'restart_marker' is not defined",
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect(await capture(backend, '1 + 1')).toEqual({ text: '2\n', exitCode: 0 })
    expect([probe.workers - workers, probe.terminated - terminated, probe.errors]).toEqual([1, 1, []])
  }, RUN_TIMEOUT)

  it('asks the restarted runtime whether a block typed right after Ctrl+C is complete', async () => {
    const workers = probe.workers
    const controller = new AbortController()
    const pending = capture(backend, 'while True: pass', { signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 100))
    controller.abort()
    const verdicts = Promise.all([
      backend.isComplete?.('def f():'),
      backend.isComplete?.('def f():\n  return 1'),
      backend.isComplete?.('def f():\n  return 1\n'),
    ])
    expect(await pending).toEqual({ text: '', exitCode: 130 })
    expect(await verdicts).toEqual([false, false, true])
    expect(await capture(backend, 'def f():\n  return 1\n')).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'f()')).toEqual({ text: '1\n', exitCode: 0 })
    expect([probe.workers - workers, probe.errors]).toEqual([1, []])
  }, RUN_TIMEOUT)
})

describe('pyodide backend Ctrl+C under cross-origin isolation', () => {
  const probe = newProbe()
  const host = recordingHost()
  let backend: SimpleBackend

  beforeAll(async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    backend = realBackend(probe, { packages: [] })
    await backend.init(host)
    expect(await capture(backend, 'state = 41')).toEqual({ text: '', exitCode: 0 })
  }, BOOT_TIMEOUT)
  afterAll(() => {
    backend.dispose()
    vi.unstubAllGlobals()
  })

  it('raises KeyboardInterrupt in a busy loop and keeps every variable', async () => {
    const controller = new AbortController()
    const pending = capture(backend, 'while True: pass', { signal: controller.signal })
    setTimeout(() => controller.abort(), 150)
    expect(await pending).toEqual({ text: '', exitCode: 130 })
    expect(await capture(backend, 'state + 1')).toEqual({ text: '42\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.terminated]).toEqual([[BANNER], 1, 0])
  }, RUN_TIMEOUT)

  it('cancels an awaiting command through the same Ctrl+C', async () => {
    const controller = new AbortController()
    const pending = capture(backend, 'import asyncio\nawait asyncio.sleep(5)', { signal: controller.signal })
    setTimeout(() => controller.abort(), 50)
    expect(await pending).toEqual({ text: '', exitCode: 130 })
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors]).toEqual([[BANNER], 1, []])
  }, RUN_TIMEOUT)

  const abortEach = async (code: string, delays: number[]): Promise<Captured[]> => {
    const results: Captured[] = []
    for (const delay of delays) {
      const controller = new AbortController()
      const pending = capture(backend, code, { signal: controller.signal })
      setTimeout(() => controller.abort(), delay)
      results.push(await pending)
    }
    return results
  }

  it('keeps the session when Ctrl+C lands while a loop awaits again and again', async () => {
    const delays = Array.from({ length: 24 }, (_, index) => 50 + index * 8)
    const code = 'import asyncio\nfor i in range(100000):\n    await asyncio.sleep(0.002)'
    expect(await abortEach(code, delays)).toEqual(delays.map(() => ({ text: '', exitCode: 130 })))
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, 60_000)

  it('keeps the session when Ctrl+C comes right after a busy loop starts', async () => {
    const delays = Array.from({ length: 52 }, (_, index) => 5 + (index % 26))
    expect(await abortEach('while True: pass', delays)).toEqual(delays.map(() => ({ text: '', exitCode: 130 })))
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, 60_000)

  it('interrupts a busy task that the command awaits', async () => {
    const code = [
      'import asyncio',
      'async def spin():',
      '    await asyncio.sleep(0)',
      '    while True: pass',
      'await asyncio.gather(spin())',
    ].join('\n')
    expect(await abortEach(code, [150])).toEqual([{ text: '', exitCode: 130 }])
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, RUN_TIMEOUT)

  it('interrupts a busy JS callback that the command started', async () => {
    const code = [
      'import asyncio',
      'from js import setTimeout',
      'from pyodide.ffi import create_once_callable',
      'def spin():',
      '    while True: pass',
      'timer = setTimeout(create_once_callable(spin), 0)',
      'await asyncio.sleep(10)',
    ].join('\n')
    expect(await abortEach(code, [150])).toEqual([{ text: '', exitCode: 130 }])
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, RUN_TIMEOUT)

  it('interrupts time.sleep in place and keeps every variable', async () => {
    const started = performance.now()
    expect(await abortEach('import time\ntime.sleep(30)', [150])).toEqual([{ text: '', exitCode: 130 }])
    expect(await abortEach('import time\nwhile True: time.sleep(0.01)', [150])).toEqual([{ text: '', exitCode: 130 }])
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(await capture(backend, "import time\ntime.sleep(0.12)\nprint('slept')")).toEqual({ text: 'slept\n', exitCode: 0 })
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, RUN_TIMEOUT)

  it('leaves a CPU-busy background task of an earlier command running when Ctrl+C stops an awaiting command', async () => {
    const spinner = [
      'import asyncio',
      'spins = 0',
      'async def spin():',
      '    global spins',
      '    while True:',
      '        await asyncio.sleep(0)',
      '        spins += 1',
      '        for _ in range(300000): pass',
      'bg = asyncio.ensure_future(spin())',
    ].join('\n')
    expect(await capture(backend, spinner)).toEqual({ text: '', exitCode: 0 })
    const awaiting = "asyncio.get_running_loop().call_soon(print, 'waiting')\nawait asyncio.sleep(5)"
    expect(await abortWhen(backend, awaiting, 'waiting')).toEqual({ text: 'waiting\n', exitCode: 130 })
    expect(await capture(backend, 'before = spins\nawait asyncio.sleep(0.3)\nbg.done(), spins > before')).toEqual({
      text: '(False, True)\n',
      exitCode: 0,
    })
    expect(await capture(backend, 'bg.cancel()')).toEqual({ text: 'True\n', exitCode: 0 })
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, RUN_TIMEOUT)

  it('never raises KeyboardInterrupt inside the asyncio or Pyodide event loop machinery', async () => {
    const code = [
      'import asyncio, signal, sys',
      'import pyodide.webloop',
      'handler = signal.getsignal(signal.SIGINT)',
      'def frame_in(filename):',
      "    scope = {'sys': sys}",
      "    exec(compile('def probe():\\n    return sys._getframe()\\n', filename, 'exec'), scope)",
      "    return scope['probe']()",
      'def verdict(filename):',
      '    try:',
      '        handler(signal.SIGINT, frame_in(filename))',
      '    except KeyboardInterrupt:',
      "        return 'raised'",
      "    return 'deferred'",
      "[verdict(name) for name in (asyncio.tasks.__file__, pyodide.webloop.__file__, '/lib/python3.14/json/decoder.py', '<python-input-0>')]",
    ].join('\n')
    expect(await capture(backend, code)).toEqual({ text: "['deferred', 'deferred', 'raised', 'raised']\n", exitCode: 0 })
  }, RUN_TIMEOUT)

  it("shows what a KeyboardInterrupt handler prints after Ctrl+C and reports the program's own status", async () => {
    const seen = host.writes.length
    const code = [
      'import time',
      'try:',
      "    print('looping')",
      '    while True:',
      '        time.sleep(0.01)',
      'except KeyboardInterrupt:',
      "    print('stopped by the reader')",
      '    handled = True',
    ].join('\n')
    expect(await abortWhen(backend, code, 'looping\n')).toEqual({ text: 'looping\n', exitCode: 0 })
    expect(await hostWritesAfter(host, seen)).toEqual(['stopped by the reader\n'])
    expect(await capture(backend, 'handled, state')).toEqual({ text: '(True, 41)\n', exitCode: 0 })
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)

  it('lets a CancelledError handler of an awaiting command await its cleanup after one Ctrl+C', async () => {
    const seen = host.writes.length
    const code = [
      'import asyncio',
      'try:',
      "    marker = asyncio.get_running_loop().call_soon(print, 'waiting')",
      '    await asyncio.sleep(30)',
      'except asyncio.CancelledError:',
      "    print('cancel handler')",
      '    await asyncio.sleep(0.3)',
      '    total = sum(i for i in range(300000))',
      "    print('cleanup done')",
      '    raise',
    ].join('\n')
    expect(await abortWhen(backend, code, 'waiting\n')).toEqual({ text: 'waiting\n', exitCode: 130 })
    expect(host.writes.slice(seen)).toEqual(['cancel handler\n', 'cleanup done\n'])
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)

  it('lets a KeyboardInterrupt handler that awaits finish after one Ctrl+C', async () => {
    const seen = host.writes.length
    expect(await abortWhen(backend, AWAITING_HANDLER, 'looping\n')).toEqual({ text: 'looping\n', exitCode: 0 })
    expect(host.writes.slice(seen)).toEqual(['handler start\n', 'cleanup done\n'])
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)

  it('lets a KeyboardInterrupt handler that awaits finish when the interrupt stops a busy loop', async () => {
    const seen = host.writes.length
    const code = [
      'import asyncio',
      'try:',
      "    print('looping')",
      '    while True: pass',
      'except KeyboardInterrupt:',
      "    print('handler start')",
      '    await asyncio.sleep(0.2)',
      "    print('cleanup done')",
    ].join('\n')
    expect(await abortWhen(backend, code, 'looping\n')).toEqual({ text: 'looping\n', exitCode: 0 })
    expect(host.writes.slice(seen)).toEqual(['handler start\n', 'cleanup done\n'])
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)

  it('cancels an await in place after the program raised and caught a SIGINT itself', async () => {
    const seen = host.writes.length
    expect(await abortWhen(backend, SELF_SIGNAL_THEN_AWAIT, 'simulated\n')).toEqual({ text: 'simulated\n', exitCode: 130 })
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([host.writes.slice(seen), probe.workers, probe.errors, probe.unhandled]).toEqual([[], 1, [], []])
  }, RUN_TIMEOUT)

  it('lets a CancelledError handler sleep after Ctrl+C cancels an await, without a second interrupt', async () => {
    const seen = host.writes.length
    const code = [
      'import asyncio, time',
      'try:',
      "    marker = asyncio.get_running_loop().call_soon(print, 'waiting')",
      '    await asyncio.sleep(30)',
      'except asyncio.CancelledError:',
      "    print('cancel start')",
      '    time.sleep(0.1)',
      "    print('cancel done')",
      '    raise',
    ].join('\n')
    expect(await abortWhen(backend, code, 'waiting\n')).toEqual({ text: 'waiting\n', exitCode: 130 })
    expect(host.writes.slice(seen)).toEqual(['cancel start\n', 'cancel done\n'])
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)
})

it.runIf(JSPI_REQUIRED)('finds WebAssembly.Suspending on Node 24 and later, so the stack switching suite always runs there', () => {
  expect(JSPI_ARGS).toBeDefined()
})

describe.runIf(JSPI_ARGS !== undefined || JSPI_REQUIRED)(JSPI_SUITE, () => {
  const probe = newProbe()
  const host = recordingHost()
  const backend = createPyodideBackend({ indexURL: INDEX_URL, packages: [], createWorker: jspiProcesses(probe) })

  beforeAll(async () => {
    await backend.init(host)
    expect(await capture(backend, 'state = 41\nfrom pyodide.ffi import can_run_sync\ncan_run_sync()')).toEqual({
      text: 'True\n',
      exitCode: 0,
    })
  }, BOOT_TIMEOUT)
  afterAll(() => backend.dispose())

  it('time.sleep rejects negative, non-number and out-of-range delays like CPython 3.14', async () => {
    expect(await capture(backend, SLEEP_PROBE)).toEqual({ text: SLEEP_VERDICTS, exitCode: 0 })
  }, RUN_TIMEOUT)

  it('interrupts time.sleep in place with a KeyboardInterrupt the code can catch', async () => {
    const code = ['import time', 'try:', '    time.sleep(30)', 'except KeyboardInterrupt:', '    caught = True'].join('\n')
    expect(await abortAfter(backend, code, 150)).toEqual({ text: '', exitCode: 0 })
    expect(await capture(backend, 'state, caught')).toEqual({ text: '(41, True)\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, RUN_TIMEOUT)

  it('interrupts asyncio.run in place and leaves the tasks of earlier commands running', async () => {
    const ticker = [
      'import asyncio',
      'ticks = 0',
      'async def tick():',
      '    global ticks',
      '    while True:',
      '        ticks += 1',
      '        await asyncio.sleep(0.01)',
      'ticker = asyncio.ensure_future(tick())',
    ].join('\n')
    expect(await capture(backend, ticker)).toEqual({ text: '', exitCode: 0 })
    const code = ['async def main():', '    while True:', '        await asyncio.sleep(0.01)', 'asyncio.run(main())'].join('\n')
    expect(await abortAfter(backend, code, 150)).toEqual({ text: '', exitCode: 130 })
    expect(await capture(backend, 'before = ticks\nawait asyncio.sleep(0.1)\nstate, ticks > before, ticker.done()')).toEqual({
      text: '(41, True, False)\n',
      exitCode: 0,
    })
    expect(await capture(backend, 'ticker.cancel()')).toEqual({ text: 'True\n', exitCode: 0 })
    expect([host.writes, probe.workers, probe.errors, probe.unhandled]).toEqual([[BANNER], 1, [], []])
  }, RUN_TIMEOUT)

  it('lets a KeyboardInterrupt handler that awaits finish after one Ctrl+C', async () => {
    const seen = host.writes.length
    expect(await abortWhen(backend, AWAITING_HANDLER, 'looping\n')).toEqual({ text: 'looping\n', exitCode: 0 })
    expect(host.writes.slice(seen)).toEqual(['handler start\n', 'cleanup done\n'])
    expect(await capture(backend, 'state')).toEqual({ text: '41\n', exitCode: 0 })
    expect([probe.workers, probe.errors, probe.unhandled]).toEqual([1, [], []])
  }, RUN_TIMEOUT)
})

describe('pyodide backend output ownership', () => {
  const probe = newProbe()
  const host = recordingHost()
  const backend = realBackend(probe, { packages: [] })

  beforeAll(() => backend.init(host), BOOT_TIMEOUT)
  afterAll(() => backend.dispose())

  it("starts with the dir() of CPython's REPL", async () => {
    expect(await capture(backend, 'dir()')).toEqual({
      text: "['__builtins__', '__doc__', '__loader__', '__name__', '__package__', '__spec__']\n",
      exitCode: 0,
    })
  }, RUN_TIMEOUT)

  it('shows late prints of an earlier command in the command that is running when they arrive', async () => {
    const code = [
      'import asyncio, sys',
      'async def later():',
      '    await asyncio.sleep(0.2)',
      "    print('late out')",
      "    print('late err', file=sys.stderr)",
      'background = asyncio.ensure_future(later())',
      '',
    ].join('\n')
    expect(await capture(backend, code)).toEqual({ text: '', exitCode: 0 })
    const seen = host.writes.length
    expect(await capture(backend, "import asyncio\nawait asyncio.sleep(0.5)\nprint('next')")).toEqual({
      text: 'late out\nlate err\nnext\n',
      exitCode: 0,
    })
    expect(host.writes.slice(seen)).toEqual([])
  }, RUN_TIMEOUT)

  it('applies outputLimit per command in the run locale, without counting the output of other commands', async () => {
    const small = realBackend(newProbe(), { packages: [], outputLimit: 8 })
    await small.init(recordingHost())
    try {
      expect(await capture(small, "print('abc'); print('defghij')", { locale: 'ru' })).toEqual({
        text: 'abc\ndefg\nдостигнут предел вывода (8 символов), остальное отброшено\n',
        exitCode: 0,
      })
      expect(await small.run("print('1234567')")).toEqual({ output: '1234567', exitCode: 0 })
      expect(await small.run("print('1234567'); print('more')")).toEqual({
        output: '1234567\noutput limit reached (8 characters), the rest is dropped',
        exitCode: 0,
      })
      expect(await small.run("print('1234567'); 1/0")).toEqual({
        output: '1234567\noutput limit reached (8 characters), the rest is dropped',
        exitCode: 1,
      })
      expect(await small.run("print('a' + '😀' * 5)")).toEqual({
        output: 'a😀😀😀\noutput limit reached (8 characters), the rest is dropped',
        exitCode: 0,
      })
    } finally {
      small.dispose()
    }
  }, BOOT_TIMEOUT)

  it('applies outputLimit to background output between commands, with one note to the host', async () => {
    const small = realBackend(newProbe(), { packages: [], outputLimit: 8 })
    const smallHost = recordingHost()
    await small.init(smallHost)
    try {
      const afterCommand = [
        'import asyncio',
        'command = asyncio.current_task()',
        'async def after_command():',
        '    while not command.done():',
        '        await asyncio.sleep(0)',
        '    await asyncio.sleep(0)',
      ]
      const flood = [
        ...afterCommand,
        'async def flood():',
        '    await after_command()',
        '    for i in range(5):',
        '        print(i)',
        '        await asyncio.sleep(0)',
        'flooding = asyncio.ensure_future(flood())',
      ].join('\n')
      const seen = smallHost.writes.length
      expect(await small.run(flood)).toEqual({ output: '', exitCode: 0 })
      await vi.waitFor(
        () => {
          if (!smallHost.writes.at(-1)?.startsWith('output limit')) throw new Error('no note yet')
        },
        { timeout: 5000, interval: 20 },
      )
      expect(await small.run('await flooding')).toEqual({ output: '', exitCode: 0 })
      expect(smallHost.writes.slice(seen)).toEqual([
        '0\n',
        '1\n',
        '2\n',
        '3\n',
        'output limit reached (8 characters), the rest is dropped\n',
      ])
      const later = [
        ...afterCommand,
        'async def late():',
        '    await after_command()',
        "    print('late')",
        'later = asyncio.ensure_future(late())',
      ].join('\n')
      expect(await small.run(later)).toEqual({ output: '', exitCode: 0 })
      expect(await hostWritesAfter(smallHost, seen + 5)).toEqual(['late\n'])
    } finally {
      small.dispose()
    }
  }, BOOT_TIMEOUT)

  it('keeps the output of the tasks a command awaits in that command', async () => {
    const code = [
      'import asyncio',
      'async def work(name):',
      '    await asyncio.sleep(0.05)',
      '    print(name)',
      "done = await asyncio.gather(work('a'), work('b'))",
    ].join('\n')
    const seen = host.writes.length
    expect(await capture(backend, code)).toEqual({ text: 'a\nb\n', exitCode: 0 })
    expect(host.writes.length).toBe(seen)
  }, RUN_TIMEOUT)

  it('sends package progress of a cancelled command to the host, never into the next command', async () => {
    expect(await capture(backend, 'import js; js.docstermFetchDelay = 400')).toEqual({ text: '', exitCode: 0 })
    const controller = new AbortController()
    const chunks: string[] = []
    const cancelled = backend.run('import six', {
      write: (text) => void chunks.push(text),
      signal: controller.signal,
      columns: 80,
      rows: 24,
    })
    await vi.waitFor(
      () => {
        if (!chunks.join('').includes("Didn't find package six")) throw new Error('six is not being fetched yet')
      },
      { timeout: 5000, interval: 10 },
    )
    controller.abort()
    expect(await cancelled).toEqual({ output: '', exitCode: 130 })
    const seen = host.writes.length
    expect(await capture(backend, "import asyncio\nawait asyncio.sleep(0.6)\nprint('next')")).toEqual({
      text: 'next\n',
      exitCode: 0,
    })
    expect(host.writes.slice(seen)).toEqual([
      'Failed to load six\n',
      'The following error occurred while loading six:\n',
      `Failed to load '${CDN}six-1.17.0-py2.py3-none-any.whl': request failed.\n`,
    ])
    expect([probe.errors, probe.unhandled]).toEqual([[], []])
  }, RUN_TIMEOUT)

  it('sends micropip loading progress of a cancelled pip install to the host, never into the next command', async () => {
    expect(await capture(backend, 'import js; js.docstermFetchDelay = 400')).toEqual({ text: '', exitCode: 0 })
    const controller = new AbortController()
    const chunks: string[] = []
    const cancelled = backend.run('pip install six', {
      write: (text) => void chunks.push(text),
      signal: controller.signal,
      columns: 80,
      rows: 24,
    })
    await vi.waitFor(
      () => {
        if (!chunks.join('').includes("Didn't find package micropip")) throw new Error('micropip is not being fetched yet')
      },
      { timeout: 5000, interval: 10 },
    )
    controller.abort()
    expect(await cancelled).toEqual({ output: '', exitCode: 130 })
    const seen = host.writes.length
    expect(await capture(backend, "import asyncio\nawait asyncio.sleep(0.6)\nprint('next')")).toEqual({
      text: 'next\n',
      exitCode: 0,
    })
    expect(host.writes.slice(seen)).toEqual([
      'Failed to load micropip\n',
      'The following error occurred while loading micropip:\n',
      `Failed to load '${MICROPIP_WHEEL}': request failed.\n`,
    ])
    expect([probe.errors, probe.unhandled]).toEqual([[], []])
  }, RUN_TIMEOUT)
})

describe('pyodide backend runtime crashes', () => {
  const probe = newProbe()
  const host = recordingHost()
  const backend = realBackend(probe, { packages: [] })

  beforeAll(() => backend.init(host), BOOT_TIMEOUT)
  afterAll(() => backend.dispose())

  it('ends a command whose runtime suffers a fatal error with a message and restarts the runtime', async () => {
    const setup = [
      'import sys',
      'sys.setrecursionlimit(10**6)',
      'class A:',
      '    def __getattr__(self, name):',
      '        return getattr(self, name)',
      '',
    ].join('\n')
    expect(await capture(backend, setup)).toEqual({ text: '', exitCode: 0 })
    const [seen, workers] = [host.writes.length, probe.workers]
    const crashed = numbered(await capture(backend, 'A().x'))
    const frame = '  File "<python-input-N>", line 5 in __getattr__'
    expect(crashed).toEqual({
      text: [
        'Stack (most recent call first):',
        ...Array<string>(50).fill(frame),
        'Python runtime crashed: RangeError: Maximum call stack size exceeded',
        '',
      ].join('\n'),
      exitCode: 1,
    })
    expect([host.writes.slice(seen), probe.workers - workers]).toEqual([[RESTARTED], 1])
    expect(await capture(backend, '1 + 1')).toEqual({ text: '2\n', exitCode: 0 })
  }, RUN_TIMEOUT)

  it('ends a command that calls os._exit(3) with status 3 and restarts the runtime', async () => {
    expect(await capture(backend, 'kept = 1')).toEqual({ text: '', exitCode: 0 })
    const [seen, workers] = [host.writes.length, probe.workers]
    expect(await capture(backend, 'import os\nos._exit(3)')).toEqual({ text: '', exitCode: 3 })
    expect([host.writes.slice(seen), probe.workers - workers]).toEqual([[RESTARTED], 1])
    expect(await capture(backend, "'kept' in globals()")).toEqual({ text: 'False\n', exitCode: 0 })
    expect([probe.errors, probe.unhandled]).toEqual([[], []])
  }, RUN_TIMEOUT)
})

describe('pyodide backend lifecycle', () => {
  it(
    'boots again after dispose and reuses one worker for a second init',
    async () => {
      const probe = newProbe()
      const backend = realBackend(probe, { packages: [] })
      const first = recordingHost()
      await backend.init(first)
      await backend.init(first)
      expect([first.writes, probe.workers]).toEqual([[BANNER, BANNER], 1])
      expect(await capture(backend, 'value = 2; value')).toEqual({ text: '2\n', exitCode: 0 })
      backend.dispose()
      expect(probe.terminated).toBe(1)
      expect(await backend.run('1 + 1')).toEqual({ output: 'environment is not ready yet', exitCode: 1 })
      const second = recordingHost('ru')
      await backend.init(second)
      expect(second.writes).toEqual([BANNER])
      expect(await capture(backend, '1 + 1')).toEqual({ text: '2\n', exitCode: 0 })
      const inputError = (message: string) =>
        [
          'Traceback (most recent call last):',
          '  File "<python-input-N>", line 1, in <module>',
          '    input()',
          '    ~~~~~^^',
          `EOFError: ${message}`,
          '',
        ].join('\n')
      expect([
        numbered(await capture(backend, 'input()')),
        numbered(await capture(backend, 'input()', { locale: 'en' })),
      ]).toEqual([
        { text: inputError('чтение ввода в этом терминале не поддерживается'), exitCode: 1 },
        { text: inputError('reading input is not supported in this terminal'), exitCode: 1 },
      ])
      expect([probe.workers, probe.errors]).toEqual([2, []])

      const running = capture(backend, 'import asyncio\nawait asyncio.sleep(10)')
      const queued = capture(backend, "print('queued before dispose')")
      await new Promise((resolve) => setTimeout(resolve, 100))
      backend.dispose()
      const third = recordingHost()
      const rebooting = backend.init(third)
      expect([await running, await queued]).toEqual([
        { text: '', exitCode: 130 },
        { text: '', exitCode: 130 },
      ])
      await rebooting
      expect([third.writes, probe.workers]).toEqual([[BANNER], 3])
      backend.dispose()
      expect(await capture(backend, '1', { locale: 'ru' })).toEqual({ text: 'окружение ещё не готово', exitCode: 1 })
    },
    BOOT_TIMEOUT,
  )

  it(
    'never lets a boot cut short by dispose win over the next one',
    async () => {
      const probe = newProbe()
      const backend = realBackend(probe, { packages: [] })
      const stale = recordingHost()
      const booting = backend.init(stale)
      backend.dispose()
      await booting
      expect([stale.writes, probe.workers, probe.terminated]).toEqual([[], 1, 1])
      const fresh = recordingHost()
      await backend.init(fresh)
      expect(fresh.writes).toEqual([BANNER])
      expect(await capture(backend, '1 + 1')).toEqual({ text: '2\n', exitCode: 0 })
      backend.dispose()
      expect([stale.writes, probe.workers, probe.terminated, probe.errors]).toEqual([[], 2, 2, []])
    },
    BOOT_TIMEOUT,
  )
})

interface WorkerMessage {
  type: string
  id?: number
}

class FakeWorker implements PyodideWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  readonly posted: unknown[] = []
  terminated = false

  constructor(private readonly reply: (worker: FakeWorker, message: WorkerMessage) => void) {}

  postMessage(message: unknown): void {
    this.posted.push(message)
    queueMicrotask(() => this.reply(this, message as WorkerMessage))
  }

  terminate(): void {
    this.terminated = true
  }

  emit(data: unknown): void {
    this.onmessage?.({ data })
  }
}

const silent = () => undefined
const READY = { type: 'ready', version: '314.0.7', python: '3.14.2' }
const answersReady = (worker: FakeWorker, message: WorkerMessage) => {
  if (message.type === 'boot') worker.emit(READY)
}
const postedTypes = (worker: FakeWorker | undefined) => worker?.posted.map((message) => (message as WorkerMessage).type)
const PENDING = 'pending'
const pendingAfter = <T>(value: T | Promise<T>, ms: number): Promise<T | typeof PENDING> =>
  Promise.race([Promise.resolve(value), new Promise<typeof PENDING>((resolve) => setTimeout(() => resolve(PENDING), ms))])

describe('pyodide backend defaults and failures', () => {
  it('loads the pinned runtime and micropip from jsDelivr by default', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: (source) => {
        expect(source).toBe(PYODIDE_WORKER_SOURCE)
        const worker = new FakeWorker(answersReady)
        workers.push(worker)
        return worker
      },
    })
    await backend.init(recordingHost())
    expect([DEFAULT_PYODIDE_VERSION, PYODIDE_VERSION]).toEqual(['314.0.7', '314.0.7'])
    expect(workers[0]?.posted).toEqual([{ type: 'boot', indexURL: CDN, packages: ['micropip'], buffer: null }])
    backend.dispose()
    expect(workers[0]?.terminated).toBe(true)
  })

  it('resolves a relative index URL against the page and adds the trailing slash', async () => {
    vi.stubGlobal('document', { baseURI: 'https://docs.example/guide/intro.html' })
    try {
      const posted: unknown[] = []
      const backend = createPyodideBackend({
        indexURL: 'static/pyodide',
        packages: ['numpy'],
        createWorker: () => {
          const worker = new FakeWorker(answersReady)
          posted.push(worker.posted)
          return worker
        },
      })
      await backend.init(recordingHost())
      expect(posted).toEqual([
        [{ type: 'boot', indexURL: 'https://docs.example/guide/static/pyodide/', packages: ['numpy'], buffer: null }],
      ])
      backend.dispose()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports a worker that cannot start as a Content-Security-Policy problem', async () => {
    let prevented = 0
    const blocked = () =>
      new FakeWorker((worker) => worker.onerror?.({ preventDefault: () => void (prevented += 1) }))
    await expect(createPyodideBackend({ createWorker: blocked }).init(recordingHost())).rejects.toThrow(
      new Error('blocked by the page Content-Security-Policy (needs worker-src blob:)'),
    )
    await expect(createPyodideBackend({ createWorker: blocked }).init(recordingHost('ru'))).rejects.toThrow(
      new Error('заблокировано политикой Content-Security-Policy страницы (нужно worker-src blob:)'),
    )
    expect(prevented).toBe(2)
  })

  it('rejects init with the reason when the runtime cannot be loaded', async () => {
    const probe = newProbe()
    const backend = createPyodideBackend({
      indexURL: new URL('../node_modules/missing-pyodide/', import.meta.url).href,
      createWorker: nodeWorkers(probe),
    })
    await expect(backend.init(recordingHost())).rejects.toThrow(/^Cannot find module '.*\/missing-pyodide\/pyodide\.mjs'/)
    expect([probe.workers, probe.terminated]).toEqual([1, 1])
    backend.dispose()
  })

  it('rejects init when no worker can be created, and boots on a later init', async () => {
    let attempts = 0
    const backend = createPyodideBackend({
      createWorker: () => {
        attempts += 1
        if (attempts === 1) throw new Error('workers are disabled')
        return new FakeWorker(answersReady)
      },
    })
    await expect(backend.init(recordingHost())).rejects.toThrow(new Error('workers are disabled'))
    const host = recordingHost()
    await backend.init(host)
    expect([attempts, host.writes]).toEqual([2, [BANNER]])
    backend.dispose()
    await expect(createPyodideBackend().init(recordingHost())).rejects.toThrow(
      new ReferenceError('Worker is not defined'),
    )
  })

  it('prints a worker error event after boot and keeps the session and its command', async () => {
    const workers: FakeWorker[] = []
    const runs: number[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const worker = new FakeWorker((target, message) => {
          answersReady(target, message)
          if (message.type === 'run' && message.id !== undefined) runs.push(message.id)
        })
        workers.push(worker)
        return worker
      },
    })
    const host = recordingHost()
    await backend.init(host)
    const chunks: string[] = []
    const running = backend.run('work()', {
      write: (text) => void chunks.push(text),
      signal: new AbortController().signal,
      columns: 80,
      rows: 24,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    let prevented = 0
    const errorEvent = (message: string) => ({ message, preventDefault: () => void (prevented += 1) })
    workers[0]?.onerror?.(errorEvent('Uncaught Error: during the command'))
    workers[0]?.emit({ type: 'done', id: runs[0], exitCode: 0 })
    expect([await running, chunks]).toEqual([{ output: '', exitCode: 0 }, ['Uncaught Error: during the command\n']])
    workers[0]?.onerror?.(errorEvent('Uncaught Error: while idle'))
    expect([host.writes, prevented, workers.length, workers[0]?.terminated]).toEqual([
      [BANNER, 'Uncaught Error: while idle\n'],
      2,
      1,
      false,
    ])
    backend.dispose()
  })

  it('restarts a runtime that ignores Ctrl+C and settles the stuck command with 130', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const worker = new FakeWorker(answersReady)
        workers.push(worker)
        return worker
      },
    })
    const host = recordingHost('ru')
    await backend.init(host)
    const controller = new AbortController()
    const running = backend.run('while True: pass', { write: silent, signal: controller.signal, columns: 80, rows: 24 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    expect(await running).toEqual({ output: '', exitCode: 130 })
    expect([
      host.writes,
      workers.length,
      workers[0]?.terminated,
      workers[0]?.posted.map((message) => (message as WorkerMessage).type),
    ]).toEqual([[BANNER, RESTARTED_RU], 2, true, ['boot', 'run', 'interrupt']])
    backend.dispose()
  })

  it('reports a runtime crash in the run locale, or to the host between commands, and restarts each time', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const worker = new FakeWorker(answersReady)
        workers.push(worker)
        return worker
      },
    })
    const host = recordingHost('en')
    await backend.init(host)
    const chunks: string[] = []
    const running = backend.run('crash()', {
      write: (text) => void chunks.push(text),
      signal: new AbortController().signal,
      columns: 80,
      rows: 24,
      locale: 'ru',
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    workers[0]?.emit({ type: 'fatal', status: null, reason: 'RangeError: Maximum call stack size exceeded' })
    expect([await running, chunks]).toEqual([
      { output: '', exitCode: 1 },
      ['среда Python аварийно завершилась: RangeError: Maximum call stack size exceeded\n'],
    ])
    await new Promise((resolve) => setTimeout(resolve, 0))
    workers[1]?.emit({ type: 'fatal', status: 7, reason: '' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    workers[2]?.emit({ type: 'fatal', status: null, reason: 'Error: lost' })
    expect([host.writes, workers.map((worker) => worker.terminated)]).toEqual([
      [
        BANNER,
        RESTARTED_RU,
        RESTARTED_RU,
        'среда Python аварийно завершилась: Error: lost\n',
        RESTARTED_RU,
      ],
      [true, true, true, false],
    ])
    backend.dispose()
  })

  it('explains a runtime that cannot boot again after a restart', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const first = workers.length === 0
        const worker = new FakeWorker((target, message) => {
          if (message.type !== 'boot') return
          if (first) answersReady(target, message)
          else target.emit({ type: 'boot-error', message: 'Failed to fetch dynamically imported module' })
        })
        workers.push(worker)
        return worker
      },
    })
    await backend.init(recordingHost())
    const controller = new AbortController()
    const stuck = backend.run('while True: pass', { write: silent, signal: controller.signal, columns: 80, rows: 24 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    expect(await stuck).toEqual({ output: '', exitCode: 130 })
    expect(await backend.run('1')).toEqual({
      output: 'environment failed to start: Failed to fetch dynamically imported module\nreload the page to try again.',
      exitCode: 1,
    })
    expect(await backend.run('1', { write: silent, signal: new AbortController().signal, columns: 80, rows: 24, locale: 'ru' })).toEqual({
      output: 'окружение не запустилось: Failed to fetch dynamically imported module\nперезагрузи страницу, чтобы попробовать ещё раз.',
      exitCode: 1,
    })
    backend.dispose()
  })

  it('treats a worker that crashes before ready after a restart as a crash, not a policy block, and retries', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const index = workers.length
        const worker = new FakeWorker((target, message) => {
          if (message.type === 'boot' && index === 1) {
            target.onerror?.({ message: 'Uncaught RangeError: Out of memory', preventDefault: silent })
            return
          }
          answersReady(target, message)
          if (message.type === 'run' && index === 2) {
            target.emit({ type: 'output', id: message.id, text: '1\n' })
            target.emit({ type: 'done', id: message.id, exitCode: 0 })
          }
        })
        workers.push(worker)
        return worker
      },
    })
    await backend.init(recordingHost())
    const controller = new AbortController()
    const stuck = backend.run('while True: pass', { write: silent, signal: controller.signal, columns: 80, rows: 24 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    expect(await stuck).toEqual({ output: '', exitCode: 130 })
    expect(await backend.run('1')).toEqual({
      output: 'environment failed to start: Uncaught RangeError: Out of memory\nreload the page to try again.',
      exitCode: 1,
    })
    const chunks: string[] = []
    const next = await backend.run('1', { write: (text) => void chunks.push(text), signal: new AbortController().signal, columns: 80, rows: 24 })
    expect([next, chunks, workers.length]).toEqual([{ output: '', exitCode: 0 }, ['1\n'], 3])
    backend.dispose()
  })

  it('stops retrying a runtime that keeps crashing before ready after three attempts', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const first = workers.length === 0
        const worker = new FakeWorker((target, message) => {
          if (message.type !== 'boot') return
          if (first) answersReady(target, message)
          else target.onerror?.({ message: 'Uncaught Error: boom', preventDefault: silent })
        })
        workers.push(worker)
        return worker
      },
    })
    await backend.init(recordingHost())
    const controller = new AbortController()
    const stuck = backend.run('while True: pass', { write: silent, signal: controller.signal, columns: 80, rows: 24 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    await stuck
    const outputs: string[] = []
    for (let attempt = 0; attempt < 5; attempt += 1) outputs.push((await backend.run('1')).output)
    expect(outputs).toEqual(Array(5).fill('environment failed to start: Uncaught Error: boom\nreload the page to try again.'))
    expect(workers.length).toBe(5)
    backend.dispose()
  })

  it('waits for the runtime to boot before it answers isComplete', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const worker = new FakeWorker((target, message) => {
          if (message.type === 'check') target.emit({ type: 'checked', id: message.id, complete: false })
        })
        workers.push(worker)
        return worker
      },
    })
    expect(await backend.isComplete?.('def f():')).toBe(true)
    const booting = backend.init(recordingHost())
    const judging = Promise.resolve(backend.isComplete?.('def f():'))
    expect([await pendingAfter(judging, 50), postedTypes(workers[0])]).toEqual([PENDING, ['boot']])
    workers[0]?.emit(READY)
    await booting
    expect([await judging, postedTypes(workers[0])]).toEqual([false, ['boot', 'check']])
    backend.dispose()
  })

  it('answers isComplete with true when the runtime cannot boot or is disposed while it waits', async () => {
    const failing = createPyodideBackend({
      createWorker: () =>
        new FakeWorker((target, message) => {
          if (message.type === 'boot') target.emit({ type: 'boot-error', message: 'offline' })
        }),
    })
    const failed = failing.init(recordingHost()).catch((error: unknown) => String(error))
    expect([await failing.isComplete?.('def f():'), await failed]).toEqual([true, 'Error: offline'])
    const stalled = createPyodideBackend({ createWorker: () => new FakeWorker(silent) })
    const booting = stalled.init(recordingHost())
    const judging = Promise.resolve(stalled.isComplete?.('def f():'))
    expect(await pendingAfter(judging, 50)).toBe(PENDING)
    stalled.dispose()
    expect([await judging, await booting]).toEqual([true, undefined])
  })

  it('gives up on a runtime that does not start within initTimeoutMs, 90 s by default, and boots again on the next init', async () => {
    vi.useFakeTimers()
    try {
      const workers: FakeWorker[] = []
      let answer = false
      const backend = createPyodideBackend({
        createWorker: () => {
          const worker = new FakeWorker((target, message) => {
            if (answer) answersReady(target, message)
          })
          workers.push(worker)
          return worker
        },
      })
      let failure: unknown = null
      const booting = backend.init(recordingHost()).catch((error: unknown) => {
        failure = error
      })
      const judging = Promise.resolve(backend.isComplete?.('def f():'))
      await vi.advanceTimersByTimeAsync(89_999)
      expect(failure).toBe(null)
      await vi.advanceTimersByTimeAsync(1)
      await booting
      expect([String(failure), await judging, workers[0]?.terminated]).toEqual([
        'Error: the Python runtime did not start within 90 s',
        true,
        true,
      ])
      expect(await backend.run('1')).toEqual({
        output: 'environment failed to start: the Python runtime did not start within 90 s\nreload the page to try again.',
        exitCode: 1,
      })
      answer = true
      const host = recordingHost()
      await backend.init(host)
      expect([host.writes, workers.length]).toEqual([[BANNER], 2])
      backend.dispose()
      const russian = createPyodideBackend({ initTimeoutMs: 500, createWorker: () => new FakeWorker(silent) })
      const refused = russian.init(recordingHost('ru')).catch((error: unknown) => String(error))
      await vi.advanceTimersByTimeAsync(500)
      expect(await refused).toBe('Error: среда Python не запустилась за 0,5 с')
      const patient = createPyodideBackend({ initTimeoutMs: 0, createWorker: () => new FakeWorker(silent) })
      let waited = false
      const waiting = patient.init(recordingHost()).then(() => {
        waited = true
      })
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(waited).toBe(false)
      patient.dispose()
      await waiting
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps waiting past one second for a check while an isolated Ctrl+C is still landing', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    try {
      const workers: FakeWorker[] = []
      const ids = new Map<string, number[]>([
        ['run', []],
        ['check', []],
      ])
      const backend = createPyodideBackend({
        createWorker: () => {
          const worker = new FakeWorker((target, message) => {
            answersReady(target, message)
            if (message.id !== undefined) ids.get(message.type)?.push(message.id)
          })
          workers.push(worker)
          return worker
        },
      })
      await backend.init(recordingHost())
      const controller = new AbortController()
      const running = backend.run('while True: pass', { write: silent, signal: controller.signal, columns: 80, rows: 24 })
      await new Promise((resolve) => setTimeout(resolve, 0))
      controller.abort()
      const judging = Promise.resolve(backend.isComplete?.('def f():'))
      expect(await pendingAfter(judging, 1500)).toBe(PENDING)
      workers[0]?.emit({ type: 'done', id: ids.get('run')?.[0], exitCode: 130 })
      for (const id of ids.get('check') ?? []) workers[0]?.emit({ type: 'checked', id, complete: false })
      expect([await running, await judging, workers.length]).toEqual([{ output: '', exitCode: 130 }, false, 1])
      backend.dispose()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('judges a block by its text, as codeop does, when an idle runtime does not reply within a second', async () => {
    const backend = createPyodideBackend({ createWorker: () => new FakeWorker(answersReady) })
    await backend.init(recordingHost())
    const cases: Array<[string, boolean]> = [
      ['def f():', false],
      ['def f():\n    return 1', false],
      ['def f():\n    return 1\n', true],
      ['for i in range(3): print(i)', false],
      ['for i in range(3): print(i)\n', true],
      ['@property', false],
      ['if x:\n    pass\nelse:', false],
      ['class A: pass', false],
      ['x = (1,', false],
      ['s = """doc', false],
      ['x = 1 + \\', false],
      ['x = 1 \\\n  + 2', true],
      ["d = {'a:': 1}  # a comment:", true],
      ["s = 'abc", true],
      ['iffy = 1', true],
      ['match = 1', true],
      ['x = 1', true],
      ['1 +', true],
      ['pip install six', true],
    ]
    const started = performance.now()
    const verdicts = await Promise.all(cases.map(([source]) => backend.isComplete?.(source)))
    expect(performance.now() - started).toBeGreaterThan(900)
    expect(cases.map(([source], index) => [source, verdicts[index]])).toEqual(cases)
    backend.dispose()
  })

  it('rejects split when the runtime does not answer within a second, so the session falls back to lines', async () => {
    const workers: FakeWorker[] = []
    const backend = createPyodideBackend({
      createWorker: () => {
        const worker = new FakeWorker(answersReady)
        workers.push(worker)
        return worker
      },
    })
    await backend.init(recordingHost())
    vi.useFakeTimers()
    try {
      let outcome: unknown = PENDING
      const splitting = Promise.resolve(backend.split?.('x = 1\ny = 2')).then(
        (pieces) => {
          outcome = pieces
        },
        (error: unknown) => {
          outcome = error
        },
      )
      await vi.advanceTimersByTimeAsync(999)
      expect([outcome, postedTypes(workers[0])]).toEqual([PENDING, ['boot', 'split']])
      await vi.advanceTimersByTimeAsync(1)
      await splitting
      expect(outcome).toEqual(new Error('the Python worker did not answer'))
    } finally {
      vi.useRealTimers()
      backend.dispose()
    }
  })

  it('describes the environment in the host locale and within the limit the other backends use', async () => {
    const backend = createPyodideBackend({ createWorker: () => new FakeWorker(answersReady) })
    const pending = backend.describe?.() ?? ''
    await backend.init(recordingHost('ru'))
    const ru = backend.describe?.() ?? ''
    backend.dispose()
    const english = createPyodideBackend({ createWorker: () => new FakeWorker(answersReady) })
    await english.init(recordingHost('en'))
    const en = english.describe?.() ?? ''
    english.dispose()
    const stalled = createPyodideBackend({ createWorker: () => new FakeWorker(silent) })
    const booting = stalled.init(recordingHost('ru'))
    const loadingRu = stalled.describe?.() ?? ''
    stalled.dispose()
    await booting
    expect([pending, ru, en, loadingRu]).toEqual([
      `Python on Pyodide: ${DESCRIPTION_EN}`,
      `Python 3.14.2 на Pyodide 314.0.7: ${DESCRIPTION_RU}`,
      `Python 3.14.2 on Pyodide 314.0.7: ${DESCRIPTION_EN}`,
      `Python на Pyodide: ${DESCRIPTION_RU}`,
    ])
    expect(Math.max(...[pending, ru, en, loadingRu].map((text) => text.length))).toBeLessThanOrEqual(DESCRIPTION_LIMIT)
  })

  it('accepts a real DOM Worker from createWorker without a cast', () => {
    expectTypeOf<Worker>().toExtend<PyodideWorker>()
  })

  it('never imports the pyodide npm package', () => {
    const folder = new URL('../src/pyodide/', import.meta.url)
    const imports = readdirSync(folder)
      .map((name) => readFileSync(new URL(name, folder), 'utf8'))
      .filter((source) => /from\s+['"]pyodide['"]|import\(\s*['"]pyodide['"]\s*\)/.test(source))
    expect(imports).toEqual([])
  })
})
