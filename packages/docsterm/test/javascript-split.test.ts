import { describe, expect, it, vi } from 'vitest'
import { createJavaScriptBackend } from '../src/javascript/index.js'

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

  it('gives back the text as one piece when it does not parse', async () => {
    expect(await split('const x = \n1 +\n')).toEqual(['const x = \n1 +\n'])
    expect(await split('a()\nb(')).toEqual(['a()\nb('])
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

  it('answers at once once the parser is loaded', async () => {
    const { backend: js } = backend()
    await js.split?.('1')
    expect(js.split?.('1\n2')).toEqual(['1', '2'])
  })
})
