import type { CompletionReply } from '../types.js'
import type { ShellFileSystem } from './fs.js'

export interface CompletionContext {
  line: string
  cursor: number
  cwd: string
  fs: ShellFileSystem
  commands: readonly string[]
  lineCommands?: readonly string[]
  env?: Readonly<Record<string, string>>
}

type Quote = '' | "'" | '"'

interface Dollar {
  at: number
  offset: number
}

interface WordInProgress {
  from: number
  value: string
  dollars: Dollar[]
  opaque: boolean
}

interface WordScan {
  from: number
  value: string
  quote: Quote
  tilde: boolean
  command: boolean
  comment: boolean
  words: string[]
  dollars: Dollar[]
  opaque: boolean
}

interface Frame {
  opener: '$(' | '`'
  start: number
  words: string[]
  command: boolean
  redirect: boolean
  quote: Quote
  word: WordInProgress | null
}

const OPERATORS = ['&>>', '&>', '&&', '||', ';;', '|&', '>>', '>&', '>|', '<<<', '<<', '<&', '<>', ';', '|', '&', '(', ')', '>', '<']
const REDIRECTS = new Set(['&>>', '&>', '>>', '>&', '>|', '<<<', '<<', '<&', '<>', '>', '<'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const VARIABLE = /^\$(\{?)([A-Za-z_][A-Za-z0-9_]*)?$/
const VARIABLE_PREFIX = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))(?=\/)/
const SPECIAL = new Set(' \t\n\\\'"`$*?[]{}()<>|&;!#')

function scanWord(line: string, cursor: number): WordScan {
  const text = line.slice(0, cursor)
  let words: string[] = []
  let command = true
  let redirect = false
  let quote: Quote = ''
  let word: WordInProgress | null = null
  const frames: Frame[] = []

  const enter = (opener: Frame['opener'], start: number): void => {
    frames.push({ opener, start, words, command, redirect, quote, word })
    words = []
    command = true
    redirect = false
    quote = ''
    word = null
  }

  const leave = (): void => {
    const frame = frames.pop() as Frame
    ;({ words, command, redirect, quote } = frame)
    word = frame.word ?? { from: frame.start, value: '', dollars: [], opaque: false }
    word.opaque = true
  }

  const substitution = (index: number): number => {
    if (text[index] === '`') {
      if (frames.at(-1)?.opener === '`') leave()
      else enter('`', index)
      return 1
    }
    if (text.startsWith('$(', index)) {
      enter('$(', index)
      return 2
    }
    if (text[index] === ')' && quote === '' && frames.at(-1)?.opener === '$(') {
      leave()
      return 1
    }
    return 0
  }

  const finish = (): void => {
    if (!word) return
    const prefix = command && (ASSIGNMENT.test(word.value) || word.value === '!')
    if (redirect) {
      redirect = false
    } else if (!prefix) {
      words.push(word.value)
      command = false
    }
    word = null
  }

  let index = 0
  while (index < text.length) {
    const char = text[index] as string
    if (quote === "'" && word) {
      if (char === "'") quote = ''
      else word.value += char
      index += 1
      continue
    }
    if (quote === '"' && word) {
      const next = text[index + 1]
      if (char === '\\' && next !== undefined && '$`"\\\n'.includes(next)) {
        word.value += next
        index += 2
        continue
      }
      const skip = substitution(index)
      if (skip > 0) {
        index += skip
        continue
      }
      if (char === '"') quote = ''
      else {
        if (char === '$') word.dollars.push({ at: index, offset: word.value.length })
        word.value += char
      }
      index += 1
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n') {
      finish()
      index += 1
      continue
    }
    if (char === '#' && !word) {
      return { from: cursor, value: '', quote: '', tilde: false, command: false, comment: true, words, dollars: [], opaque: false }
    }
    if (!word && /[0-9]/.test(char)) {
      const descriptor = /^\d+(?=[<>])/.exec(text.slice(index))
      if (descriptor) {
        index += descriptor[0].length
        continue
      }
    }
    const skip = substitution(index)
    if (skip > 0) {
      index += skip
      continue
    }
    const operator = OPERATORS.find((candidate) => text.startsWith(candidate, index))
    if (operator) {
      finish()
      if (REDIRECTS.has(operator)) {
        redirect = true
      } else {
        words = []
        command = true
        redirect = false
      }
      index += operator.length
      continue
    }
    if (!word) word = { from: index, value: '', dollars: [], opaque: false }
    if (char === '\\') {
      const next = text[index + 1]
      if (next !== undefined) word.value += next
      index += next === undefined ? 1 : 2
      continue
    }
    if (char === "'" || char === '"') quote = char
    else {
      if (char === '$') word.dollars.push({ at: index, offset: word.value.length })
      word.value += char
    }
    index += 1
  }

  const current = word as WordInProgress | null
  const assignment = command && !redirect && current ? ASSIGNMENT.exec(current.value)?.[0] : undefined
  const shift = assignment !== undefined && line.startsWith(assignment, current?.from) ? assignment.length : 0
  const from = (current?.from ?? cursor) + shift
  return {
    from,
    value: (current?.value ?? '').slice(shift),
    quote,
    tilde: line[from] === '~',
    command: command && !redirect && shift === 0,
    comment: false,
    words,
    dollars: (current?.dollars ?? []).filter((dollar) => dollar.offset >= shift).map((dollar) => ({ ...dollar, offset: dollar.offset - shift })),
    opaque: current?.opaque ?? false,
  }
}

export function currentWord(line: string, cursor: number): { word: string; from: number } {
  const { from } = scanWord(line, cursor)
  return { word: line.slice(from, cursor), from }
}

export function isFirstWord(line: string, from: number): boolean {
  return scanWord(line, from).command
}

const escapeBare = (value: string, atStart: boolean): string =>
  [...value].map((char, index) => (SPECIAL.has(char) || (char === '~' && index === 0 && atStart) ? `\\${char}` : char)).join('')

const render = (value: string, scan: WordScan, isDir: boolean, keep = 0): string => {
  const kept = value.slice(0, keep)
  const rest = value.slice(keep)
  if (scan.quote === '"') return `"${kept}${rest.replace(/["\\$`]/g, '\\$&')}${isDir ? '' : '"'}`
  if (scan.quote === "'" && !value.includes("'")) return `'${value}${isDir ? '' : "'"}`
  if (rest.includes('\n')) return `${kept}'${rest.replace(/'/g, "'\\''")}${isDir ? '' : "'"}`
  return `${kept}${escapeBare(rest, keep === 0)}`
}

