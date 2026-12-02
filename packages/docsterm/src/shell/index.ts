import { formatMessage, getMessages } from '../messages.js'
import type {
  Backend,
  BackendHost,
  BackendRunResult,
  CompletionReply,
  CompletionRequest,
  InteractiveRun,
  Locale,
  RunContext,
  RunOutcome,
} from '../types.js'
import { builtins } from './builtins.js'
import { completeShell } from './complete.js'
import { standardStream, type CommandContext, type CommandResult, type ShellCommand } from './context.js'
import { FsError, ShellFileSystem, dirnameOf, normalizePath, type FileTree } from './fs.js'
import { compareNames } from './locale.js'
import { lessCommand } from './pager.js'
import {
  ExpansionError,
  ShellSyntaxError,
  UnsupportedSyntaxError,
  assignmentOf,
  compilePattern,
  expandBraces,
  hasGlob,
  isComplete,
  parse,
  removeAffix,
  type AffixOperator,
  type AndOr,
  type Assignment,
  type Part,
  type PatternChar,
  type Pipeline,
  type Redirect,
  type Script,
  type SimpleCommand,
  type Word,
} from './parse.js'

export { ShellFileSystem, normalizePath, basenameOf, dirnameOf } from './fs.js'
export type { FileTree } from './fs.js'
export type { CommandContext, CommandResult, ShellCommand, ShellCommandOutcome } from './context.js'
export { completeShell, currentWord, isFirstWord } from './complete.js'
export { createPager, lessCommand, renderPage, nextOffset } from './pager.js'

export interface ShellBackendOptions {
  files?: FileTree
  cwd?: string
  env?: Record<string, string>
  commands?: Record<string, ShellCommand>
  prompt?: string | ((cwd: string) => string)
  banner?: string
  colors?: boolean
}

const SHELL_NAME = 'docsterm'
const SHELL_PID = '1'
const CLEAR_SCREEN = '\x1b[H\x1b[2J\x1b[3J'
const INTERACTIVE = new Set(['less', 'more'])
const DECLARATIONS = new Set(['export'])
const SPECIAL_BUILTINS = new Set(['export', 'unset'])
const WIDGET_BUILTINS = ['explain', 'history']
const INTERRUPT = '\x03'
const TYPEAHEAD_LIMIT = 4096
const CANCELLED: BackendRunResult = { output: '', exitCode: 130 }
const REFUSED = Symbol('refused')

type Env = Record<string, string>

interface ShellState {
  env: Env
  cwd: string
  status: number
}

interface Sink {
  readonly tty: boolean
  write(text: string): void
}

interface Streams {
  stdout: Sink
  stderr: Sink
}

interface Io {
  fds: Map<number, Sink>
  input: string
  piped: boolean
}

interface Runtime {
  readonly fs: ShellFileSystem
  readonly table: ReadonlyMap<string, ShellCommand>
  readonly custom: ReadonlySet<string>
  readonly names: readonly string[]
  readonly colors: boolean
  readonly context: RunContext | undefined
  readonly locale: Locale
  readonly signal: AbortSignal | undefined
  readonly shell: ShellState
  stopped(): boolean
  interactive(run: InteractiveRun): Promise<BackendRunResult>
}

interface Scope {
  readonly state: ShellState
  readonly env: Env
  readonly rt: Runtime
  readonly stderr: Sink
  readonly substitution: { status: number }
}

type ChunkKind = 'literal' | 'quoted' | 'expansion'

interface Chunk {
  text: string
  kind: ChunkKind
}

type TildeMode = 'word' | 'assignment'

type ParamPart = Extract<Part, { type: 'param' }>

interface Candidate {
  path: string
  shown: string
}

const createEnv = (entries: Env): Env => Object.assign(Object.create(null) as Env, entries)

const lookup = (env: Env, name: string): string | undefined => (Object.hasOwn(env, name) ? String(env[name]) : undefined)

const fork = (state: ShellState): ShellState => ({ env: createEnv(state.env), cwd: state.cwd, status: state.status })

const NULL_SINK: Sink = { tty: false, write: () => {} }

class ClosedSink implements Sink {
  readonly tty = false
  written = false

  write(text: string): void {
    if (text !== '') this.written = true
  }
}

const capture = (): Sink & { text(): string } => {
  const chunks: string[] = []
  return {
    tty: false,
    write: (text) => {
      chunks.push(text)
    },
    text: () => chunks.join(''),
  }
}

const fileSink = (fs: ShellFileSystem, path: string): Sink => ({
  tty: false,
  write: (text) => {
    try {
      fs.append(path, text)
    } catch (error) {
      if (!(error instanceof FsError)) throw error
    }
  },
})

