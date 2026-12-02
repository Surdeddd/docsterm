import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { beforeAll, describe, expect, it } from 'vitest'
import { getMessages } from '../src/messages.js'
import { TerminalSession } from '../src/terminal-session.js'
import { stripAnsi } from '../src/text.js'
import type { AIProvider, Backend, BackendRunResult, RunContext, RunOutcome } from '../src/types.js'
import { loadXtermCodePointWidth, type CodePointWidth } from '../src/width.js'

interface SessionInternals {
  readonly editor: { readonly value: string; readonly position: number }
  readonly controller: {
    readonly promptText: string
    readonly busy: boolean
    readonly isInteractive: boolean
    readonly isConfirming: boolean
    readonly isContinuing: boolean
  }
  readonly queue: ReadonlyArray<string | { readonly kind: string; readonly source?: string }>
}

const internals = (session: TerminalSession): SessionInternals => session as unknown as SessionInternals

let width: CodePointWidth

beforeAll(async () => {
  width = await loadXtermCodePointWidth()
})

const RUNS = Number(process.env.DOCSTERM_FUZZ_RUNS ?? 60)
const LENGTH = 40
const TIMEOUT = Math.max(120_000, RUNS * 2_000)

type Op =
  | { readonly type: 'input'; readonly data: string }
  | { readonly type: 'resize'; readonly cols: number; readonly rows: number }
  | { readonly type: 'run'; readonly text: string }
  | { readonly type: 'insert'; readonly text: string }
  | { readonly type: 'clear' }
  | { readonly type: 'host' }
  | { readonly type: 'prompt'; readonly prompt: string }
  | { readonly type: 'wait'; readonly ms: number }
  | { readonly type: 'check' }

type SplitKind = 'none' | 'sync' | 'async' | 'throw'

interface Profile {
  readonly api: number
  readonly resize: number
  readonly host: number
  readonly cols?: readonly number[]
  readonly rows?: readonly number[]
  readonly prompts?: readonly string[]
}

interface Options {
  readonly seed: number
  readonly prompts?: readonly string[]
  readonly prompt?: string
  readonly split?: SplitKind
}

interface State {
  execs: number
  readonly must: Set<string>
  readonly maybe: Set<string>
  readonly order: string[]
  dirty: boolean
  cleared: boolean
  alternate: boolean
  hosts: number
  prompt: string
  readonly prompts: Set<string>
}

