// @vitest-environment node
import { createSSRApp, defineComponent, h, Suspense } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocsTerminal } from '../src/vue/index.js'
import type { Backend } from '../src/types.js'

const trackedBackend = () =>
  ({
    id: 'ssr',
    prompt: '$ ',
    init: vi.fn(async () => {}),
    run: vi.fn(async () => ({ output: '', exitCode: 0 })),
    dispose: vi.fn(),
  }) satisfies Backend

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DocsTerminal vue component on the server', () => {
  it('runs without a DOM', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })

  it('renders only the host div with its host attributes and never touches the backend', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const backend = trackedBackend()
    const html = await renderToString(
      h(DocsTerminal, {
        backend,
        id: 'python',
        'data-testid': 'python-terminal',
        class: 'term',
        style: { height: '320px' },
        'aria-label': 'Python terminal',
        'aria-describedby': 'python-hint',
        theme: 'dark',
        locale: 'ru',
        welcome: 'hello',
        pageContext: { title: 'Install' },
        onReady: () => {},
        onError: () => {},
        onEvent: () => {},
      }),
    )
    expect(html).toBe(
      '<div id="python" data-testid="python-terminal" class="term" style="height:320px;" aria-describedby="python-hint"></div>',
    )
    expect(backend.init).not.toHaveBeenCalled()
    expect(backend.run).not.toHaveBeenCalled()
    expect(backend.dispose).not.toHaveBeenCalled()
    expect([warn.mock.calls, error.mock.calls]).toEqual([[], []])
  })

  it('renders the empty host div without a backend and the same markup every time', async () => {
    const render = () => renderToString(createSSRApp({ render: () => h(DocsTerminal) }))
    expect(await render()).toBe('<div></div>')
    expect(await render()).toBe('<div></div>')
  })

  it('renders the host div inside a Suspense with an async parent', async () => {
    const Parent = defineComponent({
      async setup() {
        await Promise.resolve()
        return () => h(DocsTerminal, { backend: trackedBackend(), class: 'term' })
      },
    })
    const html = await renderToString(createSSRApp({ render: () => h(Suspense, null, { default: () => h(Parent) }) }))
    expect(html).toBe('<div class="term"></div>')
  })
})