const changeDirectory = (state: ShellState, path: string): void => {
  const target = normalizePath(path)
  state.env.OLDPWD = state.cwd
  state.env.PWD = target
  state.cwd = target
}

const relocate = (state: ShellState, fs: ShellFileSystem): boolean => {
  if (fs.isDir(state.cwd)) return false
  let cwd = state.cwd
  while (!fs.isDir(cwd)) cwd = dirnameOf(cwd)
  state.cwd = cwd
  state.env.PWD = cwd
  return true
}

const readFailure = (fs: ShellFileSystem, path: string): string => {
  if (fs.isDir(path)) return new FsError('EISDIR', path).message
  for (let parent = dirnameOf(path); parent !== '/'; parent = dirnameOf(parent)) {
    if (fs.isFile(parent)) return new FsError('ENOTDIR', path).message
  }
  return new FsError('ENOENT', path).message
}

const failureLine = (name: string, error: unknown): string => {
  if (error instanceof FsError) return `${name}: ${error.path}: ${error.message}\n`
  return `${name}: ${error instanceof Error ? error.message : String(error)}\n`
}

class Discarded extends Error {
  constructor() {
    super('the rest of the command line is discarded')
    this.name = 'Discarded'
  }
}

type UnwindKind = 'stop'

class Unwind extends Error {
  readonly kind: UnwindKind
  readonly status: number

  constructor(kind: UnwindKind, status: number) {
    super(`unwind: ${kind}`)
    this.name = 'Unwind'
    this.kind = kind
    this.status = status
  }
}

const discard = (error: unknown, sink: Sink, locale: Locale): never => {
  if (!(error instanceof ExpansionError)) throw error
  sink.write(`${SHELL_NAME}: ${error.localized(getMessages(locale))}\n`)
  throw new Discarded()
}

const append = <T>(target: T[], items: readonly T[]): void => {
  for (const item of items) target.push(item)
}

const complain = (sink: Sink, message: string): number => {
  sink.write(`${SHELL_NAME}: ${message}\n`)
  return 1
}

const guarded =
  (sink: Sink, rt: Runtime) =>
  (text: string): void => {
    if (!rt.stopped()) sink.write(text)
  }

interface CommandEnv {
  readonly env: Env
  adopt(values: Env): void
  commit(): void
}

const commandEnv = (target: Env, rt: Runtime): CommandEnv => {
  const before = createEnv(target)
  const env = createEnv(target)
  return {
    env,
    adopt: (values) => {
      Object.assign(env, values)
      Object.assign(before, values)
    },
    commit: () => {
      if (rt.stopped()) return
      for (const name of Object.keys(before)) if (!Object.hasOwn(env, name)) delete target[name]
      for (const [name, value] of Object.entries(env)) if (!Object.hasOwn(before, name) || before[name] !== value) target[name] = value
    },
  }
}

const exitStatus = (value: unknown): number => {
  if (typeof value !== 'number') return 0
  if (!Number.isFinite(value)) return 1
  return Math.trunc(value) & 255
}

const normalizeResult = (value: unknown): Required<CommandResult> => {
  if (typeof value === 'string') return { stdout: value, stderr: '', exitCode: 0 }
  if (typeof value !== 'object' || value === null) return { stdout: '', stderr: '', exitCode: 0 }
  const { stdout, stderr, exitCode } = value as CommandResult
  return {
    stdout: typeof stdout === 'string' ? stdout : '',
    stderr: typeof stderr === 'string' ? stderr : '',
    exitCode: exitStatus(exitCode),
  }
}

const deliver = (text: string, context: RunContext | undefined, exitCode: number): BackendRunResult => {
  if (!context) return { output: text.replace(/\n$/, ''), exitCode }
  context.write(text)
  return { output: '', exitCode }
}

const isInteractive = (value: unknown): value is InteractiveRun =>
  typeof value === 'object' && value !== null && typeof (value as InteractiveRun).onKey === 'function'

const dismiss = (run: InteractiveRun): void => {
  void Promise.resolve(run.done).catch(() => undefined)
  try {
    run.cancel?.()
  } catch {
    return
  }
}

const tildeValue = (prefix: string, env: Env): string | undefined => {
  if (prefix === '') return lookup(env, 'HOME')
  if (prefix === '+') return lookup(env, 'PWD')
  if (prefix === '-') return lookup(env, 'OLDPWD')
  return undefined
}