interface Harness {
  readonly term: Terminal
  readonly session: TerminalSession
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const mulberry = (start: number) => {
  let seed = start | 0
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PROMPTS = ['$ ', '/project $ ', '\x1b[32muser\x1b[0m:\x1b[34m~\x1b[0m$ ', '日本 ❯ ', '>>> ']
const TWO_LINE_PROMPT = 'dir /x\n$ '
const TEXTS = [
  'e', 'e ', 's 3', 's 12', 'p', 'f', 'x', 't', 'i', 'w', 'r', 'abc', ' ', 'q', '你好', '👨‍👩‍👧', 'é', 'e\u0301', '# go', '#', 'explain',
  '\\', 'zz top', 'a\tb', '日本語のテキスト', 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', 'y', 'n', 'help', 'history', 'ab', 'c', 'ca',
]
const KEYS: Record<string, string> = {
  enter: '\r', left: '\x1b[D', right: '\x1b[C', up: '\x1b[A', down: '\x1b[B', home: '\x1b[H', end: '\x1b[F', bs: '\x7f',
  del: '\x1b[3~', ctrlA: '\x01', ctrlE: '\x05', ctrlU: '\x15', ctrlK: '\x0b', ctrlW: '\x17', ctrlY: '\x19', ctrlT: '\x14',
  ctrlL: '\x0c', ctrlC: '\x03', ctrlD: '\x04', tab: '\t', wordL: '\x1bb', wordR: '\x1bf', altBs: '\x1b\x7f', altD: '\x1bd',
  esc: '\x1b',
}
const KEY_NAMES = Object.keys(KEYS)
const COLUMNS = [10, 13, 20, 37, 80, 120]
const ROWS = [3, 4, 6, 10, 24]
const SPLITS: readonly SplitKind[] = ['none', 'sync', 'async', 'throw']
const MARKS = [
  ['@1', 37, 10],
  ['@2', 80, 24],
  ['@3', 20, 6],
] as const

const PROFILES: Record<string, Profile> = {
  keys: { api: 0, resize: 0, host: 0 },
  api: { api: 15, resize: 0, host: 6 },
  sane: { api: 5, resize: 8, host: 3, cols: [20, 37, 80, 120], rows: [6, 10, 24] },
  resize: { api: 0, resize: 20, host: 0 },
  'two-line': { api: 5, resize: 8, host: 3, prompts: [TWO_LINE_PROMPT, 'dir /project/src\n$ '] },
}

const pick = <T,>(rng: () => number, list: readonly T[]): T => list[Math.floor(rng() * list.length)] as T

function generate(seed: number, length: number, profile: Profile): Op[] {
  const rng = mulberry(seed)
  const ops: Op[] = []
  const weights: Record<string, number> = {
    text: 30,
    key: 22,
    enter: 14,
    paste: 5,
    resize: profile.resize,
    run: profile.api,
    insert: profile.api ? 3 : 0,
    clear: profile.api ? 2 : 0,
    host: profile.host,
    prompt: profile.host ? 4 : 0,
    wait: 8,
    check: 6,
  }
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0)
  for (let index = 0; index < length; index += 1) {
    let roll = rng() * total
    let type = 'text'
    for (const [name, weight] of Object.entries(weights)) {
      if (roll < weight) {
        type = name
        break
      }
      roll -= weight
    }
    if (type === 'text') ops.push({ type: 'input', data: pick(rng, TEXTS) })
    else if (type === 'key') ops.push({ type: 'input', data: KEYS[pick(rng, KEY_NAMES)] ?? '' })
    else if (type === 'enter') ops.push({ type: 'input', data: '\r' })
    else if (type === 'paste') {
      const lines = Array.from({ length: 1 + Math.floor(rng() * 3) }, () => pick(rng, TEXTS))
      ops.push({ type: 'input', data: `\x1b[200~${lines.join('\n')}${rng() < 0.5 ? '\n' : ''}\x1b[201~` })
    } else if (type === 'resize') {
      ops.push({ type: 'resize', cols: pick(rng, profile.cols ?? COLUMNS), rows: pick(rng, profile.rows ?? ROWS) })
    } else if (type === 'run') {
      const lines = Array.from({ length: 1 + Math.floor(rng() * 2) }, () => pick(rng, TEXTS))
      ops.push({ type: 'run', text: lines.join('\n') })
    } else if (type === 'insert') ops.push({ type: 'insert', text: pick(rng, TEXTS) })
    else if (type === 'clear') ops.push({ type: 'clear' })
    else if (type === 'host') ops.push({ type: 'host' })
    else if (type === 'prompt') {
      ops.push({ type: 'prompt', prompt: pick(rng, profile.prompts ?? PROMPTS) })
      if (rng() < 0.5) ops.push({ type: 'check' })
    }
    else if (type === 'wait') ops.push({ type: 'wait', ms: Math.floor(rng() * 6) })
    else ops.push({ type: 'check' })
  }
  return ops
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

const splitters: Record<SplitKind, Backend['split']> = {
  none: undefined,
  sync: (text) => cut(text),
  async: (text) => sleep(1).then(() => cut(text)),
  throw: () => {
    throw new Error('split failed')
  },
}

function createBackend(state: State, split: SplitKind): Backend {
  const splitter = splitters[split]
  return {
    id: 'fuzz',
    get prompt() {
      return state.prompt
    },
    continuationPrompt: '> ',
    init: async () => {},
    dispose: () => {},
    isComplete: (source) => !source.endsWith('\\'),
    complete: ({ line, cursor }) => {
      const head = line.slice(0, cursor)
      const word = head.slice(head.lastIndexOf(' ') + 1)
      const candidates = ['cat', 'cd', 'clear', 'cp', 'abc', 'abd'].filter((name) => name.startsWith(word))
      return candidates.length > 0 ? { from: cursor - word.length, to: cursor, candidates } : null
    },
    ...(splitter ? { split: splitter } : {}),
    run: async (command: string, context?: RunContext): Promise<RunOutcome> => {
      const id = (state.execs += 1)
      const name = command.trim().split(/\s+/)[0] ?? ''
      const count = Number(command.trim().split(/\s+/)[1] ?? 0) || 0
      const emit = (text: string, token?: string) => {
        if (!context || context.signal.aborted) return false
        context.write(text)
        if (token) {
          state.must.add(token)
          state.order.push(token)
        }
        return true
      }
      if (name === 'e') {
        emit(`<R${id}>\n`, `<R${id}>`)
        return { output: '', exitCode: 0 }
      }
      if (name === 's') {
        for (let index = 0; index < count; index += 1) {
          if (!emit(`<S${id}.${index}>\n`, `<S${id}.${index}>`)) break
          await sleep(index % 3 === 0 ? 1 : 0)
        }
        return { output: '', exitCode: 0 }
      }
      if (name === 'p') {
        emit(`<P${id}>`, `<P${id}>`)
        return { output: '', exitCode: 0 }
      }
      if (name === 'r') {
        state.maybe.add(`<Q${id}>`)
        return { output: `<Q${id}>`, exitCode: 0 }
      }
      if (name === 'f') {
        state.maybe.add(`<F${id}>`)
        return { output: `<F${id}>`, exitCode: 1 }
      }
      if (name === 'x') throw new Error(`boom ${id}`)
      if (name === 'w') {
        await sleep(3)
        emit(`<W${id}>\n`, `<W${id}>`)
        return { output: '', exitCode: 0 }
      }
      if (name === 't' || name === 'i') {
        let finish: (result: BackendRunResult) => void = () => {}
        const done = new Promise<BackendRunResult>((resolve) => {
          finish = resolve
        })
        const alternate = name === 't'
        let over = false
        if (alternate) state.alternate = true
        emit(alternate ? `\x1b[?1049h\x1b[HTUI ${id}` : `name${id}? `)
        return {
          done,
          onKey: (data) => {
            if (over) return
            if (data === 'q' || data === '\r') {
              over = true
              if (alternate) emit('\x1b[?1049l')
              else emit(`\n<I${id}>\n`, `<I${id}>`)
              finish({ output: '', exitCode: 0 })
            } else if (!alternate) emit(stripAnsi(data).replace(/[\x00-\x1f\x7f]/g, ''))
          },
          resize: () => {},
          cancel: () => {
            over = true
            finish({ output: '', exitCode: 130 })
          },
        }
      }
      state.maybe.add(`<U${id}>`)
      return { output: `<U${id}>`, exitCode: 0 }
    },
  }
}

function createAI(): AIProvider {
  let calls = 0
  return {
    id: 'fuzz-ai',
    suggestCommand: async ({ signal }) => {
      calls += 1
      await sleep(calls % 2)
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return { command: calls % 3 === 0 ? 's 3' : 'e', explanation: 'runs a thing' }
    },
    explainError: async (_input, onChunk) => {
      for (const chunk of ['it ', 'failed ', 'because.']) {
        await sleep(0)
        onChunk?.(chunk)
      }
      return 'it failed because.'
    },
  }
}

const resize = ({ term, session }: Harness, cols: number, rows: number) =>
  session.reflow(() => {
    const changed = cols !== term.cols || rows !== term.rows
    term.resize(cols, rows)
    return changed
  })

const flush = (term: Terminal) => new Promise<void>((resolve) => term.write('', resolve))

function bufferText(term: Terminal): string {
  const buffer = term.buffer.normal
  const lines: string[] = []
  for (let index = 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index)
    if (!line) continue
    const text = line.translateToString(false)
    if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text
    else lines.push(text)
  }
  return lines.map((line) => line.trimEnd()).join('\n')
}

const occurrences = (text: string, token: string) => text.split(token).length - 1

function layout(text: string, cols: number) {
  const rows = ['']
  const at: Array<{ row: number; col: number }> = []
  let col = 0
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index) ?? 0
    const char = String.fromCodePoint(codePoint)
    const cells = width(codePoint)
    if (cells > 0 && col > 0 && col + cells > cols) {
      rows.push('')
      col = 0
    }
    at[index] = { row: rows.length - 1, col }
    rows[rows.length - 1] += char
    col += cells
    index += char.length
  }
  at[text.length] = col >= cols ? { row: rows.length, col: 0 } : { row: rows.length - 1, col }
  return { rows, at }
}

