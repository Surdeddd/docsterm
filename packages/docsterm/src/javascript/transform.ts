import type { ClassDeclaration, Comment, FunctionDeclaration, Node, Options, Pattern, Program, Token, VariableDeclaration } from 'acorn'

type Acorn = typeof import('acorn')

type AnyNode = Node & Record<string, unknown>

interface Edit {
  start: number
  end: number
  text: string
}

export type TransformResult =
  | { ok: true; code: string; declarations: string; lets: string[]; consts: string[]; async: boolean }
  | { ok: false; error: string }

const OPTIONS: Options = { ecmaVersion: 'latest', sourceType: 'script', allowAwaitOutsideFunction: true }

const RESTRICTED_GLOBALS = new Set(['undefined', 'NaN', 'Infinity'])

const SCOPE_BOUNDARIES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'StaticBlock'])

let loading: Promise<Acorn> | null = null
let loaded: Acorn | null = null

function loadAcorn(): Promise<Acorn> {
  if (loading === null) {
    loading = import('acorn').then(
      (acorn) => {
        loaded = acorn
        return acorn
      },
      (error: unknown) => {
        loading = null
        throw error
      },
    )
  }
  return loading
}

export function preloadTransform(): void {
  loadAcorn().catch(() => {})
}

const isNode = (value: unknown): value is AnyNode =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'

function childrenOf(node: AnyNode): AnyNode[] {
  const children: AnyNode[] = []
  for (const key of Object.keys(node)) {
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) children.push(item)
    } else if (isNode(value)) {
      children.push(value)
    }
  }
  return children
}

function collectNames(pattern: Pattern | null | undefined, names: string[]): void {
  if (!pattern) return
  if (pattern.type === 'Identifier') names.push(pattern.name)
  else if (pattern.type === 'ObjectPattern') {
    for (const property of pattern.properties) {
      collectNames(property.type === 'RestElement' ? property.argument : property.value, names)
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) collectNames(element, names)
  } else if (pattern.type === 'RestElement') collectNames(pattern.argument, names)
  else if (pattern.type === 'AssignmentPattern') collectNames(pattern.left, names)
}

function parseFailure(acorn: Acorn, source: string): Error | null {
  try {
    acorn.parse(source, OPTIONS)
    return null
  } catch (error) {
    return error instanceof Error ? error : new SyntaxError(String(error))
  }
}

function wrapObject(acorn: Acorn, source: string): string | null {
  const trimmed = source.trim()
  if (!trimmed.startsWith('{') || trimmed.endsWith(';')) return null
  const wrapped = `(${source}\n)`
  return parseFailure(acorn, wrapped) === null ? wrapped : null
}

function parseProgram(acorn: Acorn, source: string): { program: Program; source: string } | { error: Error } {
  const wrapped = wrapObject(acorn, source)
  if (wrapped !== null) return { program: acorn.parse(wrapped, OPTIONS), source: wrapped }
  try {
    return { program: acorn.parse(source, OPTIONS), source }
  } catch (error) {
    return { error: error instanceof Error ? error : new SyntaxError(String(error)) }
  }
}

function applyEdits(source: string, edits: Edit[]): string {
  const ordered = edits
    .map((edit, index) => ({ edit, index }))
    .sort((left, right) => left.edit.start - right.edit.start || left.index - right.index)
  let result = ''
  let cursor = 0
  for (const { edit } of ordered) {
    result += source.slice(cursor, edit.start) + edit.text
    cursor = Math.max(cursor, edit.end)
  }
  return result + source.slice(cursor)
}

function declarationEdits(node: VariableDeclaration, source: string, edits: Edit[], names: string[]): void {
  edits.push({ start: node.start, end: node.start + node.kind.length, text: 'var {} = [' })
  for (const declarator of node.declarations) {
    collectNames(declarator.id, names)
    if (!declarator.init && node.kind === 'var') continue
    edits.push({ start: declarator.start, end: declarator.start, text: '(' })
    edits.push({ start: declarator.end, end: declarator.end, text: declarator.init ? ')' : ' = undefined)' })
  }
  const last = node.declarations[node.declarations.length - 1]
  if (last) edits.push({ start: last.end, end: last.end, text: ']' })
  if (source[node.end - 1] !== ';') edits.push({ start: node.end, end: node.end, text: ';' })
}

