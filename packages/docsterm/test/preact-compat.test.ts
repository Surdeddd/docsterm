// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRef, h, render, type FunctionComponent, type RefObject, type VNode } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Backend, DocsTerminalOptions, RunReport } from '../src/types.js'

const { FakeWidget } = vi.hoisted(() => {
  class FakeWidget {
    static readonly instances: FakeWidget[] = []
    readonly calls: Array<[string, unknown]> = []
    element: HTMLElement | null = null

    constructor(readonly options: DocsTerminalOptions) {
      FakeWidget.instances.push(this)
    }

    mount(element: HTMLElement): Promise<void> {
      this.element = element
      return new Promise<void>(() => {})
    }

    dispose(): void {
      this.calls.push(['dispose', undefined])
    }

    setOptions(patch: unknown): void {
      this.calls.push(['setOptions', patch])
    }

    run(text: string): Promise<RunReport> {
      this.calls.push(['run', text])
      return Promise.resolve({ exitCode: 0, output: `fake ${text}` })
    }

    insert(text: string): void {
      this.calls.push(['insert', text])
    }

    focus(): void {
      this.calls.push(['focus', undefined])
    }

    clear(): void {
      this.calls.push(['clear', undefined])
    }
  }
  return { FakeWidget }
})

vi.mock('../src/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/index.js')>()
  function DocsTerminal(options: DocsTerminalOptions) {
    return new FakeWidget(options)
  }
  return { ...actual, DocsTerminal }
})

vi.mock('react', async () => await import('preact/compat'))
vi.mock('react/jsx-runtime', async () => await import('preact/jsx-runtime'))
vi.mock('react/jsx-dev-runtime', async () => await import('preact/jsx-runtime'))

import { DocsTerminal as ReactTerminal } from '../src/react/index.js'
import { DocsTerminal as PreactTerminal, type DocsTerminalHandle, type DocsTerminalProps } from '../src/preact/index.js'
import { defineRefCountTests } from './preact-ref-counts.js'

const backend: Backend = {
  id: 'fake',
  prompt: '$ ',
  init: async () => {},
  run: async () => ({ output: '', exitCode: 0 }),
  dispose: () => {},
}

const instances = FakeWidget.instances

let root: HTMLElement

const sourceOf = (path: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), path), 'utf8')

beforeEach(() => {
  instances.length = 0
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(() => {
  act(() => {
    render(null, root)
  })
  root.remove()
})

describe('docsterm/preact and docsterm/react in a project that aliases react to preact/compat', () => {
  it('imports only preact and the core, so no alias is needed to use the Preact entry', () => {
    const imports = [...sourceOf('../src/preact/index.ts').matchAll(/from '([^']+)'/g)].map((match) => match[1])
    expect(imports).toEqual(['preact', '../binding.js', '../index.js', '../index.js'])
  })

  it('mounts both components side by side and hands both handles to their refs', async () => {
    const reactRef = createRef<DocsTerminalHandle>()
    const preactRef = createRef<DocsTerminalHandle>()
    const React = ReactTerminal as unknown as FunctionComponent<{ backend: Backend; ref: RefObject<DocsTerminalHandle | null>; id: string }>
    await act(() => {
      render(
        h('section', {}, [
          h(React, { backend, ref: reactRef, id: 'react-terminal' }),
          h(PreactTerminal, { backend, ref: preactRef, id: 'preact-terminal' }),
        ]),
        root,
      )
    })
    expect(instances).toHaveLength(2)
    expect(instances.map((instance) => instance.element?.id).sort()).toEqual(['preact-terminal', 'react-terminal'])
    expect(reactRef.current?.element?.id).toBe('react-terminal')
    expect(preactRef.current?.element?.id).toBe('preact-terminal')
    const report = preactRef.current?.run('ls')
    reactRef.current?.insert('pwd')
    const callsOf = (id: string) => instances.find((instance) => instance.element?.id === id)?.calls
    expect(callsOf('react-terminal')).toEqual([['insert', 'pwd']])
    expect(callsOf('preact-terminal')).toEqual([['run', 'ls']])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })
})

describe('with preact/compat loaded', () => {
  defineRefCountTests({
    backend,
    show: (vnode: VNode | null) =>
      act(() => {
        render(vnode, root)
      }),
    terminal: (props: DocsTerminalProps) => h(PreactTerminal, props),
    clearsObjectRef: false,
  })
})