async function referenceRows(text: string, cols: number) {
  const term = new Terminal({ cols, rows: 400, allowProposedApi: true, scrollback: 0 })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  await new Promise<void>((resolve) => term.write(text, resolve))
  const rows: string[] = []
  const last = term.buffer.active.cursorY
  for (let index = 0; index <= last; index += 1) rows.push(term.buffer.active.getLine(index)?.translateToString(true) ?? '')
  const pending = term.buffer.active.cursorX >= cols
  term.dispose()
  return { rows, pending }
}

async function screenViolations(term: Terminal, session: TerminalSession, state: State): Promise<string[]> {
  const found: string[] = []
  const { controller, editor } = internals(session)
  const buffer = term.buffer.active
  if (buffer.type !== 'normal') return ['the prompt is shown on the alternate screen']
  const cols = term.cols
  const prompt = stripAnsi(controller.promptText.replace(/\r\n?/g, '\n').split('\n').pop() ?? '')
  const value = editor.value.replace(/\t/g, '    ')
  const cursorIndex = editor.value.slice(0, editor.position).replace(/\t/g, '    ').length
  const text = `${prompt}${value}`
  const y = buffer.baseY + buffer.cursorY
  let end = y
  while (end + 1 < buffer.length && buffer.getLine(end + 1)?.isWrapped) end += 1
  const expected = await referenceRows(text, cols)
  const mine = layout(text, cols)
  const rows = [...expected.rows]
  if (expected.pending) rows.push('')
  const expectedCursor = mine.at[prompt.length + cursorIndex]
  const top = end - (rows.length - 1)
  for (let offset = 0; offset < rows.length; offset += 1) {
    const absolute = top + offset
    if (absolute < buffer.baseY) continue
    const actual = buffer.getLine(absolute)?.translateToString(true) ?? ''
    const want = rows[offset] ?? ''
    if (actual !== want.trimEnd() && actual.trimEnd() !== want.trimEnd()) {
      found.push(`block row ${offset}/${rows.length} differs: actual ${JSON.stringify(actual)} expected ${JSON.stringify(want)}`)
    }
  }
  if (expectedCursor) {
    const wantY = top + expectedCursor.row
    if (wantY >= buffer.baseY && (wantY !== y || expectedCursor.col !== Math.min(buffer.cursorX, cols - 1))) {
      found.push(`cursor at row ${y - top} col ${buffer.cursorX}, expected row ${expectedCursor.row} col ${expectedCursor.col}`)
    }
  }
  for (let index = end + 1; index < buffer.length; index += 1) {
    const below = buffer.getLine(index)?.translateToString(true) ?? ''
    if (below !== '') found.push(`row ${index - buffer.baseY} below the prompt block is not blank: ${JSON.stringify(below)}`)
  }
  if (top - 1 >= buffer.baseY && top >= 1) {
    const head = controller.promptText.replace(/\r\n?/g, '\n').split('\n').slice(0, -1)
    if (head.length > 0) {
      const above = buffer.getLine(top - 1)?.translateToString(true) ?? ''
      const want = stripAnsi(head.at(-1) ?? '')
      if (want.length <= cols && above !== want) found.push(`prompt head row is ${JSON.stringify(above)}, expected ${JSON.stringify(want)}`)
    }
  }
  const backendLine = !controller.isConfirming && !controller.isContinuing && value.trim() !== ''
  if (backendLine && !state.alternate) {
    const head = controller.promptText.replace(/\r\n?/g, '\n').split('\n').slice(0, -1)
    const headRows = head.reduce((total, line) => total + layout(stripAnsi(line), cols).rows.length, 0)
    const last = top - 1 - headRows
    let first = last
    while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1
    const above = Array.from({ length: last - first + 1 }, (_, offset) =>
      buffer.getLine(first + offset)?.translateToString(first + offset === last) ?? '',
    )
      .join('')
      .trimEnd()
    for (const former of state.prompts) {
      const copy = `${stripAnsi(former.replace(/\r\n?/g, '\n').split('\n').pop() ?? '')}${value}`.trimEnd()
      if (last >= 0 && above === copy) found.push(`a copy of the prompt block is left above it: ${JSON.stringify(above)}`)
    }
  }
  return found
}

