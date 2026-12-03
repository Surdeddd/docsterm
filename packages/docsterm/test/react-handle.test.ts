import { describe, expectTypeOf, it } from 'vitest'
import type { TerminalHandle } from '../src/binding.js'
import type { DocsTerminalHandle } from '../src/react/index.js'

describe('the React handle type', () => {
  it('is the handle type of the core, so a control added to the core is a method of the ref', () => {
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<TerminalHandle>()
  })
})
