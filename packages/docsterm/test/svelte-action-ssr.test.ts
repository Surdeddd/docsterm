// @vitest-environment node
import { describe, expect, it } from 'vitest'

describe('docsTerminal action on the server', () => {
  it('runs without a DOM', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })

  it('imports in bare Node and exports the action and nothing else at run time', async () => {
    const entry = await import('../src/svelte/action.js')
    expect(Object.keys(entry)).toEqual(['docsTerminal'])
    expect(typeof entry.docsTerminal).toBe('function')
    expect(entry.docsTerminal.length).toBe(2)
  })
})