interface Outcome {
  readonly violations: string[]
  readonly screen: string[]
  readonly prompt: string
  readonly split: SplitKind
  readonly size: string
}

async function execute(ops: readonly Op[], options: Options): Promise<Outcome> {
  const rng = mulberry(options.seed)
  const prompt = options.prompt ?? pick(rng, options.prompts ?? PROMPTS)
  const split = options.split ?? pick(rng, SPLITS)
  const state: State = {
    execs: 0,
    must: new Set(),
    maybe: new Set(),
    order: [],
    dirty: false,
    cleared: false,
    alternate: false,
    hosts: 0,
    prompt,
    prompts: new Set([prompt]),
  }
  const violations: string[] = []
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true, scrollback: 100000 })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  const session = new TerminalSession({
    terminal: term,
    backend: createBackend(state, split),
    ai: createAI(),
    messages: getMessages('en'),
    locale: 'en',
    pageContext: { title: 't', url: 'https://example.test/', description: '', headings: [] },
    welcome: 'welcome',
    width,
  })
  const harness: Harness = { term, session }
  const { controller } = internals(session)
  term.onData((data) => session.input(data))
  term.onResize(({ cols, rows }) => session.resize(cols, rows))
  const type = (data: string) => term.input(data, true)
  const tickets: Array<{ index: number; text: string; settled: boolean }> = []
  const rejections: unknown[] = []
  const onRejection = (reason: unknown) => rejections.push(reason)
  process.on('unhandledRejection', onRejection)
  const report = (message: string, index?: number) =>
    violations.push(`${index === undefined ? 'end' : `op ${index}`}: ${message}`)

  let snapshot: string[] | null = null
  const snap = () => {
    const buffer = term.buffer.active
    const out = [
      `${term.cols}x${term.rows} cursor x=${buffer.cursorX} y=${buffer.baseY + buffer.cursorY} baseY=${buffer.baseY} value=${JSON.stringify(internals(session).editor.value)}`,
    ]
    for (let index = Math.max(0, buffer.length - 40); index < buffer.length; index += 1) {
      const line = buffer.getLine(index)
      const marker = index === buffer.baseY + buffer.cursorY ? '>' : ' '
      out.push(`${marker}${String(index).padStart(3)}${line?.isWrapped ? '+' : ' '}|${line?.translateToString(true) ?? ''}|`)
    }
    return out
  }
  const quiesce = async (index?: number): Promise<boolean> => {
    const deadline = Date.now() + 3000
    let stable = 0
    while (stable < 4) {
      const { queue } = internals(session)
      if (Date.now() > deadline) {
        report(
          `not quiescent: ready=${session.ready} queue=${queue.length} busy=${controller.busy} interactive=${controller.isInteractive} confirming=${controller.isConfirming}`,
          index,
        )
        return false
      }
      if (controller.isInteractive) type('q')
      await sleep(1)
      const held =
        controller.isConfirming && queue.every((item) => typeof item !== 'string' && (item.kind === 'clear' || item.source === 'api'))
      const calm = session.ready && (queue.length === 0 || held) && !controller.busy && !controller.isInteractive
      stable = calm ? stable + 1 : 0
    }
    await flush(term)
    await flush(term)
    if (!session.ready) return quiesce(index)
    return true
  }

  const check = async (index?: number) => {
    if (!(await quiesce(index))) return
    const seen = await screenViolations(term, session, state)
    for (const message of seen) report(message, index)
    if (seen.length > 0 && !snapshot) snapshot = snap()
    const text = bufferText(term)
    for (const token of [...state.must, ...state.maybe]) {
      const count = occurrences(text, token)
      if (count > 1) report(`output ${token} is on the screen ${count} times`, index)
    }
    const shown = state.order.filter((token) => text.includes(token))
    for (const [position, token] of shown.entries()) {
      const previous = shown[position - 1]
      if (previous !== undefined && text.indexOf(token) < text.indexOf(previous)) {
        report(`output ${token} is above ${previous}, which was written before it`, index)
        break
      }
    }
    const welcomes = text.split('\n').filter((line) => line === 'welcome').length
    if (welcomes > 1 || (welcomes === 0 && !state.cleared)) report(`the welcome line is on the screen ${welcomes} times`, index)
    if (state.dirty) {
      state.must.clear()
      if (internals(session).queue.length === 0) state.dirty = false
    } else {
      for (const token of state.must) if (occurrences(text, token) === 0) report(`output ${token} is missing from the screen`, index)
    }
  }

  try {
    await session.start()
    for (const [index, op] of ops.entries()) {
      try {
        if (op.type === 'input') {
          if (op.data.includes('\x0c') || /(^|[\n~])(clear)/.test(op.data)) {
            state.dirty = true
            state.cleared = true
          }
          type(op.data)
        } else if (op.type === 'resize') resize(harness, op.cols, op.rows)
        else if (op.type === 'run') {
          const entry = { index, text: op.text, settled: false }
          tickets.push(entry)
          session.run(op.text).then(
            () => {
              entry.settled = true
            },
            () => {
              entry.settled = true
            },
          )
        } else if (op.type === 'insert') session.insert(op.text)
        else if (op.type === 'clear') {
          state.dirty = true
          state.cleared = true
          session.clear()
        } else if (op.type === 'host') {
          const token = `<H${(state.hosts += 1)}>`
          if (state.alternate) state.maybe.add(token)
          else state.must.add(token)
          state.order.push(token)
          session.host.write(`${token}\n`)
        } else if (op.type === 'prompt') {
          state.prompt = op.prompt
          state.prompts.add(op.prompt)
          session.host.promptChanged?.()
        } else if (op.type === 'wait') await sleep(op.ms)
        else await check(index)
      } catch (error) {
        report(`threw ${error instanceof Error ? error.stack : String(error)}`, index)
      }
    }
    await check()
    for (let round = 0; round < 6 && (controller.isConfirming || controller.isContinuing); round += 1) {
      type('\x03')
      await quiesce()
    }
    type('\x05\x15')
    await quiesce()
    for (const entry of tickets) if (!entry.settled) report(`run(${JSON.stringify(entry.text)}) from op ${entry.index} never settled`)
    const before = state.execs
    const final = await Promise.race([session.run('e'), sleep(2000).then(() => null)])
    if (!final) report('a final run("e") did not settle in 2 s')
    else if (final.exitCode !== 0 || state.execs !== before + 1) report(`a final run("e") reported ${JSON.stringify(final)}`)
    await check()
    for (const [mark, cols, rows] of MARKS) {
      type(mark)
      if (mark === MARKS[0][0]) {
        state.prompt = state.prompt === PROMPTS[1] ? PROMPTS[0] : PROMPTS[1]
        state.prompts.add(state.prompt)
        session.host.promptChanged?.()
      }
      resize(harness, cols, rows)
    }
    await check()
    const marked = MARKS.map(([mark]) => mark).join('')
    const { editor } = internals(session)
    if (editor.value !== marked) report(`the line holds ${JSON.stringify(editor.value)} after the last reflows, expected ${JSON.stringify(marked)}`)
    const text = bufferText(term)
    for (const piece of [MARKS[0][0], marked]) {
      const count = occurrences(text, piece)
      if (count !== 1) report(`the typed marker ${piece} is on the screen ${count} times`)
    }
  } catch (error) {
    report(`threw ${error instanceof Error ? error.stack : String(error)}`)
  }
  await sleep(2)
  process.off('unhandledRejection', onRejection)
  for (const reason of rejections) report(`unhandled rejection ${reason instanceof Error ? reason.stack : String(reason)}`)
  const screen: string[] = []
  const buffer = term.buffer.active
  for (let index = Math.max(0, buffer.length - 30); index < buffer.length; index += 1) {
    const line = buffer.getLine(index)
    screen.push(`${line?.isWrapped ? '+' : ' '}|${line?.translateToString(true) ?? ''}|`)
  }
  const size = `${term.cols}x${term.rows}`
  session.dispose()
  term.dispose()
  return { violations, screen: snapshot ?? screen, prompt, split, size }
}