function returnLastExpression(program: Program, source: string, edits: Edit[]): void {
  let lastIndex = program.body.length - 1
  while (lastIndex >= 0 && program.body[lastIndex]?.type === 'EmptyStatement') lastIndex -= 1
  const last = program.body[lastIndex]
  if (!last || last.type !== 'ExpressionStatement') return
  const close = source[last.end - 1] === ';' ? last.end - 1 : last.end
  edits.push({ start: last.start, end: last.start, text: 'return { value: (' })
  edits.push({ start: close, end: close, text: ') }' })
}

function lexicalNames(statements: readonly AnyNode[]): string[] {
  const names: string[] = []
  for (const statement of statements) {
    if (statement.type === 'VariableDeclaration') {
      const declaration = statement as unknown as VariableDeclaration
      if (declaration.kind !== 'var') for (const declarator of declaration.declarations) collectNames(declarator.id, names)
    } else if (statement.type === 'ClassDeclaration') {
      names.push((statement as unknown as ClassDeclaration).id.name)
    }
  }
  return names
}

function lexicalScope(node: AnyNode): string[] | null {
  if (node.type === 'BlockStatement') return lexicalNames(node.body as AnyNode[])
  if (node.type === 'SwitchStatement') {
    const statements: AnyNode[] = []
    for (const branch of node.cases as AnyNode[]) statements.push(...(branch.consequent as AnyNode[]))
    return lexicalNames(statements)
  }
  if (node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
    const head = (node.type === 'ForStatement' ? node.init : node.left) as AnyNode | null
    return head !== null && head.type === 'VariableDeclaration' ? lexicalNames([head]) : null
  }
  if (node.type === 'CatchClause') {
    const param = node.param as Pattern | null
    if (param === null || param.type === 'Identifier') return null
    const names: string[] = []
    collectNames(param, names)
    return names
  }
  return null
}

function isStrict(program: Program): boolean {
  for (const statement of program.body) {
    if (statement.type !== 'ExpressionStatement' || typeof statement.directive !== 'string') return false
    if (statement.directive === 'use strict') return true
  }
  return false
}

const isDirective = (statement: Program['body'][number]): boolean =>
  statement.type === 'ExpressionStatement' && typeof statement.directive === 'string'

const distinct = (names: readonly string[]): string[] => names.filter((name, index) => names.indexOf(name) === index)