const variablePrefix = (context: CompletionContext, scan: WordScan): { length: number; value: string } | null => {
  const [dollar, extra] = scan.dollars
  if (dollar?.offset !== 0 || extra) return null
  const match = VARIABLE_PREFIX.exec(scan.value)
  const name = match?.[1] ?? match?.[2] ?? ''
  const env = context.env ?? {}
  if (!match || !Object.hasOwn(env, name) || !context.line.startsWith(match[0], dollar.at)) return null
  return { length: match[0].length, value: env[name] as string }
}

const variableCandidates = (context: CompletionContext, scan: WordScan): CompletionReply | null | undefined => {
  const dollar = scan.dollars.at(-1)
  const typed = dollar ? scan.value.slice(dollar.offset) : ''
  const match = VARIABLE.exec(typed)
  if (!dollar || !match || context.line.slice(dollar.at, context.cursor) !== typed) return undefined
  const [, brace, prefix = ''] = match
  const candidates = Object.keys(context.env ?? {})
    .filter((name) => NAME.test(name) && name.startsWith(prefix))
    .map((name) => (brace ? `\${${name}}` : `$${name}`))
    .sort()
  return candidates.length > 0 ? { from: dollar.at, to: context.cursor, candidates } : null
}

const joinPath = (base: string, name: string): string => (base === '/' ? `/${name}` : `${base}/${name}`)

const commandCandidates = (context: CompletionContext, scan: WordScan): string[] => {
  const whole = context.line.slice(0, scan.from).trim() === '' && context.line.slice(context.cursor).trim() === ''
  return [...new Set(whole ? [...context.commands, ...(context.lineCommands ?? [])] : context.commands)]
    .filter((name) => name.startsWith(scan.value))
    .map((name) => render(name, scan, false))
}

const pathCandidates = (context: CompletionContext, scan: WordScan): string[] => {
  const home = context.env?.HOME
  const expand = scan.tilde && scan.quote === '' && home !== undefined && (scan.value === '~' || scan.value.startsWith('~/'))
  if (expand && scan.value === '~') return context.fs.isDir(home) ? [render('~/', scan, true, 1)] : []
  const variable = expand ? null : variablePrefix(context, scan)
  const keep = variable?.length ?? (expand ? 2 : Number(scan.tilde && scan.quote === ''))
  const lookup = expand ? `${home}${scan.value.slice(1)}` : variable ? `${variable.value}${scan.value.slice(variable.length)}` : scan.value
  const slash = lookup.lastIndexOf('/')
  const namePart = lookup.slice(slash + 1)
  const directory = context.fs.resolve(context.cwd, slash === -1 ? '.' : lookup.slice(0, slash + 1))
  const entries = context.fs.list(directory)
  if (!entries) return []
  const typedDirectory = scan.value.slice(0, scan.value.length - namePart.length)
  const names = namePart.startsWith('.') ? ['.', '..', ...entries] : entries.filter((name) => !name.startsWith('.'))
  const directoriesOnly = scan.words[0] === 'cd'
  return names
    .filter((name) => name.startsWith(namePart))
    .map((name) => ({ name, isDir: name === '.' || name === '..' || context.fs.isDir(joinPath(directory, name)) }))
    .filter((entry) => !directoriesOnly || entry.isDir)
    .map((entry) => render(`${typedDirectory}${entry.name}${entry.isDir ? '/' : ''}`, scan, entry.isDir, keep))
}

export function completeShell(context: CompletionContext): CompletionReply | null {
  const scan = scanWord(context.line, context.cursor)
  if (scan.comment || scan.opaque) return null
  const variables = variableCandidates(context, scan)
  if (variables !== undefined) return variables
  const candidates = (
    scan.command && !scan.value.includes('/') ? commandCandidates(context, scan) : pathCandidates(context, scan)
  ).sort()
  return candidates.length > 0 ? { from: scan.from, to: context.cursor, candidates } : null
}