const kindOf = (violation: string) =>
  violation
    .replace(/^(op \d+|end): /, '')
    .replace(/\d+/g, 'N')
    .slice(0, 40)

async function shrink(ops: readonly Op[], options: Options, matches: (violation: string) => boolean): Promise<readonly Op[]> {
  let current = ops
  let chunk = Math.max(1, Math.floor(current.length / 2))
  while (chunk >= 1) {
    let removed = false
    for (let start = 0; start < current.length; start += chunk) {
      const candidate = [...current.slice(0, start), ...current.slice(start + chunk)]
      if (candidate.length === 0) continue
      let failing = false
      for (let attempt = 0; attempt < 2 && !failing; attempt += 1) {
        const result = await execute(candidate, options)
        failing = result.violations.some(matches)
      }
      if (failing) {
        current = candidate
        removed = true
        start -= chunk
      }
    }
    if (!removed) chunk = Math.floor(chunk / 2)
  }
  return current
}

const show = (op: Op): string => {
  if (op.type === 'input') return `input ${JSON.stringify(op.data)}`
  if (op.type === 'resize') return `resize ${op.cols}x${op.rows}`
  if (op.type === 'run') return `run ${JSON.stringify(op.text)}`
  if (op.type === 'insert') return `insert ${JSON.stringify(op.text)}`
  if (op.type === 'wait') return `wait ${op.ms}`
  if (op.type === 'prompt') return `prompt ${JSON.stringify(op.prompt)}`
  return op.type
}

