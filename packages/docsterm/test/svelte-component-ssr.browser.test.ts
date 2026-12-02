// @vitest-environment node
import type { Component } from 'svelte'
import { render } from 'svelte/server'
import { describe, expect, it, vi } from 'vitest'
import type { Backend } from '../src/types.js'
import { DocsTerminal, docsTerminal } from '../src/svelte/index.js'
import ActionHarness from './fixtures/svelte/ActionHarness.svelte'
import { source } from './fixtures/svelte/reactive.svelte.js'

const trackedBackend = () =>
  ({
    id: 'ssr',
    prompt: '$ ',
    init: vi.fn(async () => {}),
    run: vi.fn(async () => ({ output: '', exitCode: 0 })),
    dispose: vi.fn(),
  }) satisfies Backend

const html = (component: unknown, props: Record<string, unknown>) =>
  render(component as Component<Record<string, unknown>>, { props }).body

describe('DocsTerminal svelte component on the server', () => {
  it('runs without a DOM, and its module imported', () => {
    expect(typeof window).toBe('undefined')
    expect(typeof document).toBe('undefined')
    expect(typeof DocsTerminal).toBe('function')
    expect(typeof docsTerminal).toBe('function')
  })

  it('renders only the host div with its host attributes and never touches the backend', () => {
    const backend = trackedBackend()
    const body = html(DocsTerminal, {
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
      onReady: () => {},
    })
    expect(body).toBe(
      '<!--[--><div id="python" data-testid="python-terminal" class="term" style="height: 320px" aria-describedby="python-hint"></div><!--]-->',
    )
    expect(backend.init).not.toHaveBeenCalled()
    expect(backend.run).not.toHaveBeenCalled()
    expect(backend.dispose).not.toHaveBeenCalled()
  })

  it('renders the same empty host div without a backend', () => {
    expect(html(DocsTerminal, { class: 'term' })).toBe('<!--[--><div class="term"></div><!--]-->')
  })

  it('renders a node that carries the action as it is, and never starts the action', () => {
    const backend = trackedBackend()
    const handle = vi.fn()
    const params = source({ backend, handle })
    expect(html(ActionHarness, { params })).toBe('<!--[--><div id="host"></div><!--]-->')
    expect(handle).not.toHaveBeenCalled()
    expect(backend.init).not.toHaveBeenCalled()
  })
})