function rewrite(program: Program, source: string): TransformResult {
  const edits: Edit[] = []
  const names: string[] = []
  const blockFunctions: Array<{ declaration: FunctionDeclaration; wrap: boolean }> = []
  const guards = new Map<AnyNode, string[]>()
  const strict = isStrict(program)
  const topLexical = lexicalNames(program.body as unknown as AnyNode[])
  const functions = distinct(
    program.body.flatMap((statement) => (statement.type === 'FunctionDeclaration' ? [statement.id.name] : [])),
  )
  let isAsync = false

  const first = program.body.find((statement) => !isDirective(statement))
  if (first !== undefined && functions.length > 0) {
    const bindings = functions.map((name) => `this.${name} = ${name}`).join(', ')
    edits.push({ start: first.start, end: first.start, text: `var {} = [${bindings}]; ` })
  }

  const guard = (owner: AnyNode, name: string): void => {
    const list = guards.get(owner) ?? []
    if (!list.includes(name)) list.push(name)
    guards.set(owner, list)
  }

  const visit = (node: AnyNode, parent: AnyNode | null, scopes: readonly string[][], owner: AnyNode): void => {
    if (node.type === 'AwaitExpression') isAsync = true
    if (node.type === 'ForOfStatement' && node.await === true) isAsync = true
    if (node.type === 'VariableDeclaration' && parent !== null && parent.type !== 'Program') {
      const declaration = node as unknown as VariableDeclaration
      if (declaration.kind === 'var') {
        const head =
          (parent.type === 'ForStatement' && parent.init === node) ||
          ((parent.type === 'ForInStatement' || parent.type === 'ForOfStatement') && parent.left === node)
        if (head) {
          for (const declarator of declaration.declarations) collectNames(declarator.id, names)
          edits.push({ start: declaration.start, end: declaration.start + 3, text: '' })
          const initialized = declaration.declarations[0]
          if (parent.type === 'ForInStatement' && initialized?.init) {
            const right = parent.right as AnyNode
            const name = source.slice(initialized.id.start, initialized.id.end)
            const init = source.slice(initialized.init.start, initialized.init.end)
            edits.push({ start: initialized.id.end, end: initialized.init.end, text: '' })
            edits.push({ start: right.start, end: right.start, text: `(${name} = ${init}, ` })
            edits.push({ start: right.end, end: right.end, text: ')' })
          }
        } else {
          declarationEdits(declaration, source, edits, names)
        }
      }
    }
    if (node.type === 'FunctionDeclaration' && parent !== null && parent.type !== 'Program') {
      const declaration = node as unknown as FunctionDeclaration
      const wrap = parent.type === 'IfStatement'
      const enclosing = wrap ? scopes : scopes.slice(0, -1)
      const name = declaration.id.name
      const nested = enclosing.some((scope) => scope !== topLexical && scope.includes(name))
      if (!declaration.generator && !declaration.async && !nested) {
        if (!enclosing.includes(topLexical) || !topLexical.includes(name)) blockFunctions.push({ declaration, wrap })
        else if (!strict) guard(wrap ? node : owner, name)
      }
    }
    if (parent !== null && SCOPE_BOUNDARIES.has(node.type)) return
    const scope = lexicalScope(node)
    const inner = scope === null ? scopes : scopes.concat([scope])
    const next = node.type === 'BlockStatement' || node.type === 'SwitchStatement' ? node : owner
    for (const child of childrenOf(node)) visit(child, node, inner, next)
  }

  const lets: string[] = []
  const consts: string[] = []
  const root = program as unknown as AnyNode
  for (const statement of program.body) {
    const node = statement as unknown as AnyNode
    if (statement.type === 'VariableDeclaration' && (statement.kind === 'var' || statement.kind === 'let' || statement.kind === 'const')) {
      declarationEdits(statement, source, edits, names)
      if (statement.kind !== 'var') {
        for (const declarator of statement.declarations) collectNames(declarator.id, statement.kind === 'const' ? consts : lets)
      }
    } else if (statement.type === 'ClassDeclaration') {
      const declaration = statement as ClassDeclaration
      names.push(declaration.id.name)
      lets.push(declaration.id.name)
      edits.push({ start: declaration.start, end: declaration.start, text: `var {} = [${declaration.id.name} = ` })
      edits.push({ start: declaration.end, end: declaration.end, text: '];' })
    } else if (statement.type === 'FunctionDeclaration') {
      continue
    }
    visit(node, root, [topLexical], root)
  }

  for (const [owner, list] of guards) {
    const inside = owner.type === 'FunctionDeclaration'
    edits.push({ start: owner.start, end: owner.start, text: `{ let ${list.join(', ')}; ${inside ? '{ ' : ''}` })
    edits.push({ start: owner.end, end: owner.end, text: inside ? ' } }' : ' }' })
  }
  if (isAsync && !strict) {
    for (const { declaration, wrap } of blockFunctions) {
      const name = declaration.id.name
      names.push(name)
      if (wrap) edits.push({ start: declaration.start, end: declaration.start, text: '{ ' })
      edits.push({ start: declaration.end, end: declaration.end, text: ` this.${name} = ${name};${wrap ? ' }' : ''}` })
    }
  }
  const restricted = lets.concat(consts).find((name) => RESTRICTED_GLOBALS.has(name))
  if (restricted !== undefined) return { ok: false, error: `SyntaxError: Identifier '${restricted}' has already been declared` }
  const unique = distinct(names)
  const parts = unique.length > 0 ? [`var ${unique.join(', ')};`] : []
  for (const name of functions) parts.push(`function ${name}() {}`)
  const declarations = parts.join(' ')
  if (!isAsync) return { ok: true, code: applyEdits(source, edits), declarations, lets, consts, async: false }
  returnLastExpression(program, source, edits)
  return { ok: true, code: `(async () => {\n${applyEdits(source, edits)}\n})()`, declarations, lets, consts, async: true }
}

export async function transformSource(source: string): Promise<TransformResult> {
  const acorn = await loadAcorn()
  const parsed = parseProgram(acorn, source.startsWith('#!') ? `//${source.slice(2)}` : source)
  if ('error' in parsed) return { ok: false, error: `SyntaxError: ${parsed.error.message}` }
  return rewrite(parsed.program, parsed.source)
}

function endsWithLineContinuation(source: string): boolean {
  let end = source.length
  const last = source.charCodeAt(end - 1)
  if (last === 10 || last === 13 || last === 0x2028 || last === 0x2029) {
    end -= last === 10 && source.charCodeAt(end - 2) === 13 ? 2 : 1
  }
  return source.charCodeAt(end - 1) === 92
}