describe('TerminalSession property: generated operations', () => {
  for (const [name, profile] of Object.entries(PROFILES)) {
    it(
      `keeps the prompt block and every output in profile ${name}`,
      async () => {
        let failed = 0
        let first: { seed: number; ops: readonly Op[]; options: Options; outcome: Outcome } | null = null
        for (let seed = 1; seed <= RUNS; seed += 1) {
          const ops = generate(seed, LENGTH, profile)
          const options: Options = { seed, prompts: profile.prompts ?? PROMPTS }
          const outcome = await execute(ops, options)
          if (outcome.violations.length === 0) continue
          failed += 1
          first ??= { seed, ops, options, outcome }
        }
        const summary = `${failed}/${RUNS} runs violated an invariant (profile ${name}, ${LENGTH} ops each)`
        console.log(summary)
        if (!first) return
        const key = kindOf(first.outcome.violations[0] ?? '')
        const small = await shrink(first.ops, first.options, (violation) => kindOf(violation) === key)
        const again = await execute(small, first.options)
        expect.fail(
          [
            summary,
            `seed ${first.seed}, profile ${name}, prompt ${JSON.stringify(first.outcome.prompt)}, split ${first.outcome.split}, size ${first.outcome.size}`,
            ...first.outcome.violations.slice(0, 4),
            `minimal (${small.length} ops):`,
            ...small.map((op) => `  ${show(op)}`),
            ...again.violations.slice(0, 3).map((violation) => `-> ${violation}`),
            ...again.screen,
          ].join('\n'),
        )
      },
      TIMEOUT,
    )
  }
})

