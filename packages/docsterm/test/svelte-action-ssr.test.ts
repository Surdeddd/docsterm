// @vitest-environment node
import { describe, expect, it } from 'vitest'

const MISSING_CONDITION =
  'docsterm/svelte: the DocsTerminal component needs a toolchain that resolves the "svelte" export condition (@sveltejs/vite-plugin-svelte, SvelteKit). The docsTerminal action works everywhere.'

describe('docsTerminal action on the server', () => {
  it('runs without a DOM', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })

  it('imports in bare Node and exports the action and a DocsTerminal that only explains itself', async () => {
    const entry = await import('../src/svelte/action.js')
    expect(Object.keys(entry).sort()).toEqual(['DocsTerminal', 'docsTerminal'])
    expect(typeof entry.docsTerminal).toBe('function')
    expect(entry.docsTerminal.length).toBe(2)
  })

  it('fails with one clear sentence when the DocsTerminal of a toolchain without the svelte condition is used', async () => {
    const { DocsTerminal } = await import('../src/svelte/action.js')
    expect(() => DocsTerminal()).toThrow(new Error(MISSING_CONDITION))
    expect(() => new (DocsTerminal as unknown as new () => unknown)()).toThrow(new Error(MISSING_CONDITION))
  })
})
