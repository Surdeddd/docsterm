// @vitest-environment node
import { createComponent, createSignal } from 'solid-js'
import { renderToString } from 'solid-js/web'
import { describe, expect, it, vi } from 'vitest'
import { DocsTerminal, type DocsTerminalHandle } from '../../src/solid-v1/index.js'
import type { Backend } from '../../src/types.js'

const trackedBackend = () =>
  ({
    id: 'ssr',
    prompt: '$ ',
    init: vi.fn(async () => {}),
    run: vi.fn(async () => ({ output: '', exitCode: 0 })),
    dispose: vi.fn(),
  }) satisfies Backend

describe('DocsTerminal solid-v1 component on the server', () => {
  it('runs without a DOM', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })

  it('renders only the host div with its host attributes and never touches the backend', () => {
    const backend = trackedBackend()
    const html = renderToString(() =>
      createComponent(DocsTerminal, {
        backend,
        id: 'python',
        'data-testid': 'python-terminal',
        class: 'term',
        style: 'height: 320px',
        'aria-label': 'Python terminal',
        'aria-describedby': 'python-hint',
        theme: 'dark',
        locale: 'ru',
        welcome: 'hello',
        pageContext: { title: 'Install' },
      }),
    )
    expect(html).toBe(
      '<div data-hk="000" id="python" data-testid="python-terminal" class="term " style="height: 320px" aria-describedby="python-hint" ></div>',
    )
    expect(backend.init).not.toHaveBeenCalled()
    expect(backend.run).not.toHaveBeenCalled()
    expect(backend.dispose).not.toHaveBeenCalled()
  })

  it('renders the markup that the hydration test adopts', () => {
    const html = renderToString(() =>
      createComponent(DocsTerminal, { backend: trackedBackend(), id: 'python', class: 'term' }),
    )
    expect(html).toBe('<div data-hk="000" id="python" class="term " ></div>')
  })

  it('renders the same markup with no props at all, and with a backend that arrives from a signal', () => {
    const [backend] = createSignal<Backend | undefined>(undefined)
    const bare = renderToString(() => createComponent(DocsTerminal, {}))
    const lazy = renderToString(() =>
      createComponent(DocsTerminal, {
        get backend() {
          return backend()
        },
      }),
    )
    expect(lazy).toBe(bare)
  })

  it('gives the ref callback a handle whose element is null on the server', () => {
    let handle: DocsTerminalHandle | undefined
    renderToString(() =>
      createComponent(DocsTerminal, {
        backend: trackedBackend(),
        ref: (value) => {
          handle = value
        },
      }),
    )
    expect(handle?.element).toBeNull()
  })

  it('leaves a run made inside the ref callback pending, without a rejection', async () => {
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => void rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    let waiting: Promise<unknown> | undefined
    renderToString(() =>
      createComponent(DocsTerminal, {
        backend: trackedBackend(),
        ref: (value) => {
          waiting = value.run('ls')
        },
      }),
    )
    const outcome = await Promise.race([
      (waiting as Promise<unknown>).then(
        () => 'resolved',
        (error: unknown) => error,
      ),
      new Promise((resolve) => setTimeout(resolve, 50, 'pending')),
    ])
    process.off('unhandledRejection', onRejection)
    expect([outcome, rejections]).toEqual(['pending', []])
  })
})