const LOST_OUTPUT = [
  {
    prompt: '/project $ ',
    ops: [
      { type: 'resize', cols: 20, rows: 6 },
      { type: 'input', data: '\x1b[200~e\ns 3\na\tb\x1b[201~' },
      { type: 'check' },
      { type: 'insert', text: 'abc' },
      { type: 'resize', cols: 120, rows: 10 },
    ],
  },
  {
    prompt: '/project $ ',
    ops: [
      { type: 'resize', cols: 20, rows: 6 },
      { type: 'input', data: '\x1b[200~\\\n \nw\n\x1b[201~' },
      { type: 'check' },
      { type: 'input', data: '# go' },
      { type: 'input', data: 's 12' },
      { type: 'input', data: '\x1b[200~t\x1b[201~' },
      { type: 'resize', cols: 37, rows: 6 },
    ],
  },
  {
    prompt: '>>> ',
    ops: [
      { type: 'input', data: '\x1b[200~e\n\x1b[201~' },
      { type: 'input', data: '\x1b[200~你好\x1b[201~' },
      { type: 'resize', cols: 8, rows: 24 },
      { type: 'wait', ms: 1 },
      { type: 'resize', cols: 37, rows: 6 },
    ],
  },
  {
    prompt: 'dir /x\n$ ',
    ops: [
      { type: 'run', text: 'i\ns 12' },
      { type: 'resize', cols: 10, rows: 10 },
      { type: 'check' },
      { type: 'input', data: 'zz top' },
      { type: 'input', data: 't' },
      { type: 'input', data: 'f' },
      { type: 'resize', cols: 37, rows: 3 },
    ],
  },
] as const

describe('TerminalSession property: sequences that lost output', () => {
  for (const [index, { prompt, ops }] of LOST_OUTPUT.entries()) {
    it(`keeps every output in sequence ${index + 1}`, async () => {
      const outcome = await execute(ops, { seed: 1, prompt, split: 'none' })
      expect(outcome.violations, outcome.screen.join('\n')).toEqual([])
    })
  }
})