const tildeChunks = (value: string, atStart: boolean, lastPart: boolean, mode: TildeMode, env: Env): Chunk[] => {
  const chunks: Chunk[] = []
  let rest = value
  let eligible = atStart
  for (;;) {
    if (eligible && rest.startsWith('~')) {
      const end = rest.search(mode === 'assignment' ? /[/:]/ : /\//)
      const prefixEnd = end === -1 ? rest.length : end
      const home = end === -1 && !lastPart ? undefined : tildeValue(rest.slice(1, prefixEnd), env)
      if (home !== undefined) {
        if (home !== '') chunks.push({ text: home, kind: 'quoted' })
        rest = rest.slice(prefixEnd)
      }
    }
    const colon = mode === 'assignment' ? rest.indexOf(':') : -1
    if (colon === -1) break
    chunks.push({ text: rest.slice(0, colon + 1), kind: 'literal' })
    rest = rest.slice(colon + 1)
    eligible = true
  }
  chunks.push({ text: rest, kind: 'literal' })
  return chunks
}

const patternChars = (chunks: Chunk[]): PatternChar[] =>
  chunks.flatMap((chunk) => [...chunk.text].map((char) => ({ char, active: chunk.kind !== 'quoted' })))

const joinChunks = (chunks: Chunk[]): string => chunks.map((chunk) => chunk.text).join('')

const splitFields = (chunks: Chunk[]): Chunk[][] => {
  const fields: Chunk[][] = []
  let current: Chunk[] = []
  let content = false
  const finish = () => {
    if (content) fields.push(current)
    current = []
    content = false
  }
  for (const chunk of chunks) {
    if (chunk.kind !== 'expansion') {
      current.push(chunk)
      if (chunk.kind === 'quoted' || chunk.text !== '') content = true
      continue
    }
    chunk.text.split(/[ \t\n]+/).forEach((piece, index) => {
      if (index > 0) finish()
      if (piece === '') return
      current.push({ text: piece, kind: 'expansion' })
      content = true
    })
  }
  finish()
  return fields
}

const globStep = (candidate: Candidate, component: PatternChar[], separator: string, fs: ShellFileSystem): Candidate[] => {
  const text = component.map((entry) => entry.char).join('')
  if (!hasGlob(component)) return [{ path: fs.resolve(candidate.path, text), shown: `${candidate.shown}${text}${separator}` }]
  const matches = compilePattern(component)
  const hidden = component[0]?.char === '.'
  return (fs.list(candidate.path) ?? [])
    .filter((name) => (hidden || !name.startsWith('.')) && matches([...name]))
    .map((name) => ({ path: fs.resolve(candidate.path, name), shown: `${candidate.shown}${name}${separator}` }))
}

const matchPaths = (chars: PatternChar[], fs: ShellFileSystem, cwd: string): string[] => {
  const components: PatternChar[][] = [[]]
  for (const entry of chars) {
    if (entry.char === '/') components.push([])
    else components[components.length - 1]?.push(entry)
  }
  const absolute = chars[0]?.char === '/'
  const directoriesOnly = chars[chars.length - 1]?.char === '/'
  const names = components.filter((component) => component.length > 0)
  let candidates: Candidate[] = [{ path: absolute ? '/' : cwd, shown: absolute ? '/' : '' }]
  for (const [index, component] of names.entries()) {
    const separator = index < names.length - 1 || directoriesOnly ? '/' : ''
    candidates = candidates.flatMap((candidate) => globStep(candidate, component, separator, fs))
  }
  return candidates
    .filter((candidate) => (directoriesOnly ? fs.isDir(candidate.path) : fs.exists(candidate.path)))
    .map((candidate) => candidate.shown)
    .sort(compareNames)
}

const glob = (field: Chunk[], scope: Scope): string[] => {
  const chars = patternChars(field)
  const text = joinChunks(field)
  if (!hasGlob(chars)) return [text]
  const matches = matchPaths(chars, scope.rt.fs, scope.state.cwd)
  return matches.length > 0 ? matches : [text]
}

const specialValue = (name: string, scope: Scope): string | undefined => {
  if (name === '?') return String(scope.state.status)
  if (name === '$') return SHELL_PID
  if (name === '#') return '0'
  if (name === '0') return SHELL_NAME
  if ('@*!-'.includes(name)) return ''
  if (/^\d+$/.test(name)) return undefined
  return lookup(scope.env, name)
}

const expandParts = async (parts: Part[], scope: Scope, mode: TildeMode): Promise<Chunk[]> => {
  const chunks: Chunk[] = []
  for (const [index, part] of parts.entries()) {
    if (part.type === 'literal') {
      if (part.quoting !== 'none') chunks.push({ text: part.value, kind: 'quoted' })
      else append(chunks, tildeChunks(part.value, index === 0, index === parts.length - 1, mode, scope.env))
    } else if (part.type === 'param') append(chunks, await expandParam(part, scope))
    else chunks.push({ text: await substitute(part.script, scope), kind: part.quoted ? 'quoted' : 'expansion' })
  }
  return chunks
}

const operandChunks = async (word: Word | undefined, quoted: boolean, scope: Scope): Promise<Chunk[]> => {
  const chunks = await expandParts(word?.parts ?? [], scope, 'word')
  if (quoted) return [{ text: joinChunks(chunks), kind: 'quoted' }]
  return chunks.map((chunk): Chunk => (chunk.kind === 'literal' ? { text: chunk.text, kind: 'expansion' } : chunk))
}

const expandParam = async (part: ParamPart, scope: Scope): Promise<Chunk[]> => {
  const kind: ChunkKind = part.quoted ? 'quoted' : 'expansion'
  const value = specialValue(part.name, scope)
  if (part.length) return [{ text: String([...(value ?? '')].length), kind }]
  const { operator } = part
  if (!operator && part.name === '@') return []
  if (!operator) return [{ text: value ?? '', kind }]
  if (operator.startsWith('#') || operator.startsWith('%')) {
    const pattern = patternChars(await expandParts(part.word?.parts ?? [], scope, 'word'))
    return [{ text: removeAffix(value ?? '', pattern, operator as AffixOperator), kind }]
  }
  const missing = value === undefined || (operator.startsWith(':') && value === '')
  if (operator.endsWith('+')) return missing ? [{ text: '', kind }] : operandChunks(part.word, part.quoted, scope)
  if (!missing) return [{ text: value, kind }]
  if (operator.endsWith('-')) return operandChunks(part.word, part.quoted, scope)
  const text = joinChunks(await operandChunks(part.word, true, scope))
  if (operator.endsWith('?')) throw new ExpansionError(`${part.name}: ${text || 'parameter null or not set'}`)
  if (!/^[A-Za-z_]/.test(part.name)) throw new ExpansionError(`$${part.name}: cannot assign in this way`)
  scope.env[part.name] = text
  return [{ text, kind }]
}

const substitute = async (script: Script, scope: Scope): Promise<string> => {
  const output = capture()
  const streams = { stdout: output, stderr: scope.stderr }
  try {
    scope.substitution.status = await runScript(script, streams, fork(scope.state), scope.rt)
  } catch (error) {
    if (!(error instanceof Discarded)) throw error
    scope.substitution.status = 1
  }
  if (scope.rt.stopped()) throw new Unwind('stop', CANCELLED.exitCode)
  const text = output.text()
  let end = text.length
  while (end > 0 && text[end - 1] === '\n') end -= 1
  return text.slice(0, end)
}

const assignmentName = (assignment: Assignment): string => `${assignment.name}${assignment.append ? '+=' : '='}`

const wordChunks = async (word: Word, scope: Scope): Promise<Chunk[]> => {
  const assignment = assignmentOf(word)
  if (!assignment) return expandParts(word.parts, scope, 'word')
  const value = await expandParts(assignment.value.parts, scope, 'assignment')
  return [{ text: assignmentName(assignment), kind: 'literal' }, ...value]
}

const expandFields = async (word: Word, scope: Scope): Promise<string[]> => {
  const fields: string[] = []
  for (const variant of expandBraces(word)) {
    for (const field of splitFields(await wordChunks(variant, scope))) append(fields, glob(field, scope))
  }
  return fields
}

const expandCommand = async (words: Word[], scope: Scope): Promise<string[]> => {
  const fields: string[] = []
  for (const word of words) {
    const declaration = DECLARATIONS.has(fields[0] ?? '') ? assignmentOf(word) : null
    if (!declaration) {
      append(fields, await expandFields(word, scope))
      continue
    }
    const value = joinChunks(await expandParts(declaration.value.parts, scope, 'assignment'))
    fields.push(`${assignmentName(declaration)}${value}`)
  }
  return fields
}

const assign = async (assignments: Assignment[], scope: Scope): Promise<void> => {
  for (const assignment of assignments) {
    const text = joinChunks(await expandParts(assignment.value.parts, scope, 'assignment'))
    scope.env[assignment.name] = assignment.append ? `${lookup(scope.env, assignment.name) ?? ''}${text}` : text
  }
}

const redirectWord = async (word: Word, io: Io, scope: Scope): Promise<string | null> => {
  let fields: string[]
  try {
    fields = await expandFields(word, scope)
  } catch (error) {
    return discard(error, io.fds.get(2) ?? NULL_SINK, scope.rt.locale)
  }
  const [field] = fields
  if (fields.length === 1 && field !== undefined) return field
  complain(io.fds.get(2) ?? NULL_SINK, `${word.text}: ambiguous redirect`)
  return null
}

const applyRedirect = async (redirect: Redirect, io: Io, scope: Scope): Promise<number | null> => {
  const fail = (message: string): number => complain(io.fds.get(2) ?? NULL_SINK, message)
  if (redirect.mode !== 'dup') {
    const target = await redirectWord(redirect.target, io, scope)
    return target === null ? 1 : openTarget(redirect.fd, redirect.mode, target, io, scope)
  }
  let target = redirect.target
  if (typeof target === 'object') {
    const value = await redirectWord(target, io, scope)
    if (value === null) return 1
    if (value === '-') target = 'close'
    else if (/^\d+$/.test(value)) target = Number(value)
    else if (redirect.fd !== 1) return fail(`${value}: ambiguous redirect`)
    else {
      const failed = openTarget(1, 'write', value, io, scope)
      if (failed === null) io.fds.set(2, io.fds.get(1) ?? NULL_SINK)
      return failed
    }
  }
  const source = target === 'close' ? new ClosedSink() : io.fds.get(target)
  if (!source) return fail(`${target}: Bad file descriptor`)
  io.fds.set(redirect.fd, source)
  return null
}

const openTarget = (fd: number, mode: 'read' | 'write' | 'append', target: string, io: Io, scope: Scope): number | null => {
  const fail = (message: string): number => complain(io.fds.get(2) ?? NULL_SINK, message)
  const { fs } = scope.rt
  if (target === '') return fail(`: ${new FsError('ENOENT', target).message}`)
  const path = fs.resolve(scope.state.cwd, target)
  const stream = standardStream(path)
  if (mode === 'read') {
    if (stream === 0) return null
    const content = fs.read(path)
    if (content === null) return fail(`${target}: ${readFailure(fs, path)}`)
    if (fd === 0) {
      io.input = content
      io.piped = true
    }
    return null
  }
  if (stream !== null) {
    const sink = io.fds.get(stream)
    if (!sink) return fail(`${target}: ${new FsError('ENOENT', target).message}`)
    io.fds.set(fd, sink)
    return null
  }
  try {
    if (mode === 'write') fs.write(path, '')
    else fs.append(path, '')
  } catch (error) {
    if (error instanceof FsError) return fail(`${target}: ${error.message}`)
    throw error
  }
  io.fds.set(fd, fileSink(fs, path))
  return null
}

const refuse = (name: string, stderr: Sink, last: boolean, rt: Runtime): number | typeof REFUSED => {
  stderr.write(`${formatMessage(getMessages(rt.locale).shellNotPipeable, { name })}\n`)
  return last ? 1 : REFUSED
}

const converse = async (
  name: string,
  run: InteractiveRun,
  { stdout, stderr }: Streams,
  last: boolean,
  rt: Runtime,
): Promise<number | typeof REFUSED> => {
  if (rt.stopped()) {
    dismiss(run)
    return 130
  }
  if (!last || !stdout.tty) {
    dismiss(run)
    return refuse(name, stderr, last, rt)
  }
  let outcome: unknown
  try {
    outcome = await rt.interactive(run)
  } catch (error) {
    if (rt.stopped()) return 130
    stderr.write(failureLine(name, error))
    return 1
  }
  const { output, exitCode } = (outcome ?? {}) as Partial<BackendRunResult>
  if (typeof output === 'string' && output !== '') stdout.write(output)
  return exitStatus(exitCode)
}

const runCommand = async (
  command: SimpleCommand,
  streams: Streams,
  stdin: string | null,
  state: ShellState,
  rt: Runtime,
  last: boolean,
): Promise<number | typeof REFUSED> => {
  const scope: Scope = { state, env: state.env, rt, stderr: streams.stderr, substitution: { status: 0 } }
  let fields: string[]
  try {
    fields = await expandCommand(command.words, scope)
  } catch (error) {
    return discard(error, streams.stderr, rt.locale)
  }
  if (rt.stopped()) return 130
  const io: Io = { fds: new Map([[1, streams.stdout], [2, streams.stderr]]), input: stdin ?? '', piped: stdin !== null }
  for (const redirect of command.redirects) {
    const failed = await applyRedirect(redirect, io, scope)
    if (failed !== null) return failed
  }
  const stdout = io.fds.get(1) ?? NULL_SINK
  const stderr = io.fds.get(2) ?? NULL_SINK
  const name = fields[0]
  const special = name !== undefined && SPECIAL_BUILTINS.has(name) && !rt.custom.has(name)
  const env = name !== undefined && !special && command.assignments.length > 0 ? createEnv(state.env) : state.env
  try {
    await assign(command.assignments, { ...scope, env })
  } catch (error) {
    return discard(error, streams.stderr, rt.locale)
  }
  if (rt.stopped()) return 130
  if (name === undefined) return scope.substitution.status
  const pager = INTERACTIVE.has(name) && !rt.custom.has(name)
  const handler = rt.table.get(name)
  if (!pager && !handler) {
    stderr.write(`${name}: command not found\n`)
    return 127
  }
  const { ctx, commit } = commandContext(fields, io.input, env, { state, rt, stdout, stderr })
  let value: unknown
  try {
    value = await (pager ? lessCommand(ctx, rt.context, { piped: io.piped }) : handler?.(ctx))
  } catch (error) {
    commit()
    if (rt.stopped()) return 130
    stderr.write(failureLine(name, error))
    return 1
  }
  commit()
  if (isInteractive(value)) return converse(name, value, { stdout, stderr }, last, rt).finally(commit)
  if (rt.stopped()) return 130
  const status = writeResult(value, { stdout, stderr })
  if (stdout instanceof ClosedSink && stdout.written) {
    stderr.write(`${name}: write error: Bad file descriptor\n`)
    return 1
  }
  return status
}

interface Caller extends Streams {
  readonly state: ShellState
  readonly rt: Runtime
  readonly follow?: (values: Env) => void
}

const writeResult = (value: unknown, { stdout, stderr }: Streams): number => {
  const result = normalizeResult(value)
  if (result.stdout) stdout.write(result.stdout)
  if (result.stderr) stderr.write(result.stderr)
  return result.exitCode
}

const commandContext = (argv: string[], stdin: string, target: Env, caller: Caller): CommandEnv & { ctx: CommandContext } => {
  const { state, rt, stdout, stderr } = caller
  const { env, adopt, commit } = commandEnv(target, rt)
  const follow = (values: Env): void => {
    adopt(values)
    caller.follow?.(values)
  }
  const ctx: CommandContext = {
    argv,
    stdin,
    cwd: state.cwd,
    env,
    fs: rt.fs,
    setCwd: (path) => {
      if (rt.stopped()) return
      changeDirectory(state, path)
      follow({ PWD: state.env.PWD, OLDPWD: state.env.OLDPWD })
    },
    write: guarded(stdout, rt),
    writeError: guarded(stderr, rt),
    signal: rt.signal,
    isTTY: stdout.tty,
    colors: rt.colors && stdout.tty,
    columns: rt.context?.columns,
    commands: rt.names,
    customCommands: [...rt.custom],
    lastStatus: state.status,
    locale: rt.locale,
    exec: (args, options = {}) => execute([...args], options.stdin, options.env ?? env, { ...caller, follow }),
  }
  return { ctx, env, adopt, commit }
}

const execute = async (argv: string[], stdin: string | undefined, env: Env, caller: Caller): Promise<number> => {
  const { rt, stdout, stderr } = caller
  const [name] = argv
  if (rt.stopped()) return 130
  if (name === undefined) return 0
  const pager = INTERACTIVE.has(name) && !rt.custom.has(name)
  const handler = rt.table.get(name)
  if (!pager && !handler) {
    stderr.write(`${name}: command not found\n`)
    return 127
  }
  const refused = (): number => {
    refuse(name, stderr, true, rt)
    return 1
  }
  if (pager && stdout.tty) return refused()
  const { ctx, commit } = commandContext(argv, stdin ?? '', env, caller)
  let value: unknown
  try {
    value = await (pager ? lessCommand(ctx, rt.context, { piped: stdin !== undefined }) : handler?.(ctx))
  } catch (error) {
    commit()
    if (rt.stopped()) return 130
    stderr.write(failureLine(name, error))
    return 1
  }
  commit()
  if (isInteractive(value)) {
    dismiss(value)
    return rt.stopped() ? 130 : refused()
  }
  if (rt.stopped()) return 130
  return writeResult(value, caller)
}

const runPipeline = async (pipeline: Pipeline, streams: Streams, state: ShellState, rt: Runtime): Promise<void> => {
  const { commands } = pipeline
  const forked = commands.length > 1
  let stdin: string | null = null
  let status = 0
  try {
    for (const [index, command] of commands.entries()) {
      if (rt.stopped()) {
        status = 130
        break
      }
      const last = index === commands.length - 1
      const pipe = last ? null : capture()
      const member = forked ? fork(state) : state
      const result = await runCommand(command, { stdout: pipe ?? streams.stdout, stderr: streams.stderr }, stdin, member, rt, last).catch(
        (error: unknown) => {
          if (forked && error instanceof Discarded) return 1
          throw error
        },
      )
      if (result === REFUSED) {
        status = 1
        break
      }
      status = result
      stdin = pipe?.text() ?? ''
    }
  } finally {
    if (relocate(state, rt.fs) && state === rt.shell) {
      complain(streams.stderr, formatMessage(getMessages(rt.locale).shellCwdGone, { path: state.cwd }))
    }
  }
  if (!rt.stopped()) state.status = pipeline.negated ? Number(status === 0) : status
}

const runAndOr = async (item: AndOr, streams: Streams, state: ShellState, rt: Runtime): Promise<void> => {
  await runPipeline(item.first, streams, state, rt)
  for (const { operator, pipeline } of item.rest) {
    if (rt.stopped()) return
    if ((operator === '&&') === (state.status === 0)) await runPipeline(pipeline, streams, state, rt)
  }
}

const runScript = async (script: Script, streams: Streams, state: ShellState, rt: Runtime): Promise<number> => {
  for (const item of script) {
    if (rt.stopped()) break
    await runAndOr(item, streams, state, rt)
  }
  return rt.stopped() ? 130 : state.status
}

interface Session {
  readonly signal: AbortSignal
  readonly started: Promise<null>
  readonly cancelled: Promise<BackendRunResult>
  stopped(): boolean
  stop(): boolean
  interrupt(): boolean
  interactive(run: InteractiveRun): Promise<BackendRunResult>
  forward(data: string): void | Promise<void>
  resize(columns: number, rows: number): void
  release(): void
}

const press = (send: () => void | Promise<void>): void => {
  try {
    void Promise.resolve(send()).catch(() => undefined)
  } catch {
    return
  }
}

const createSession = (host: AbortSignal | undefined, onStop: () => void): Session => {
  const controller = new AbortController()
  let active: InteractiveRun | null = null
  let typeahead = ''
  let announce = () => {}
  const started = new Promise<null>((resolve) => {
    announce = () => resolve(null)
  })
  let settle: (result: BackendRunResult) => void = () => {}
  const cancelled = new Promise<BackendRunResult>((resolve) => {
    settle = resolve
  })
  let closed = false
  const release = (): void => {
    closed = true
    host?.removeEventListener('abort', stop)
  }
  const stop = (): boolean => {
    if (closed) return false
    release()
    typeahead = ''
    const run = active
    active = null
    if (run) dismiss(run)
    controller.abort()
    onStop()
    settle(CANCELLED)
    return true
  }
  if (host?.aborted) stop()
  else host?.addEventListener('abort', stop, { once: true })
  return {
    signal: controller.signal,
    started,
    cancelled,
    stopped: () => controller.signal.aborted,
    stop,
    interrupt: () => {
      const run = active
      if (!closed && run && typeof run.cancel !== 'function') press(() => run.onKey(INTERRUPT))
      return stop()
    },
    interactive: async (run) => {
      if (controller.signal.aborted) {
        dismiss(run)
        return CANCELLED
      }
      active = run
      announce()
      const keys = typeahead
      typeahead = ''
      if (keys !== '') press(() => run.onKey(keys))
      try {
        return await Promise.race([run.done, cancelled])
      } finally {
        if (active === run) active = null
      }
    },
    forward: (data) => {
      if (active) return active.onKey(data)
      if (!closed && typeahead.length + data.length <= TYPEAHEAD_LIMIT) typeahead += data
    },
    resize: (columns, rows) => active?.resize?.(columns, rows),
    release,
  }
}

export function createShellBackend(options: ShellBackendOptions = {}): Backend {
  const fs = new ShellFileSystem(options.files ?? {})
  const home = normalizePath(options.cwd ?? '/')
  if (!fs.isDir(home)) fs.mkdir(home, true)
  const state: ShellState = {
    env: createEnv({ HOME: '/', SHELL: SHELL_NAME, ...options.env, PWD: home }),
    cwd: home,
    status: 0,
  }
  const colors = options.colors !== false
  let locale: Locale = 'en'
  let generation = 0
  const sessions = new Set<Session>()

  const help: ShellCommand = (ctx) => {
    const messages = getMessages(ctx.locale ?? locale)
    const line = formatMessage(messages.shellBuiltins, { names: builtinNames.join(' ') })
    if (customNames.length === 0) return `${line}\n`
    return `${line}; ${formatMessage(messages.shellPageCommands, { names: customNames.join(' ') })}\n`
  }

  const custom = new Map(Object.entries(options.commands ?? {}))
  const table = new Map<string, ShellCommand>([
    ...Object.entries(builtins),
    ['help', help],
    ['clear', () => CLEAR_SCREEN],
    ...custom,
  ])
  const customSet = new Set(custom.keys())
  const names = [...new Set([...table.keys(), ...INTERACTIVE])].sort()
  const customNames = [...customSet].sort()
  const builtinNames = names.filter((name) => !customSet.has(name))

  const run = async (source: string, context?: RunContext): Promise<RunOutcome> => {
    if (context?.locale) locale = context.locale
    const runLocale = locale
    let script: Script
    try {
      script = parse(source)
    } catch (error) {
      if (!(error instanceof ShellSyntaxError || error instanceof UnsupportedSyntaxError)) throw error
      generation += 1
      state.status = 2
      const text = error instanceof UnsupportedSyntaxError ? error.localized(getMessages(runLocale)) : error.message
      return deliver(`${SHELL_NAME}: ${text}\n`, context, 2)
    }
    if (script.length === 0) return { output: '', exitCode: 0 }

    const id = (generation += 1)
    const latest = () => id === generation
    const session = createSession(context?.signal, () => {
      if (latest()) state.status = 130
    })
    const buffered: string[] = []
    const terminal: Sink = {
      tty: true,
      write: (text) => {
        if (text === '' || session.stopped()) return
        if (context) context.write(text)
        else buffered.push(text)
      },
    }
    const finish = (exitCode: number): BackendRunResult => {
      if (latest() && !session.stopped()) state.status = exitCode
      return { output: buffered.join('').replace(/\n$/, ''), exitCode }
    }
    const size = { columns: context?.columns ?? 0, rows: context?.rows ?? 0 }
    const view: RunContext | undefined = context && {
      write: (text: string) => context.write(text),
      signal: context.signal,
      locale: runLocale,
      get columns() {
        return size.columns
      },
      get rows() {
        return size.rows
      },
    }
    const runtime: Runtime = {
      fs,
      table,
      custom: customSet,
      names,
      colors,
      context: view,
      locale: runLocale,
      signal: context ? session.signal : undefined,
      shell: state,
      stopped: session.stopped,
      interactive: session.interactive,
    }
    sessions.add(session)
    const execution = runScript(script, { stdout: terminal, stderr: terminal }, state, runtime)
      .catch((error: unknown) => {
        if (error instanceof Discarded) return 1
        if (error instanceof Unwind) return error.status
        throw error
      })
      .then(finish)
      .finally(() => {
        sessions.delete(session)
        session.release()
      })
    const settled = await Promise.race([execution, session.started, session.cancelled])
    if (settled) return settled
    return {
      onKey: (data) => {
        const at = data.indexOf(INTERRUPT)
        if (at === -1) return session.forward(data)
        if (at > 0) press(() => session.forward(data.slice(0, at)))
        if (session.interrupt()) context?.write(`${getMessages(runLocale).interrupted}\n`)
      },
      resize: (columns, rows) => {
        size.columns = columns
        size.rows = rows
        session.resize(columns, rows)
      },
      cancel: () => {
        session.stop()
      },
      done: Promise.race([execution, session.cancelled]),
    }
  }

  return {
    id: 'shell',
    continuationPrompt: '> ',
    get prompt() {
      const prompt = options.prompt ?? ((path: string) => `${path} $ `)
      return typeof prompt === 'function' ? prompt(state.cwd) : prompt
    },
    async init(host: BackendHost): Promise<void> {
      if (host.locale) locale = host.locale
      if (options.banner) host.write(`${options.banner}\n`)
    },
    run,
    complete(request: CompletionRequest): CompletionReply | null {
      return completeShell({
        line: request.line,
        cursor: request.cursor,
        cwd: state.cwd,
        fs,
        commands: names,
        lineCommands: WIDGET_BUILTINS,
        env: state.env,
      })
    },
    isComplete: (source: string) => isComplete(source),
    describe(): string {
      const messages = getMessages(locale)
      const text = formatMessage(messages.shellDescription, { builtins: builtinNames.join(' ') })
      if (customNames.length === 0) return text
      return `${text} ${formatMessage(messages.shellDescriptionPage, { names: customNames.join(' ') })}`
    },
    dispose(): void {
      for (const session of sessions) session.stop()
      sessions.clear()
    },
  }
}
