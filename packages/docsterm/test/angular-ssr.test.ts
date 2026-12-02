// @vitest-environment node
import '@angular/compiler'
import { Component, provideZonelessChangeDetection } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { renderApplication } from '@angular/platform-server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Backend, DocsTerminalOptions } from '../src/types.js'

const { constructed } = vi.hoisted(() => ({ constructed: [] as unknown[] }))

vi.mock('../src/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/index.js')>()
  function DocsTerminal(options: DocsTerminalOptions) {
    constructed.push(options)
    return { mount: () => new Promise(() => {}), dispose() {}, setOptions() {} }
  }
  return { ...actual, DocsTerminal }
})

import { DocsTerminalComponent } from '../src/angular/index.js'

const backend: Backend = {
  id: 'fake',
  prompt: '$ ',
  init: async () => {},
  run: async () => ({ output: '', exitCode: 0 }),
  dispose: () => {},
}

const page = '<!doctype html><html><head></head><body><app-root></app-root></body></html>'

const render = (template: string) => {
  @Component({ selector: 'app-root', imports: [DocsTerminalComponent], template })
  class Root {
    backend = backend
  }
  return renderApplication(
    (context) => bootstrapApplication(Root, { providers: [provideZonelessChangeDetection()] }, context),
    { document: page },
  )
}

afterEach(() => {
  constructed.length = 0
})

describe('DocsTerminalComponent on the server', () => {
  it('renders exactly the empty host element with its attributes and mounts nothing', async () => {
    const html = await render(
      '<docsterm-terminal id="shell" class="term" aria-label="Shell" data-kind="demo" [backend]="backend" />',
    )
    const hosts = html.match(/<docsterm-terminal\b[^>]*>.*?<\/docsterm-terminal>/gs) ?? []
    expect(hosts).toHaveLength(1)
    expect(hosts[0]).toMatch(/^<docsterm-terminal\b[^>]*><\/docsterm-terminal>$/)
    for (const attribute of ['id="shell"', 'class="term"', 'data-kind="demo"']) {
      expect(hosts[0]).toContain(attribute)
    }
    expect(hosts[0]).not.toContain('aria-label')
    expect(html).not.toContain('xterm')
    expect(constructed).toEqual([])
  })

  it('renders an [attr.aria-label] binding on the host and drops a static aria-label', async () => {
    const html = await render(
      '<docsterm-terminal id="bound" [attr.aria-label]="\'bound label\'" [backend]="backend" /><docsterm-terminal id="fixed" aria-label="Static" [backend]="backend" />',
    )
    const hosts = html.match(/<docsterm-terminal\b[^>]*>/g) ?? []
    expect(hosts).toHaveLength(2)
    expect(hosts[0]).toContain('aria-label="bound label"')
    expect(hosts[1]).not.toContain('aria-label')
    expect(constructed).toEqual([])
  })

  it('touches no DOM global: there is none, and rendering still succeeds', async () => {
    expect([typeof document, typeof window, typeof MutationObserver]).toEqual(['undefined', 'undefined', 'undefined'])
    await expect(render('<docsterm-terminal [backend]="backend" aria-label="Shell" />')).resolves.toContain(
      '<docsterm-terminal',
    )
  })
})
