type Closer = 'fi' | 'done' | 'esac' | '}' | ')' | '$)'

type Position =
  | 'command'
  | 'argument'
  | 'for-name'
  | 'for-in'
  | 'for-list'
  | 'case-word'
  | 'case-in'
  | 'pattern'
  | 'pattern-next'
  | 'pattern-end'

interface Heredoc {
  delimiter: string
  strip: boolean
  quoted: boolean
}

interface Saved {
  position: Position
  word: string | null
  literal: boolean
  dangling: boolean
  redirect: boolean
}

type Nested =
  | { kind: 'dquote' }
  | { kind: 'backtick' }
  | { kind: 'param'; depth: number }
  | { kind: 'arith'; depth: number }
  | { kind: 'cmdsub'; saved: Saved }
  | { kind: 'body'; docs: Heredoc[]; lineStart: boolean }

type Scanned = Exclude<Nested, { kind: 'cmdsub' }>

const OPERATORS = new Set([';', '&', '|', '(', ')', '<', '>'])
const WORD_BREAKS = new Set([' ', '\t', '\n', ...OPERATORS])

const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t'

export function isShellComplete(source: string): boolean {
  const text = source.replace(/\r\n?/g, '\n')
  const nested: Nested[] = []
  const blocks: Closer[] = []
  const heredocs: Heredoc[] = []
  let position: Position = 'command'
  let word: string | null = null
  let literal = true
  let dangling = false
  let redirect = false
  let unsure = false
  let index = 0

  const inCase = (): boolean => blocks.at(-1) === 'esac'

  const close = (closer: Closer): void => {
    if (blocks.at(-1) === closer) blocks.pop()
    else unsure = true
  }

  const reserved = (value: string): void => {
    if (position === 'case-word') {
      position = 'case-in'
      return
    }
    if (position === 'case-in') {
      if (value === 'in') position = 'pattern'
      else unsure = true
      return
    }
    if (position === 'pattern' && value === 'esac') {
      close('esac')
      position = 'argument'
      return
    }
    if (position === 'pattern' || position === 'pattern-next') {
      position = 'pattern-end'
      return
    }
    if (position === 'pattern-end') {
      unsure = true
      return
    }
    if (position === 'for-name') {
      position = 'for-in'
      return
    }
    if (position === 'for-in') {
      if (value === 'in') position = 'for-list'
      else if (value === 'do') position = 'command'
      else unsure = true
      return
    }
    if (position !== 'command') return
    switch (value) {
      case 'if':
        blocks.push('fi')
        return
      case '{':
        blocks.push('}')
        return
      case 'while':
      case 'until':
        blocks.push('done')
        return
      case 'for':
        blocks.push('done')
        position = 'for-name'
        return
      case 'case':
        blocks.push('esac')
        position = 'case-word'
        return
      case 'then':
      case 'else':
      case 'elif':
      case 'do':
      case '!':
        return
      case 'fi':
      case 'done':
      case '}':
      case 'esac':
        close(value)
        position = 'argument'
        return
      default:
        position = 'argument'
    }
  }

  const endWord = (): void => {
    if (word === null) return
    const value = literal ? word : ''
    word = null
    literal = true
    if (redirect) {
      redirect = false
      return
    }
    dangling = false
    reserved(value)
  }

  const lineBreak = (): void => {
    if (position === 'pattern-next' || position === 'pattern-end') unsure = true
    else if (position !== 'case-word' && position !== 'case-in' && position !== 'pattern') position = 'command'
  }

  const startWord = (quoted: boolean): void => {
    if (word === null) word = ''
    if (quoted) literal = false
  }

  const delimiterAt = (from: number): { value: string; quoted: boolean; next: number } | null => {
    let at = from
    while (isBlank(text[at])) at += 1
    let value = ''
    let quoted = false
    const start = at
    while (at < text.length && !WORD_BREAKS.has(text[at] ?? '')) {
      const char = text[at]
      if (char === "'" || char === '"') {
        let end = at + 1
        while (end < text.length && text[end] !== char) end += char === '"' && text[end] === '\\' ? 2 : 1
        if (end >= text.length) return null
        const inner = text.slice(at + 1, end)
        value += char === '"' ? inner.replace(/\\(.)/g, '$1') : inner
        quoted = true
        at = end + 1
      } else if (char === '\\') {
        value += text[at + 1] ?? ''
        quoted = true
        at += 2
      } else {
        value += char
        at += 1
      }
    }
    return at > start ? { value, quoted, next: at } : null
  }

  const substitution = (): void => {
    if (text[index + 1] === '{') {
      nested.push({ kind: 'param', depth: 1 })
      index += 2
    } else if (text[index + 2] === '(') {
      nested.push({ kind: 'arith', depth: 2 })
      index += 3
    } else {
      nested.push({ kind: 'cmdsub', saved: { position, word, literal, dangling, redirect } })
      blocks.push('$)')
      position = 'command'
      word = null
      literal = true
      dangling = false
      redirect = false
      index += 2
    }
  }

  const leaveSubstitution = (): void => {
    const context = nested.pop()
    blocks.pop()
    if (context?.kind !== 'cmdsub') return
    position = context.saved.position
    word = context.saved.word
    literal = context.saved.literal
    dangling = context.saved.dangling
    redirect = context.saved.redirect
  }

  const operator = (char: string): void => {
    const next = text[index + 1]
    if (char === '|' && next !== '|' && position === 'pattern-end') {
      index += 1
      position = 'pattern-next'
      return
    }
    if (char === '|' || char === '&') {
      const doubled = next === char
      dangling = char === '|' || doubled
      index += doubled ? 2 : 1
      position = 'command'
      return
    }
    if (char === ';') {
      dangling = false
      const doubled = next === ';'
      index += doubled ? 2 : 1
      position = doubled && inCase() ? 'pattern' : 'command'
      return
    }
    if (char === '(' || char === ')') {
      index += 1
      if (char === '(' && position === 'pattern') position = 'pattern-next'
      else if (char === ')' && position === 'pattern-end') position = 'command'
      else if (char === ')' && blocks.at(-1) === '$)') leaveSubstitution()
      else if (char === ')') {
        close(')')
        position = 'argument'
      } else if (position === 'command') blocks.push(')')
      else {
        let after = index
        while (isBlank(text[after])) after += 1
        if (text[after] === ')') {
          index = after + 1
          position = 'command'
          dangling = true
        } else unsure = true
      }
      return
    }
    if (char === '<' && next === '<') {
      if (text[index + 2] === '<') {
        index += 3
        redirect = true
        return
      }
      const strip = text[index + 2] === '-'
      const found = delimiterAt(index + (strip ? 3 : 2))
      if (!found) {
        unsure = true
        index = text.length
        return
      }
      heredocs.push({ delimiter: found.value, strip, quoted: found.quoted })
      index = found.next
      return
    }
    index += next === '>' || next === '&' || next === '|' || (char === '<' && next === '>') ? 2 : 1
    redirect = true
  }

  const quotedParam = (): boolean => {
    for (let at = nested.length - 2; at >= 0; at -= 1) {
      const kind = nested[at]?.kind
      if (kind !== 'param') return kind === 'dquote' || kind === 'body'
    }
    return false
  }

  const ansiQuoteEnd = (from: number): number => {
    for (let at = from; at < text.length; at += text[at] === '\\' ? 2 : 1) {
      if (text[at] === "'") return at
    }
    return -1
  }

  const scanBody = (context: Extract<Nested, { kind: 'body' }>): void => {
    const doc = context.docs[0]
    if (context.lineStart && doc) {
      context.lineStart = false
      const end = text.indexOf('\n', index)
      const line = text.slice(index, end === -1 ? text.length : end)
      const closes = (doc.strip ? line.replace(/^\t+/, '') : line) === doc.delimiter
      if (closes || doc.quoted) {
        index = end === -1 ? text.length : end + 1
        context.lineStart = true
        if (closes) context.docs.shift()
        if (context.docs.length === 0) nested.pop()
        return
      }
    }
    const char = text[index] ?? ''
    const next = text[index + 1]
    if (char === '\n') context.lineStart = true
    else if (char === '\\') index += 1
    else if (char === '$' && (next === '(' || next === '{')) {
      substitution()
      return
    } else if (char === '`') nested.push({ kind: 'backtick' })
    index += 1
  }

  const scanNested = (context: Scanned): void => {
    if (context.kind === 'body') {
      scanBody(context)
      return
    }
    const char = text[index] ?? ''
    const next = text[index + 1]
    if (char === '\\') {
      index += 2
      return
    }
    if (context.kind === 'backtick') {
      if (char === '`') nested.pop()
      index += 1
      return
    }
    if (char === '$' && (next === '(' || next === '{')) {
      substitution()
      return
    }
    if (char === '`') {
      nested.push({ kind: 'backtick' })
      index += 1
      return
    }
    if (context.kind === 'dquote') {
      if (char === '"') nested.pop()
      index += 1
      return
    }
    if (char === '"') {
      nested.push({ kind: 'dquote' })
      index += 1
      return
    }
    if (char === "'" && !(context.kind === 'param' && quotedParam())) {
      const end = text.indexOf("'", index + 1)
      index = end === -1 ? text.length : end + 1
      return
    }
    const opener = context.kind === 'param' ? '{' : '('
    const closer = context.kind === 'param' ? '}' : ')'
    if (char === opener) context.depth += 1
    else if (char === closer) {
      context.depth -= 1
      if (context.depth === 0) nested.pop()
    }
    index += 1
  }

  while (index < text.length && !unsure) {
    const context = nested.at(-1)
    if (context && context.kind !== 'cmdsub') {
      scanNested(context)
      continue
    }
    const char = text[index] ?? ''
    const next = text[index + 1]
    if (char === '\\') {
      if (index + 1 >= text.length) return false
      if (next !== '\n') startWord(true)
      index += 2
    } else if (char === "'") {
      startWord(true)
      const end = text.indexOf("'", index + 1)
      if (end === -1) return false
      index = end + 1
    } else if (char === '$' && next === "'") {
      startWord(true)
      const end = ansiQuoteEnd(index + 2)
      if (end === -1) return false
      index = end + 1
    } else if (char === '"' || char === '`') {
      startWord(true)
      nested.push({ kind: char === '"' ? 'dquote' : 'backtick' })
      index += 1
    } else if (char === '$' && (next === '(' || next === '{')) {
      startWord(true)
      substitution()
    } else if (char === '#' && word === null) {
      const end = text.indexOf('\n', index)
      index = end === -1 ? text.length : end
    } else if (isBlank(char)) {
      endWord()
      index += 1
    } else if (char === '\n') {
      endWord()
      lineBreak()
      index += 1
      if (heredocs.length > 0) nested.push({ kind: 'body', docs: heredocs.splice(0), lineStart: true })
    } else if (OPERATORS.has(char)) {
      endWord()
      operator(char)
    } else {
      startWord(false)
      word = `${word ?? ''}${char}`
      index += 1
    }
  }
  if (unsure) return true
  if (nested.length > 0) return false
  endWord()
  if (unsure) return true
  return heredocs.length === 0 && !dangling && blocks.length === 0
}
