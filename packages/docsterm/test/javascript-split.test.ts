import { describe, expect, it, vi } from 'vitest'
import { createJavaScriptBackend } from '../src/javascript/index.js'
import { excess } from './timing.js'

const backend = () => {
  const createWorker = vi.fn(() => {
    throw new Error('split must not start the worker')
  })
  return { backend: createJavaScriptBackend({ createWorker }), createWorker }
}

const split = async (text: string): Promise<string[]> => {
  const { backend: js, createWorker } = backend()
  const pieces = await js.split?.(text)
  expect(createWorker).not.toHaveBeenCalled()
  return pieces ?? ['split is missing']
}

describe('split', () => {
  it('keeps a two-line method chain in one piece', async () => {
    expect(await split('[1, 2, 3]\n  .map((n) => n * 2)')).toEqual(['[1, 2, 3]\n  .map((n) => n * 2)'])
    expect(await split("const data = await fetch('/api/users')\n  .then((res) => res.json())\ndata")).toEqual([
      "const data = await fetch('/api/users')\n  .then((res) => res.json())",
      'data',
    ])
  })

  it('gives two statements on two lines as two pieces', async () => {
    expect(await split('const a = 1\na + 1')).toEqual(['const a = 1', 'a + 1'])
  })

  it('keeps statements that share a line in one piece', async () => {
    expect(await split('let n = 0; n++; n\nn * 2')).toEqual(['let n = 0; n++; n', 'n * 2'])
  })

  it('keeps a comment with the statement that follows it, and trailing comments with the last piece', async () => {
    expect(await split('// the list\nconst list = [1]\n\n/* double\n   it */\nlist.map((n) => n * 2) // done\n// end')).toEqual([
      '// the list\nconst list = [1]',
      '/* double\n   it */\nlist.map((n) => n * 2) // done\n// end',
    ])
    expect(await split('a() /* runs\nover */\nb()')).toEqual(['a() /* runs\nover */', 'b()'])
  })

  it('keeps a function with blank lines inside as one piece, and drops blank lines around pieces', async () => {
    const fn = 'function total(items) {\n  let sum = 0\n\n  for (const item of items) sum += item\n\n  return sum\n}'
    expect(await split(fn)).toEqual([fn])
    expect(await split(`\n\n${fn}\n\n\ntotal([1, 2])\n\n`)).toEqual([fn, 'total([1, 2])'])
  })

  it('gives back a wrong text as one piece without blank lines around it, even when it also ends unfinished', async () => {
    expect(await split('let x = 1\nlet y = ;\nx')).toEqual(['let x = 1\nlet y = ;\nx'])
    expect(await split('let x = 1\nlet y = ;\nfoo(\n')).toEqual(['let x = 1\nlet y = ;\nfoo('])
    expect(await split('\n\nconsole.log(1)\nlet y = ;\n\n')).toEqual(['console.log(1)\nlet y = ;'])
    expect(await split('let x = 1\nlet x = [')).toEqual(['let x = 1\nlet x = ['])
    expect(await split('a()\n{\n  "a": 1,')).toEqual(['a()\n{\n  "a": 1,'])
    expect(await split('{ a b\n')).toEqual(['{ a b'])
    expect(await split('a()\ntry {\n  b()\n}\nc()')).toEqual(['a()\ntry {\n  b()\n}\nc()'])
  })

  it('takes a try block without catch or finally at the very end as unfinished, and before another statement as wrong', async () => {
    expect(await split('a()\ntry {\n  b()\n}')).toEqual(['a()', 'try {\n  b()\n}'])
    expect(await split('a()\ntry {\n  b()\n} // later\n\n')).toEqual(['a()', 'try {\n  b()\n} // later'])
    const { backend: js } = backend()
    await js.split?.('1')
    expect(await js.isComplete?.('try {\n  b()\n}')).toBe(false)
    expect(await js.isComplete?.('function f() {\n  try {\n  }')).toBe(false)
    expect(await js.isComplete?.('try {\n  b()\n}\nc()')).toBe(true)
    expect(await js.isComplete?.('try {\n  b()\n} finally {}')).toBe(true)
  })

  it('gives the finished statements before an unfinished tail as pieces, and the tail as the last piece', async () => {
    expect(await split('let x = 1\nfoo(')).toEqual(['let x = 1', 'foo('])
    expect(await split('a()\nb(')).toEqual(['a()', 'b('])
    expect(await split('// setup\nconst a = 1\n\nconst b = 2\n\n// call\nfoo(a,\n  b,\n')).toEqual([
      '// setup\nconst a = 1',
      'const b = 2',
      '// call\nfoo(a,\n  b,',
    ])
    expect(await split('#!/usr/bin/env node\nconsole.log(1)\nfoo(')).toEqual(['#!/usr/bin/env node\nconsole.log(1)', 'foo('])
    expect(await split('a();\n;\nb(')).toEqual(['a();', ';\nb('])
    expect(await split('a()\nb()\n/* note')).toEqual(['a()', 'b()\n/* note'])
    expect(await split('a() // note\nfoo(')).toEqual(['a() // note', 'foo('])
    expect(await split('a() /* c */\nfoo(')).toEqual(['a() /* c */', 'foo('])
  })

  it('keeps an unfinished tail with the statements that share its line, or that it continues', async () => {
    expect(await split('x = 1\na(); b(\n  1,')).toEqual(['x = 1', 'a(); b(\n  1,'])
    expect(await split('a = b\n(c')).toEqual(['a = b\n(c'])
    expect(await split('const x = \n1 +\n')).toEqual(['const x = \n1 +'])
    expect(await split('\n\n{\n  "a": 1,\n')).toEqual(['{\n  "a": 1,'])
    expect(await split('{\n  "a": 1,\n\n\n')).toEqual(['{\n  "a": 1,'])
  })

  it('drops blank lines after an unfinished tail, but keeps those inside an unfinished template or comment', async () => {
    expect(await split('let x = 1\nfoo(\n\n\n')).toEqual(['let x = 1', 'foo('])
    expect(await split('const a = 1\nconst s = `line\n\n')).toEqual(['const a = 1', 'const s = `line\n'])
    expect(await split('a()\nb()\n/* note\n\n')).toEqual(['a()', 'b()\n/* note\n'])
    expect(await split('{\n  "a": `x\n\n')).toEqual(['{\n  "a": `x\n'])
    expect(await split("const a = 1\nconst s = 'one \\\n")).toEqual(['const a = 1', "const s = 'one \\"])
  })

  it('keeps an unfinished block whole when a statement before the tail reaches a name the tail hoists', async () => {
    const whole = [
      'main()\nfunction main() {\n  return 1',
      'console.log(v)\nvar v = [',
      'console.log(w)\nfor (var i = 0, w = 1; i < 2; i++) {',
      'function f() { return 1 }\nf()\nfunction f() {',
      'function total() { return sum() }\ntotal()\nfunction sum() {',
      'gen()\nfunction* gen() {',
      'console.log(k)\nfor (var k in obj) {',
      'console.log(b)\nvar a = function () { var inner = 1 }, b = [',
      'console.log(b)\nvar a = { var: 1 }, b = [',
      "'use strict'\nx = 1\nfoo(",
      '"directive"\n"use strict"\nx = 1\nfoo(',
    ]
    for (const text of whole) expect(await split(text)).toEqual([text])
  })

  it('splits before an unfinished tail whose hoisted names nothing before it reaches', async () => {
    expect(await split('const items = [1]\nfunction total() {\n  return items.length')).toEqual([
      'const items = [1]',
      'function total() {\n  return items.length',
    ])
    expect(await split('var x = 1\nx\nvar x = [')).toEqual(['var x = 1', 'x', 'var x = ['])
    expect(await split('const list = [1]\nvar total = list.reduce((a, b) => a + b,')).toEqual([
      'const list = [1]',
      'var total = list.reduce((a, b) => a + b,',
    ])
    expect(await split('obj.start()\nconst run = function start() {')).toEqual(['obj.start()', 'const run = function start() {'])
    expect(await split('for (var k in obj) {}\nobj\nvar later = [')).toEqual(['for (var k in obj) {}', 'obj', 'var later = ['])
    expect(await split('("use strict")\nx = 1\nfoo(')).toEqual(['("use strict")', 'x = 1', 'foo('])
    expect(await split("1\n'use strict'\nfoo(")).toEqual(['1', "'use strict'", 'foo('])
  })

  it('gives no pieces for an empty or blank text, and one piece for a text of comments only', async () => {
    expect(await split('')).toEqual([])
    expect(await split(' \n\t\n')).toEqual([])
    expect(await split('\n// just\n// notes\n')).toEqual(['// just\n// notes'])
  })

  it('skips empty statements, reads an object literal as one value and accepts a hashbang', async () => {
    expect(await split('a();\n;\nb()')).toEqual(['a();', ';\nb()'])
    expect(await split(';;')).toEqual([';;'])
    expect(await split('{\n  "a": 1,\n  "b": 2\n}')).toEqual(['{\n  "a": 1,\n  "b": 2\n}'])
    expect(await split('{}\n[1, 2].map((n) => n)')).toEqual(['{}', '[1, 2].map((n) => n)'])
    expect(await split('#!/usr/bin/env node\nconsole.log(1)\n2')).toEqual(['#!/usr/bin/env node\nconsole.log(1)', '2'])
  })

  it("keeps a block whose directive prologue holds 'use strict' as one piece [R-5]", async () => {
    expect(await split("'use strict'\nundeclared = 1\nundeclared")).toEqual(["'use strict'\nundeclared = 1\nundeclared"])
    expect(await split("\n// strict\n'use strict';\nfunction f() { return this === undefined }\nf()\n")).toEqual([
      "// strict\n'use strict';\nfunction f() { return this === undefined }\nf()",
    ])
    expect(await split("'other directive'\n'use strict'\na()\nb()")).toEqual(["'other directive'\n'use strict'\na()\nb()"])
    expect(await split("a()\n'use strict'\nb()")).toEqual(['a()', "'use strict'", 'b()'])
    expect(await split("'not strict'\na()")).toEqual(["'not strict'", 'a()'])
  })

  it('keeps a block whole when an earlier statement uses a function or var declared below it [R-6]', async () => {
    const call = "main()\nasync function main() {\n  return 'ran'\n}"
    expect(await split(call)).toEqual([call])
    expect(await split('console.log(v)\nvar v = 1')).toEqual(['console.log(v)\nvar v = 1'])
    expect(await split('if (ready) start()\nfor (var ready = 1; !ready;) {}\nfunction start() {}')).toEqual([
      'if (ready) start()\nfor (var ready = 1; !ready;) {}\nfunction start() {}',
    ])
    expect(await split("const run = () => helper()\nfunction helper() { return 'h' }\nrun()")).toEqual([
      "const run = () => helper()\nfunction helper() { return 'h' }\nrun()",
    ])
  })

  it('still splits a block that declares before it uses, or only shares a property name [R-6]', async () => {
    expect(await split('function f() { return 1 }\nf()')).toEqual(['function f() { return 1 }', 'f()'])
    expect(await split('var v = 1\nconsole.log(v)')).toEqual(['var v = 1', 'console.log(v)'])
    expect(await split('obj.main()\nlabel: for (;;) break label\nfunction main() {}')).toEqual([
      'obj.main()',
      'label: for (;;) break label',
      'function main() {}',
    ])
    expect(await split('const later = { start: 1 }\nfunction start() {}')).toEqual(['const later = { start: 1 }', 'function start() {}'])
  })

  it('splits function declarations whose bodies use a later one when nothing calls them before it [N-3]', async () => {
    const helpers = [
      'function formatPrice(cents) { return currency(cents / 100) }',
      "function currency(n) { return '$' + n.toFixed(2) }",
      'formatPrice(1999)',
      'formatPrice(5)',
    ]
    expect(await split(helpers.join('\n'))).toEqual(helpers)
    const recursive = [
      'function isEven(n) { return n === 0 ? true : isOdd(n - 1) }',
      'function isOdd(n) { return n === 0 ? false : isEven(n - 1) }',
      'isEven(4)',
      'isOdd(3)',
    ]
    expect(await split(recursive.join('\n'))).toEqual(recursive)
    expect(await split('for (var i = 0; i < 2; i++) {}\nfor (var i = 0; i < 3; i++) {}\ni')).toEqual([
      'for (var i = 0; i < 2; i++) {}',
      'for (var i = 0; i < 3; i++) {}',
      'i',
    ])
    expect(await split('var x = 1\nx\nvar x = 2\nx')).toEqual(['var x = 1', 'x', 'var x = 2', 'x'])
  })

  it('keeps a block whole when a call before a later declaration reaches it through a function body [N-3]', async () => {
    const reached = 'function total(items) { return sum(items) }\ntotal([1, 2])\nfunction sum(list) { return list.length }'
    expect(await split(reached)).toEqual([reached])
    const chain = 'function a() { return b() }\nfunction b() { return c() }\na()\nfunction c() { return 1 }'
    expect(await split(chain)).toEqual([chain])
    expect(await split("main()\nfunction main() { return 'ran' }")).toEqual(["main()\nfunction main() { return 'ran' }"])
    expect(await split('console.log(v)\nvar v = 1')).toEqual(['console.log(v)\nvar v = 1'])
  })

  it('keeps a block whole when a function is declared again below a use, as in the hoisting demo [N-A]', async () => {
    const demo = 'function foo() { return 1 }\nconsole.log(foo())\nfunction foo() { return 2 }'
    expect(await split(demo)).toEqual([demo])
    const arrow = "var greet = () => 'arrow'\ngreet()\nfunction greet() { return 'decl' }\ngreet()"
    expect(await split(arrow)).toEqual([arrow])
    expect(await split('function a() {}\nfunction a() { return 2 }\na()')).toEqual(['function a() {}', 'function a() { return 2 }', 'a()'])
  })

  it('splits a long paste in time close to parsing it once [N-B]', async () => {
    const acorn = await import('acorn')
    const lines: string[] = []
    for (let index = 0; index < 1000; index += 1) {
      lines.push(index === 0 ? 'function f0() { return 0 }' : `function f${index}() { return f${index - 1}() }`, `f${index}()`)
    }
    const text = lines.join('\n')
    const { backend: js } = backend()
    expect(await js.split?.(text)).toHaveLength(2000)
    const fastest = (work: () => unknown): number => {
      let best = Number.POSITIVE_INFINITY
      for (let round = 0; round < 3; round += 1) {
        const started = performance.now()
        work()
        best = Math.min(best, performance.now() - started)
      }
      return best
    }
    const parsing = fastest(() => acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowAwaitOutsideFunction: true }))
    const splitting = fastest(() => js.split?.(text))
    expect(splitting).toBeLessThan(parsing * 25 + 50)
  }, 60_000)

  it('cuts a long paste before its unfinished tail in time close to splitting it finished', async () => {
    const lines: string[] = []
    for (let index = 0; index < 1000; index += 1) {
      lines.push(index === 0 ? 'function f0() { return 0 }' : `function f${index}() { return f${index - 1}() }`, `f${index}()`)
    }
    const items: string[] = []
    for (let index = 0; index < 1000; index += 1) items.push(`  ${index},`)
    const tail = `const data = [\n${items.join('\n')}`
    const unfinished = `${lines.join('\n')}\n${tail}`
    const finished = `${unfinished}\n]`
    const { backend: js } = backend()
    const pieces = await js.split?.(unfinished)
    expect(pieces).toHaveLength(2001)
    expect(pieces?.at(-1)).toBe(tail)
    expect(await js.split?.(finished)).toHaveLength(2001)
    const ratio = await excess(
      async () => js.split?.(unfinished),
      async () => js.split?.(finished),
      2,
      5,
    )
    expect(ratio).toBeLessThan(1)
  }, 60_000)

  it('answers at once once the parser is loaded', async () => {
    const { backend: js } = backend()
    await js.split?.('1')
    expect(js.split?.('1\n2')).toEqual(['1', '2'])
  })
})
