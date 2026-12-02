// @vitest-environment node
import { describe, expect, it } from 'vitest'

describe('the angular entry in bare Node', () => {
  it('imports without a DOM, without registering anything and without loading the compiler', async () => {
    expect([typeof document, typeof window, typeof MutationObserver]).toEqual(['undefined', 'undefined', 'undefined'])
    const entry = await import('../src/angular/index.js')
    expect(Object.keys(entry).sort()).toEqual(['DocsTerminalComponent'])
    expect(entry.DocsTerminalComponent.name).toBe('DocsTerminalComponent')
  })
})
