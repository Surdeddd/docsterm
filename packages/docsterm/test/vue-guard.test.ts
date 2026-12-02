// @vitest-environment jsdom
import { createApp, h } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

const found = vi.hoisted(() => ({ version: '2.7.16' }))

vi.mock('vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue')>()
  return {
    ...actual,
    get version() {
      return found.version
    },
  }
})

const mountIn = (container: HTMLElement) =>
  import('../src/vue/index.js').then(({ DocsTerminal }) => {
    const app = createApp({ render: () => h(DocsTerminal) })
    app.mount(container)
    return app
  })

afterEach(() => {
  found.version = '2.7.16'
})

describe('DocsTerminal vue component below Vue 3', () => {
  it('imports without an error whatever Vue is installed', async () => {
    const module = await import('../src/vue/index.js')
    expect(Object.keys(module)).toEqual(['DocsTerminal'])
  })

  it('refuses to set up with one sentence that names the entry, the version found, the supported one and the element', async () => {
    const container = document.createElement('div')
    await expect(mountIn(container)).rejects.toThrow(
      new Error(
        'docsterm/vue needs Vue 3.3 or newer, but found Vue 2.7.16. In a project on an older Vue use the <docs-terminal> element from docsterm/element.',
      ),
    )
    expect(container.innerHTML).toBe('')
  })

  it('names the version it found', async () => {
    found.version = '2.6.14'
    await expect(mountIn(document.createElement('div'))).rejects.toThrow(/but found Vue 2\.6\.14\./)
  })

  it('sets up on Vue 3, 3.0 included', async () => {
    found.version = '3.0.5'
    const container = document.createElement('div')
    const app = await mountIn(container)
    expect(container.innerHTML).toBe('<div></div>')
    app.unmount()
  })
})