function isRecoverable(acorn: Acorn, source: string): boolean {
  const failure = parseFailure(acorn, source)
  if (failure === null) return false
  const message = failure.message
  if (message.startsWith('Unterminated template') || message.startsWith('Unterminated comment')) return true
  if (message.startsWith('Missing catch or finally clause')) return Number((failure as { raisedAt?: unknown }).raisedAt) >= source.length
  if (endsWithLineContinuation(source)) return message.startsWith('Unterminated string constant')
  const position = (failure as { pos?: unknown }).pos
  if (typeof position !== 'number') return false
  if (position >= source.length) return true
  const trimmed = source.trimEnd()
  return trimmed.endsWith('?.') && position >= trimmed.length - 2
}

export async function isCompleteSource(source: string): Promise<boolean> {
  const acorn = await loadAcorn()
  if (!('error' in parseProgram(acorn, source))) return true
  if (isRecoverable(acorn, source)) return false
  return !(/^\s*\{/.test(source) && isRecoverable(acorn, `(${source}`))
}

function trimBlankLines(text: string): string {
  const lines = text.split('\n')
  let first = 0
  let last = lines.length - 1
  while (first <= last && (lines[first] as string).trim() === '') first += 1
  while (last >= first && (lines[last] as string).trim() === '') last -= 1
  return lines.slice(first, last + 1).join('\n')
}

function lineBreakBetween(source: string, comments: readonly Comment[], from: number, to: number): number {
  for (let index = source.indexOf('\n', from); index !== -1 && index < to; index = source.indexOf('\n', index + 1)) {
    if (!comments.some((comment) => comment.start < index && index < comment.end)) return index
  }
  return -1
}

function hoistedNames(statement: AnyNode): string[] {
  if (statement.type === 'FunctionDeclaration') return [(statement as unknown as FunctionDeclaration).id.name]
  const names: string[] = []
  const walk = (node: AnyNode): void => {
    if (node.type === 'VariableDeclaration' && (node as unknown as VariableDeclaration).kind === 'var') {
      for (const declarator of (node as unknown as VariableDeclaration).declarations) collectNames(declarator.id, names)
    }
    if (SCOPE_BOUNDARIES.has(node.type)) return
    for (const child of childrenOf(node)) walk(child)
  }
  walk(statement)
  return names
}

function isPropertyName(node: AnyNode, parent: AnyNode | null): boolean {
  if (parent === null) return false
  if (parent.type === 'MemberExpression') return parent.property === node && parent.computed !== true
  if (parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') {
    return parent.key === node && parent.computed !== true && parent.shorthand !== true
  }
  if (parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') return parent.label === node
  return parent.type === 'MetaProperty'
}

function referencedNames(statement: AnyNode): Set<string> {
  const names = new Set<string>()
  const walk = (node: AnyNode, parent: AnyNode | null): void => {
    if (node.type === 'Identifier' && !isPropertyName(node, parent)) names.add(node.name as string)
    for (const child of childrenOf(node)) walk(child, node)
  }
  walk(statement, null)
  return names
}

interface Hoisted {
  functions: string[]
  vars: string[]
}

interface Span {
  start: number
  end: number
}

function tailHoisted(acorn: Acorn, tail: string): Hoisted {
  const types = acorn.tokTypes
  const opening = new Set([types.parenL, types.bracketL, types.braceL, types.dollarBraceL])
  const closing = new Set([types.parenR, types.bracketR, types.braceR])
  const hoisted: Hoisted = { functions: [], vars: [] }
  const declarations: Array<{ depth: number; binding: boolean }> = []
  let depth = 0
  let named = false
  try {
    for (const token of acorn.tokenizer(tail, OPTIONS)) {
      if (opening.has(token.type)) depth += 1
      else if (closing.has(token.type)) depth -= 1
      let declaration = declarations.at(-1)
      while (declaration !== undefined && depth < declaration.depth) {
        declarations.pop()
        declaration = declarations.at(-1)
      }
      const name = token.type === types.name ? String((token as Token & { value: unknown }).value) : null
      if (name !== null && named) hoisted.functions.push(name)
      else if (name !== null && declaration?.binding === true) hoisted.vars.push(name)
      else if (token.type === types._var) declarations.push({ depth, binding: true })
      else if (declaration !== undefined && depth === declaration.depth) {
        if (token.type === types.eq) declaration.binding = false
        else if (token.type === types.comma) declaration.binding = true
        else if (token.type === types.semi) declarations.pop()
      }
      named = token.type === types._function || (named && token.type === types.star)
    }
  } catch {
    return hoisted
  }
  return hoisted
}

function usesHoistedName(statements: readonly AnyNode[], later: Hoisted = { functions: [], vars: [] }): boolean {
  const bodies = new Map<string, Set<string>>()
  const declared = new Set<string>()
  const reached = new Set<string>()
  const live = new Set<string>()
  const wake = (name: string): void => {
    const pending = [name]
    while (pending.length > 0) {
      const current = pending.pop() as string
      const body = bodies.get(current)
      if (body === undefined || live.has(current)) continue
      live.add(current)
      for (const used of body) {
        reached.add(used)
        if (bodies.has(used) && !live.has(used)) pending.push(used)
      }
    }
  }
  for (const statement of statements) {
    const names = hoistedNames(statement)
    const isFunction = statement.type === 'FunctionDeclaration'
    const hoisted = isFunction ? names : names.filter((name) => !declared.has(name))
    if (hoisted.some((name) => reached.has(name))) return true
    for (const name of names) declared.add(name)
    const used = referencedNames(statement)
    if (isFunction) {
      const name = names[0] as string
      bodies.set(name, used)
      if (reached.has(name)) wake(name)
      continue
    }
    for (const name of used) {
      reached.add(name)
      wake(name)
    }
  }
  return later.functions.some((name) => reached.has(name)) || later.vars.some((name) => !declared.has(name) && reached.has(name))
}

function trimUnfinished(text: string): string {
  const lines = text.split('\n')
  let first = 0
  while ((lines[first] as string).trim() === '') first += 1
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.slice(first).join('\n')
}

function markDirectives(statements: Program['body'], source: string): void {
  for (const statement of statements) {
    if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'Literal') return
    const { value, raw } = statement.expression
    if (typeof value !== 'string' || !`'"`.includes(source[statement.start] as string)) return
    statement.directive = String(raw).slice(1, -1)
  }
}

function statementStart(source: string, comments: readonly Comment[], from: number): number {
  const ends = new Map(comments.map((comment) => [comment.start, comment.end]))
  const visible = /\S/g
  let position = from
  for (;;) {
    visible.lastIndex = position
    const found = (visible.exec(source) as RegExpExecArray).index
    const end = ends.get(found)
    if (end === undefined) return found
    position = end
  }
}

const endsInsideToken = (failure: unknown): boolean =>
  /^Unterminated (template|comment)/.test(String((failure as { message?: unknown }).message))

function splitWith(acorn: Acorn, text: string): string[] {
  if (text.trim() === '') return []
  const source = text.startsWith('#!') ? `//${text.slice(2)}` : text
  const comments: Comment[] = []
  const program = { type: 'Program', start: 0, end: 0, body: [], sourceType: 'script' } as unknown as Program
  let tail: Span | null = null
  let finish = trimBlankLines
  try {
    acorn.parse(source, { ...OPTIONS, onComment: comments, program })
  } catch (error) {
    if (wrapObject(acorn, source) !== null) return [trimBlankLines(text)]
    if (!isRecoverable(acorn, source)) {
      const object = /^\s*\{/.test(source) && isRecoverable(acorn, `(${source}`)
      return [(object && endsInsideToken(parseFailure(acorn, `(${source}`)) ? trimUnfinished : trimBlankLines)(text)]
    }
    markDirectives(program.body, source)
    tail = { start: statementStart(source, comments, program.body[program.body.length - 1]?.end ?? 0), end: source.length }
    if (endsInsideToken(error)) finish = trimUnfinished
  }
  const statements = program.body.filter((statement) => statement.type !== 'EmptyStatement')
  const later = tail === null ? undefined : tailHoisted(acorn, source.slice(tail.start))
  if (statements.length === 0 || isStrict(program) || usesHoistedName(statements as unknown as AnyNode[], later)) return [finish(text)]
  const bounds: Span[] = tail === null ? statements : [...statements, tail]
  const pieces: string[] = []
  let start = 0
  for (let index = 0; index < bounds.length - 1; index += 1) {
    const cut = lineBreakBetween(source, comments, (bounds[index] as Span).end, (bounds[index + 1] as Span).start)
    if (cut === -1) continue
    pieces.push(trimBlankLines(text.slice(start, cut)))
    start = cut + 1
  }
  pieces.push(finish(text.slice(start)))
  return pieces
}

export function splitSource(text: string): string[] | Promise<string[]> {
  if (loaded !== null) return splitWith(loaded, text)
  return loadAcorn().then(
    (acorn) => splitWith(acorn, text),
    () => [text],
  )
}
