// @vitest-environment node
import { createRef, h } from 'preact'
import { renderToString } from 'preact-render-to-string'
import { describe, expect, it, vi } from 'vitest'
import { DocsTerminal, type DocsTerminalHandle } from '../src/preact/index.js'
import type { Backend } from '../src/types.js'

const trackedBackend = () =>
  ({
    id: 'ssr',
    prompt: '$ ',
    init: vi.fn(async () => {}),
    run: vi.fn(async () => ({ output: '', exitCode: 0 })),
    dispose: vi.fn(),
  }) satisfies Backend

describe('DocsTerminal preact component on the server', () => {
  it('runs without a DOM', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
  })

  it('renders only the host div with its host attributes and never touches the backend', () => {
    const backend = trackedBackend()
    const html = renderToString(
      h(DocsTerminal, {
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
        onReady: vi.fn(),
        onEvent: vi.fn(),
      }),
    )
    expect(html).toBe(
      '<div id="python" data-testid="python-terminal" class="term" style="height: 320px" aria-describedby="python-hint"></div>',
    )
    expect(backend.init).not.toHaveBeenCalled()
    expect(backend.run).not.toHaveBeenCalled()
    expect(backend.dispose).not.toHaveBeenCalled()
  })

  it('renders the same markup with no props at all, and with the ref of a handle', () => {
    const ref = createRef<DocsTerminalHandle>()
    expect(renderToString(h(DocsTerminal, { ref }))).toBe(renderToString(h(DocsTerminal, {})))
    expect(renderToString(h(DocsTerminal, {}))).toBe('<div></div>')
    expect(ref.current).toBeNull()
  })
})
