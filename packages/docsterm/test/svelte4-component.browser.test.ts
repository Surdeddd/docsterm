// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../src/types.js'

type WidgetSurface = Pick<RealDocsTerminal, 'mount' | 'dispose' | 'setOptions' | 'run' | 'insert' | 'focus' | 'clear'>
type LiveOptions = Parameters<RealDocsTerminal['setOptions']>[0]

const { FakeWidget } = vi.hoisted(() => {
  class FakeWidget implements WidgetSurface {
    static readonly instances: FakeWidget[] = []
    readonly calls: Array<[string, unknown]> = []
    element: HTMLElement | null = null
    private settle: { resolve: () => void; reject: (error: unknown) => void } | null = null

    constructor(readonly options: DocsTerminalOptions) {
      FakeWidget.instances.push(this)
    }

    mount(element: HTMLElement): Promise<void> {
      this.element = element
      return new Promise<void>((resolve, reject) => {
        this.settle = { resolve, reject }
      })
    }

    finishMount(): void {
      this.settle?.resolve()
    }

    failMount(error: unknown): void {
      this.settle?.reject(error)
    }

    emit(event: DocsTerminalEvent): void {
      this.options.onEvent?.(event)
    }

    dispose(): void {
      this.calls.push(['dispose', undefined])
      this.settle?.reject(new DOMException('disposed', 'AbortError'))
    }

    setOptions(patch: LiveOptions): void {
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

import * as action from '../src/svelte/action.js'

interface Svelte4Instance {
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
  readonly element: HTMLElement | null
  $set(props: Record<string, unknown>): void
  $on(type: string, callback: (event: CustomEvent) => void): () => void
  $destroy(): void
}

type Svelte4Component = new (options: { target: HTMLElement; props?: Record<string, unknown> }) => Svelte4Instance

interface Svelte4Runtime {
  tick(): Promise<void>
}

const require = createRequire(import.meta.url)
const { compile } = require('svelte4/compiler') as {
  compile(source: string, options: object): { js: { code: string }; warnings: unknown[] }
}

const componentPath = resolve(dirname(fileURLToPath(import.meta.url)), '../src/svelte/DocsTerminal.svelte')

const internalSpecifier = 'svelte4/internal'
const runtimeSpecifier = 'svelte4'

const loaded = async () => {
  const internal = await import(/* @vite-ignore */ internalSpecifier)
  const runtime = (await import(/* @vite-ignore */ runtimeSpecifier)) as Svelte4Runtime
  const code = compile(readFileSync(componentPath, 'utf8'), { generate: 'dom', filename: componentPath }).js.code
  const body = code
    .replace(/^import\s+["']svelte\/internal\/disclose-version["'];?$/m, '')
    .replace(
      /^import\s*\{([^}]*)\}\s*from\s*["']svelte\/internal["'];?$/m,
      (_match, names: string) => `const {${names.replace(/ as /g, ': ')}} = internal;`,
    )
    .replace(/^import\s*\{([^}]*)\}\s*from\s*["']svelte["'];?$/m, (_match, names: string) => `const {${names}} = runtime;`)
    .replace(/^import\s*\{([^}]*)\}\s*from\s*["']\.\/action\.js["'];?$/m, (_match, names: string) => `const {${names}} = action;`)
    .replace(/^export default (\w+);?$/m, 'return $1;')
  const factory = new Function('internal', 'runtime', 'action', body) as (
    internal: unknown,
    runtime: unknown,
    action: unknown,
  ) => Svelte4Component
  return { DocsTerminal: factory(internal, runtime, action), tick: runtime.tick }
}

const { DocsTerminal, tick } = await loaded()

const instances = FakeWidget.instances
const unhandled: unknown[] = []
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason)
}

const backend: Backend = {
  id: 'fake',
  prompt: '$ ',
  init: async () => {},
  run: async () => ({ output: '', exitCode: 0 }),
  dispose: () => {},
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const widget = (index = 0) => {
  const found = instances[index]
  if (!found) throw new Error(`no widget #${index}`)
  return found
}

let target: HTMLElement
const created: Svelte4Instance[] = []

const create = (props: Record<string, unknown>) => {
  const instance = new DocsTerminal({ target, props })
  created.push(instance)
  return instance
}

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  process.on('unhandledRejection', onUnhandled)
  target = document.createElement('div')
  document.body.append(target)
})

afterEach(async () => {
  for (const instance of created.splice(0)) instance.$destroy()
  target.remove()
  await settle()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
})

describe('DocsTerminal svelte component under Svelte 4', () => {
  it('is compiled by the Svelte 4 compiler and run by the Svelte 4 runtime', () => {
    expect((require('svelte4/package.json') as { version: string }).version).toMatch(/^4\./)
    expect(DocsTerminal.name).toBe('DocsTerminal')
  })

  it('mounts one widget into its host div and hands it the options', () => {
    create({ backend, theme: 'dark', locale: 'ru', class: 'term', 'aria-label': 'Python terminal' })
    expect(instances).toHaveLength(1)
    expect(widget().element).toBe(target.firstElementChild)
    expect(widget().options).toEqual({
      backend,
      theme: 'dark',
      locale: 'ru',
      ariaLabel: 'Python terminal',
      onEvent: expect.any(Function),
    })
    expect(target.innerHTML).toBe('<div class="term"></div>')
  })

  it('sends a changed live option to setOptions and nothing for an unchanged one', async () => {
    const instance = create({ backend, theme: 'light' })
    instance.$set({ theme: 'light' })
    await tick()
    expect(widget().calls).toEqual([])
    instance.$set({ theme: 'dark' })
    await tick()
    expect(instances).toHaveLength(1)
    expect(widget().calls).toStrictEqual([['setOptions', { theme: 'dark' }]])
  })

  it('remounts when the backend changes', async () => {
    const instance = create({ backend })
    instance.$set({ backend: { ...backend, id: 'other' } })
    await tick()
    await settle()
    expect(instances).toHaveLength(2)
    expect(widget(0).calls).toEqual([['dispose', undefined]])
  })

  it('fires the ready and event events and the callback props once each', async () => {
    const onReady = vi.fn()
    const onEvent = vi.fn()
    const ready = vi.fn()
    const event = vi.fn()
    const instance = create({ backend, onReady, onEvent })
    instance.$on('ready', ready)
    instance.$on('event', event)
    const command: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 3 }
    widget().emit(command)
    widget().finishMount()
    await settle()
    expect(onReady.mock.calls).toEqual([[widget()]])
    expect(onEvent.mock.calls).toEqual([[command]])
    expect(ready.mock.calls.map(([received]) => [received.type, received.detail])).toEqual([['ready', widget()]])
    expect(event.mock.calls.map(([received]) => [received.type, received.detail])).toEqual([['event', command]])
  })

  it('fires the error event and the onError prop once each for a failed mount, without logging', async () => {
    const onError = vi.fn()
    const error = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const instance = create({ backend, onError })
    instance.$on('error', error)
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    widget().failMount(failure)
    await settle()
    expect(onError.mock.calls).toEqual([[failure]])
    expect(error.mock.calls.map(([received]) => [received.type, received.detail])).toEqual([['error', failure]])
    expect(consoleError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('exposes run, insert, focus, clear and the host element on the instance', async () => {
    const instance = create({ backend })
    expect(instance.element).toBe(target.firstElementChild)
    const report = instance.run('ls')
    instance.insert('git status')
    instance.focus()
    instance.clear()
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['focus', undefined],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('disposes the widget on destroy, and Svelte 4 takes the instance methods away with the context', () => {
    const instance = create({ backend })
    instance.$destroy()
    created.length = 0
    expect(widget().calls).toEqual([['dispose', undefined]])
    expect(target.innerHTML).toBe('')
    expect([instance.run, instance.insert, instance.focus, instance.clear]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})
