// @vitest-environment jsdom
import { hydrate, isDev, render } from '@solidjs/web'
import * as xterm from '@xterm/xterm'
import { createComponent, createMemo, createSignal, createStore, flush, Loading, Show, type Component } from 'solid-js'
import { types } from 'node:util'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { TerminalHandle } from '../src/binding.js'
import { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import { createMockBackend } from '../src/mock/index.js'
import type {
  AIProvider,
  Backend,
  DocsTerminalEvent,
  DocsTerminalOptions,
  PageContext,
  RunReport,
  TerminalTheme,
  ThemePreference,
} from '../src/types.js'

type WidgetSurface = Pick<RealDocsTerminal, 'mount' | 'dispose' | 'setOptions' | 'run' | 'insert' | 'focus' | 'clear'>
type LiveOptions = Parameters<RealDocsTerminal['setOptions']>[0]

const { FakeWidget, widgetMode } = vi.hoisted(() => {
  class FakeWidget implements WidgetSurface {
    static readonly instances: FakeWidget[] = []
    readonly calls: Array<[string, unknown]> = []
    element: HTMLElement | null = null
    disposed = false
    private settle: { resolve: () => void; reject: (error: unknown) => void } | null = null

    constructor(readonly options: DocsTerminalOptions) {
      FakeWidget.instances.push(this)
    }

    mount(element: HTMLElement): Promise<void> {
      if (this.element) throw new Error('DocsTerminal is already mounted')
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

    dispose(): void {
      this.disposed = true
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
  return { FakeWidget, widgetMode: { real: false } }
})

vi.mock('../src/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/index.js')>()
  function DocsTerminal(options: DocsTerminalOptions) {
    return widgetMode.real ? new actual.DocsTerminal(options) : new FakeWidget(options)
  }
  return { ...actual, DocsTerminal }
})

import { DocsTerminal, type DocsTerminalHandle, type DocsTerminalProps } from '../src/solid/index.js'

const resolveExport = <T>(module: unknown, name: string): T => {
  const loaded = module as Record<string, unknown> & { default?: Record<string, unknown> }
  return (loaded[name] ?? loaded.default?.[name]) as T
}

const TerminalClass = resolveExport<typeof xterm.Terminal>(xterm, 'Terminal')

const backend: Backend = {
  id: 'fake',
  prompt: '$ ',
  init: async () => {},
  run: async () => ({ output: '', exitCode: 0 }),
  dispose: () => {},
}

const otherBackend: Backend = { ...backend, id: 'other' }

const ai: AIProvider = {
  id: 'fake-ai',
  suggestCommand: async () => ({ command: 'ls', explanation: 'list files' }),
  explainError: async () => 'explained',
}

const instances = FakeWidget.instances
const unhandled: unknown[] = []
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const settle = () => sleep(0)

const until = async (check: () => boolean) => {
  while (!check()) await sleep(2)
}

const attributes = (element: Element | null) =>
  Object.fromEntries(Array.from(element?.attributes ?? [], (attribute) => [attribute.name, attribute.value]))

const screen = (term: xterm.Terminal) => {
  const buffer = term.buffer.active
  const rows: string[] = []
  for (let index = 0; index < buffer.length; index += 1) rows.push(buffer.getLine(index)?.translateToString(true) ?? '')
  while (rows.length > 0 && rows.at(-1) === '') rows.pop()
  return rows
}

let root: HTMLElement
const disposers: Array<() => void> = []
const warnings: unknown[][] = []

const mountTerminal = (props: DocsTerminalProps, into: HTMLElement = root) => {
  const dispose = render(() => createComponent(DocsTerminal, props), into)
  let disposed = false
  const stop = () => {
    if (disposed) return
    disposed = true
    dispose()
  }
  disposers.push(stop)
  flush()
  return { dispose: stop, host: into.firstElementChild }
}

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  warnings.length = 0
  process.on('unhandledRejection', onUnhandled)
  vi.spyOn(console, 'warn').mockImplementation((...args) => {
    warnings.push(args)
  })
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  flush()
  await settle()
  root.remove()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
  expect(warnings).toEqual([])
})

describe('DocsTerminal solid component', () => {
  it('runs against the development build of Solid, which reports misuse', () => {
    expect(isDev).toBe(true)
  })

  it('mounts one widget into its host div and hands it only the widget options', () => {
    const { host } = mountTerminal({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
      class: 'term',
    })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(host)
    expect(host?.tagName).toBe('DIV')
    expect(instances[0]?.options).toEqual({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
    })
    expect(instances[0]?.options.backend).toBe(backend)
    expect(instances[0]?.calls).toEqual([])
    expect(warnings).toEqual([])
  })

  it('hands the backend and the ai provider over without walking them', () => {
    const cyclic = { ...backend, self: undefined as unknown }
    cyclic.self = cyclic
    const provider = { ...ai, owner: cyclic }
    mountTerminal({ backend: cyclic, ai: provider })
    expect(instances[0]?.options.backend).toBe(cyclic)
    expect(instances[0]?.options.ai).toBe(provider)
  })

  it('passes id, title, role, class, style, aria-* and data-* props to the host div', () => {
    const { host } = mountTerminal({
      backend,
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term',
      style: 'height: 320px',
    })
    expect(attributes(host ?? null)).toEqual({
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term',
      style: 'height: 320px;',
    })
    expect(instances[0]?.options).toEqual({ backend })
    expect(warnings).toEqual([])
  })

  it('does not turn onReady and onError into listeners of the host div', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const { host } = mountTerminal({ backend, onReady, onError })
    host?.dispatchEvent(new Event('ready'))
    host?.dispatchEvent(new Event('error'))
    host?.dispatchEvent(new CustomEvent('ready', { detail: 1 }))
    await settle()
    expect([onReady.mock.calls, onError.mock.calls]).toEqual([[], []])
  })

  it('applies host attributes that change later and drops the ones that are removed', () => {
    const [title, setTitle] = createSignal<string | undefined>('first')
    const [active, setActive] = createSignal(false)
    const { host } = mountTerminal({
      backend,
      get title() {
        return title()
      },
      get class() {
        return { terminal: true, active: active() }
      },
    })
    expect(attributes(host ?? null)).toEqual({ title: 'first', class: 'terminal' })
    setTitle('second')
    setActive(true)
    flush()
    expect(attributes(host ?? null)).toEqual({ title: 'second', class: 'terminal active' })
    setTitle(undefined)
    flush()
    expect(attributes(host ?? null)).toEqual({ class: 'terminal active' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toEqual([])
  })

  it('labels the terminal, not the host div, with aria-label', () => {
    const [label, setLabel] = createSignal('Python terminal')
    const { host } = mountTerminal({
      backend,
      get 'aria-label'() {
        return label()
      },
      'aria-describedby': 'python-hint',
    })
    expect(attributes(host ?? null)).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances[0]?.options).toEqual({ backend, ariaLabel: 'Python terminal' })
    setLabel('Shell')
    flush()
    expect(attributes(host ?? null)).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { ariaLabel: 'Shell' }]])
  })

  it('prefers the ariaLabel option over aria-label when both are given', () => {
    mountTerminal({ backend, ariaLabel: 'From option', 'aria-label': 'From attribute' })
    expect(instances[0]?.options).toEqual({ backend, ariaLabel: 'From option' })
  })

  it('does nothing while there is no backend and mounts once a signal brings one', () => {
    const [current, setCurrent] = createSignal<Backend | undefined>(undefined)
    const { host } = mountTerminal({
      get backend() {
        return current()
      },
      theme: 'dark',
    })
    expect(instances).toHaveLength(0)
    expect(host?.childElementCount).toBe(0)
    setCurrent(backend)
    flush()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(host)
    expect(instances[0]?.options).toEqual({ backend, theme: 'dark' })
    expect(instances[0]?.calls).toEqual([])
    expect(warnings).toEqual([])
  })

  it('disposes the widget when the backend is taken away and mounts a new one when it comes back', () => {
    const [current, setCurrent] = createSignal<Backend | undefined>(backend)
    mountTerminal({
      get backend() {
        return current()
      },
    })
    expect(instances).toHaveLength(1)
    setCurrent(undefined)
    flush()
    expect(instances.map((instance) => instance.calls)).toEqual([[['dispose', undefined]]])
    setCurrent(backend)
    flush()
    expect(instances).toHaveLength(2)
    expect(instances[1]?.calls).toEqual([])
  })

  it('remounts with the latest props when the backend object changes', async () => {
    const [current, setCurrent] = createSignal<Backend>(backend)
    const [theme, setTheme] = createSignal<ThemePreference>('light')
    mountTerminal({
      get backend() {
        return current()
      },
      get theme() {
        return theme()
      },
    })
    setCurrent(otherBackend)
    setTheme('dark')
    flush()
    await settle()
    expect(instances).toHaveLength(2)
    const [first, second] = instances
    expect(first?.calls).toEqual([['dispose', undefined]])
    expect(second?.options).toEqual({ backend: otherBackend, theme: 'dark' })
    expect(second?.element).toBe(first?.element)
    expect(second?.calls).toEqual([])
    expect(unhandled).toEqual([])
  })

  it('hands a backend that a store holds over as the store proxy, remounts for another backend and for nothing else', () => {
    const mine: Backend = { ...backend, id: 'mine' }
    const [state, setState] = createStore<{ backend: Backend; title: string }>({ backend: mine, title: 'a' })
    mountTerminal({
      get backend() {
        return state.backend
      },
    })
    expect(types.isProxy(instances[0]?.options.backend)).toBe(true)
    expect(instances[0]?.options.backend?.id).toBe('mine')
    setState((draft) => {
      draft.title = 'b'
    })
    flush()
    setState((draft) => {
      draft.backend = mine
    })
    flush()
    expect(instances).toHaveLength(1)
    setState((draft) => {
      draft.backend = otherBackend
    })
    flush()
    expect(instances).toHaveLength(2)
    expect(instances[1]?.options.backend?.id).toBe('other')
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('applies every live prop change through setOptions without remounting', () => {
    const [theme, setTheme] = createSignal<ThemePreference | undefined>('light')
    const [locale, setLocale] = createSignal<'en' | 'ru' | undefined>('en')
    const [provider, setProvider] = createSignal<AIProvider | undefined>(undefined)
    const [context, setContext] = createSignal<Partial<PageContext> | undefined>(undefined)
    const [font, setFont] = createSignal<{ family?: string; size?: number }>({})
    const [label, setLabel] = createSignal<string | undefined>(undefined)
    const [reader, setReader] = createSignal<boolean | undefined>(undefined)
    mountTerminal({
      backend,
      get theme() {
        return theme()
      },
      get locale() {
        return locale()
      },
      get ai() {
        return provider()
      },
      get pageContext() {
        return context()
      },
      get fontFamily() {
        return font().family
      },
      get fontSize() {
        return font().size
      },
      get ariaLabel() {
        return label()
      },
      get screenReaderMode() {
        return reader()
      },
    })
    const widget = instances[0]
    widget?.finishMount()
    setTheme('dark')
    flush()
    setLocale('ru')
    flush()
    setProvider(ai)
    flush()
    setContext({ title: 'Install' })
    flush()
    setFont({ family: 'Iosevka', size: 16 })
    flush()
    setLabel('Shell')
    setReader(true)
    flush()
    setTheme(undefined)
    setLocale(undefined)
    setProvider(undefined)
    setContext(undefined)
    setFont({})
    setLabel(undefined)
    setReader(undefined)
    flush()
    expect(instances).toHaveLength(1)
    const providerPatch = widget?.calls[2]?.[1] as LiveOptions | undefined
    expect(providerPatch?.ai).toBe(ai)
    expect(widget?.calls).toStrictEqual([
      ['setOptions', { theme: 'dark' }],
      ['setOptions', { locale: 'ru' }],
      ['setOptions', { ai }],
      ['setOptions', { pageContext: { title: 'Install' } }],
      ['setOptions', { fontFamily: 'Iosevka', fontSize: 16 }],
      ['setOptions', { ariaLabel: 'Shell', screenReaderMode: true }],
      [
        'setOptions',
        {
          theme: undefined,
          locale: undefined,
          ai: undefined,
          pageContext: undefined,
          fontFamily: undefined,
          fontSize: undefined,
          ariaLabel: undefined,
          screenReaderMode: undefined,
        },
      ],
    ])
    expect(warnings).toEqual([])
  })

  it('forwards prop changes that arrive while the widget is still mounting', async () => {
    const onReady = vi.fn()
    const [theme, setTheme] = createSignal<ThemePreference>('light')
    mountTerminal({
      backend,
      get theme() {
        return theme()
      },
      onReady,
    })
    setTheme('dark')
    flush()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: 'dark' }]])
    instances[0]?.finishMount()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('keeps welcome a mount-time option', () => {
    const [welcome, setWelcome] = createSignal('first welcome')
    mountTerminal({
      backend,
      get welcome() {
        return welcome()
      },
    })
    setWelcome('second welcome')
    flush()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.options.welcome).toBe('first welcome')
    expect(instances[0]?.calls).toEqual([])
  })

  it('compares theme and page context by value, so only real changes reach the widget', () => {
    const [theme, setTheme] = createSignal<ThemePreference>({ background: '#000000' })
    const [context, setContext] = createSignal<Partial<PageContext>>({ title: 'Install' })
    mountTerminal({
      backend,
      ai,
      get theme() {
        return theme()
      },
      get pageContext() {
        return context()
      },
    })
    setTheme({ background: '#000000' })
    setContext({ title: 'Install' })
    flush()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toEqual([])
    setTheme({ background: '#ffffff' })
    flush()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('sees a theme and a page context that a store changes in place, and hands the widget plain objects', () => {
    const [state, setState] = createStore<{ theme: TerminalTheme; context: Partial<PageContext> }>({
      theme: { background: '#000000' },
      context: { title: 'Install' },
    })
    mountTerminal({
      backend,
      get theme() {
        return state.theme
      },
      get pageContext() {
        return state.context
      },
    })
    expect(types.isProxy(instances[0]?.options.theme)).toBe(false)
    expect(types.isProxy(instances[0]?.options.pageContext)).toBe(false)
    expect(instances[0]?.options).toEqual({
      backend,
      theme: { background: '#000000' },
      pageContext: { title: 'Install' },
    })
    setState((draft) => {
      draft.theme.background = '#ffffff'
    })
    flush()
    setState((draft) => {
      draft.context.title = 'Usage'
    })
    flush()
    setState((draft) => {
      draft.context.title = 'Usage'
    })
    flush()
    const calls = instances[0]?.calls ?? []
    expect(calls).toStrictEqual([
      ['setOptions', { theme: { background: '#ffffff' } }],
      ['setOptions', { pageContext: { title: 'Usage' } }],
    ])
    for (const [, patch] of calls) {
      const sent = patch as { theme?: unknown; pageContext?: unknown }
      expect([types.isProxy(sent.theme), types.isProxy(sent.pageContext)]).toEqual([false, false])
    }
    expect(warnings).toEqual([])
  })

  it('hands a string theme through untouched', () => {
    const [theme, setTheme] = createSignal<ThemePreference>('dark')
    mountTerminal({
      backend,
      get theme() {
        return theme()
      },
    })
    expect(instances[0]?.options.theme).toBe('dark')
    setTheme('light')
    flush()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: 'light' }]])
  })

  it('calls onReady with the widget once the mount resolves, and always the newest one', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    const [current, setCurrent] = createSignal(() => stale)
    mountTerminal({
      backend,
      get onReady() {
        return current()
      },
    })
    setCurrent(() => latest)
    flush()
    instances[0]?.finishMount()
    await settle()
    expect(stale).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
    expect(latest.mock.calls[0]?.[0]).toBe(instances[0])
    expect(instances[0]?.calls).toEqual([])
  })

  it('calls onError with the reason once the mount fails, and always the newest one', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    const onReady = vi.fn()
    const [current, setCurrent] = createSignal(() => stale)
    mountTerminal({
      backend,
      onReady,
      get onError() {
        return current()
      },
    })
    setCurrent(() => latest)
    flush()
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    instances[0]?.failMount(failure)
    await settle()
    expect(stale).not.toHaveBeenCalled()
    expect(latest.mock.calls).toEqual([[failure]])
    expect(onReady).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount with console.error when no onError is given', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mountTerminal({ backend })
    const failure = new Error('environment failed to start')
    instances[0]?.failMount(failure)
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(unhandled).toEqual([])
  })

  it('calls the newest onEvent once per event with the event, and changing it sends nothing to the widget', () => {
    const first = vi.fn()
    const second = vi.fn()
    const [current, setCurrent] = createSignal(() => first)
    mountTerminal({
      backend,
      get onEvent() {
        return current()
      },
    })
    const widget = instances[0]
    const ready: DocsTerminalEvent = { type: 'ready' }
    widget?.options.onEvent?.(ready)
    expect(first.mock.calls).toEqual([[ready]])
    setCurrent(() => second)
    flush()
    const command: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 4 }
    widget?.options.onEvent?.(command)
    expect(first.mock.calls).toEqual([[ready]])
    expect(second.mock.calls).toEqual([[command]])
    expect(instances).toHaveLength(1)
    expect(widget?.calls).toEqual([])
  })

  it('gives the widget the forwarding listener once an onEvent appears, and nothing again when it changes or goes', () => {
    const first = vi.fn()
    const second = vi.fn()
    const [current, setCurrent] = createSignal<(event: DocsTerminalEvent) => void>()
    mountTerminal({
      backend,
      get onEvent() {
        return current()
      },
    })
    expect(instances[0]?.options.onEvent).toBeUndefined()
    setCurrent(() => first)
    flush()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { onEvent: expect.any(Function) }]])
    setCurrent(() => second)
    flush()
    setCurrent(undefined)
    flush()
    setCurrent(() => first)
    flush()
    expect(instances[0]?.calls).toHaveLength(1)
    const ready: DocsTerminalEvent = { type: 'ready' }
    const [, patch] = instances[0]?.calls[0] ?? []
    ;(patch as LiveOptions).onEvent?.(ready)
    expect(first.mock.calls).toEqual([[ready]])
    expect(second).not.toHaveBeenCalled()
  })

  it('ignores an event when there is no onEvent', () => {
    mountTerminal({ backend })
    expect(() => instances[0]?.options.onEvent?.({ type: 'ready' })).not.toThrow()
  })

  it('logs an exception thrown by onReady instead of leaving an unhandled rejection', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bug = new Error('onReady bug')
    const onError = vi.fn()
    mountTerminal({
      backend,
      onReady: () => {
        throw bug
      },
      onError,
    })
    instances[0]?.finishMount()
    await settle()
    await settle()
    expect(unhandled).toEqual([])
    expect(consoleError.mock.calls).toEqual([[bug]])
    expect(onError).not.toHaveBeenCalled()
  })

  it('disposes the widget when the component is destroyed and reports nothing', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const { dispose } = mountTerminal({ backend, onReady, onError })
    dispose()
    await settle()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(instances[0]?.disposed).toBe(true)
    instances[0]?.finishMount()
    await settle()
    expect(onReady).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('keeps going when the backend of a destroyed component throws from dispose', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('dispose blew up')
    const { dispose } = mountTerminal({ backend })
    vi.spyOn(instances[0] as FakeWidgetInstance, 'dispose').mockImplementation(() => {
      throw failure
    })
    expect(() => dispose()).not.toThrow()
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(unhandled).toEqual([])
  })

  it('gives the handle to the ref callback as soon as the component is created', () => {
    const seen: Array<[boolean, DocsTerminalHandle]> = []
    let created = false
    render(
      () =>
        createComponent(DocsTerminal, {
          backend,
          ref: (handle) => {
            seen.push([created, handle])
          },
        }),
      root,
    )
    created = true
    expect(seen).toHaveLength(1)
    expect(seen[0]?.[0]).toBe(false)
    expect(Object.keys(seen[0]?.[1] ?? {}).sort()).toEqual(['clear', 'element', 'focus', 'insert', 'run'])
  })

  it('exposes run, insert, focus and clear through the ref handle', async () => {
    let handle!: DocsTerminalHandle
    const { host } = mountTerminal({
      backend,
      ref: (value) => {
        handle = value
      },
    })
    expect(handle.element).toBe(host)
    const report = handle.run('ls')
    handle.insert('git status')
    handle.focus()
    handle.clear()
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['focus', undefined],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('applies calls made from the ref callback before the terminal exists, in order', async () => {
    const early: Array<Promise<RunReport>> = []
    mountTerminal({
      backend,
      ref: (handle) => {
        early.push(handle.run('ls'))
        handle.insert('git status')
        handle.clear()
        handle.focus()
      },
    })
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['clear', undefined],
    ])
    await expect(early[0]).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    instances[0]?.finishMount()
    await settle()
    expect(instances[0]?.calls.at(-1)).toEqual(['focus', undefined])
  })

  it('queues handle calls while the backend is missing and rejects a waiting run when the component is destroyed', async () => {
    let handle!: DocsTerminalHandle
    const [current, setCurrent] = createSignal<Backend | undefined>(undefined)
    const { dispose } = mountTerminal({
      get backend() {
        return current()
      },
      ref: (value) => {
        handle = value
      },
    })
    const first = handle.run('ls')
    handle.insert('pwd')
    setCurrent(backend)
    flush()
    await expect(first).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'pwd'],
    ])
    setCurrent(undefined)
    flush()
    const waiting = handle.run('whoami')
    dispose()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(instances).toHaveLength(1)
    expect(unhandled).toEqual([])
  })

  it('keeps the handle safe after the component is destroyed', async () => {
    let handle!: DocsTerminalHandle
    const { dispose } = mountTerminal({
      backend,
      ref: (value) => {
        handle = value
      },
    })
    dispose()
    expect(handle.element).toBeNull()
    await expect(handle.run('ls')).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    handle.insert('ls')
    handle.focus()
    handle.clear()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('rejects a waiting run with an AbortError when the component is disposed while its boundary is still pending', async () => {
    let handle!: DocsTerminalHandle
    const [show, setShow] = createSignal(true)
    const Pending = () => createMemo(() => new Promise<string>(() => {})) as unknown as string
    disposers.push(
      render(
        () =>
          createComponent(Show, {
            get when() {
              return show()
            },
            get children() {
              return createComponent(Loading, {
                fallback: 'loading',
                get children() {
                  return [
                    createComponent(DocsTerminal, {
                      backend,
                      ref: (value) => {
                        handle = value
                      },
                    }),
                    createComponent(Pending, {}),
                  ]
                },
              }) as never
            },
          }),
        root,
      ),
    )
    flush()
    await settle()
    expect(root.textContent).toBe('loading')
    expect(instances).toHaveLength(0)
    const waiting = handle.run('ls')
    setShow(false)
    flush()
    const outcome = await Promise.race([
      waiting.then(
        () => 'resolved',
        (error: unknown) => error,
      ),
      sleep(200).then(() => 'still pending'),
    ])
    expect(outcome).toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(instances).toHaveLength(0)
    expect(unhandled).toEqual([])
    expect(warnings).toEqual([])
  })

  it('points the handle at the new widget after a remount', async () => {
    let handle!: DocsTerminalHandle
    const [current, setCurrent] = createSignal(backend)
    mountTerminal({
      get backend() {
        return current()
      },
      ref: (value) => {
        handle = value
      },
    })
    setCurrent(otherBackend)
    flush()
    await settle()
    handle.insert('ls')
    expect(instances.map((instance) => instance.calls)).toEqual([[['dispose', undefined]], [['insert', 'ls']]])
  })

  it('hands the handle to every function of a ref array', () => {
    const first = vi.fn()
    const second = vi.fn()
    mountTerminal({ backend, ref: [first, second] })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(second.mock.calls[0]?.[0]).toBe(first.mock.calls[0]?.[0])
  })

  it('works without a ref', () => {
    expect(() => mountTerminal({ backend })).not.toThrow()
  })

  it('is a component typed with the props and the handle it exports', () => {
    expectTypeOf(DocsTerminal).toEqualTypeOf<Component<DocsTerminalProps>>()
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<TerminalHandle>()
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<{
      readonly element: HTMLElement | null
      run(text: string): Promise<RunReport>
      insert(text: string): void
      focus(): void
      clear(): void
    }>()
  })

  it('adopts the host element that the server rendered and mounts the terminal into it', () => {
    const container = document.createElement('div')
    container.innerHTML = '<div _hk=2 id="python" class="term"></div>'
    document.body.append(container)
    const server = container.firstElementChild
    vi.stubGlobal('_$HY', { events: [], completed: new WeakSet(), r: {} })
    const dispose = hydrate(
      () => createComponent(DocsTerminal, { backend, id: 'python', class: 'term', theme: 'dark' }),
      container,
      { renderId: '' },
    )
    disposers.push(dispose)
    flush()
    expect(container.firstElementChild).toBe(server)
    expect(container.children).toHaveLength(1)
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(server)
    expect(instances[0]?.options.theme).toBe('dark')
    container.remove()
  })

  it('constructs the fake widget exactly like the real one', () => {
    expectTypeOf(FakeWidget).constructorParameters.toEqualTypeOf<ConstructorParameters<typeof RealDocsTerminal>>()
    expectTypeOf<InstanceType<typeof FakeWidget>>().toExtend<WidgetSurface>()
  })
})

type FakeWidgetInstance = InstanceType<typeof FakeWidget>

describe('DocsTerminal solid component with the real widget', { timeout: 30_000 }, () => {
  beforeEach(() => {
    widgetMode.real = true
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }))
  })

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose()
    widgetMode.real = false
    vi.unstubAllGlobals()
  })

  it('opens one terminal, runs a command and tears the terminal down with the component', async () => {
    const events: string[] = []
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const tracked: Backend = {
      ...mock,
      init: async (host) => {
        events.push('backend.init')
        await mock.init(host)
      },
      dispose: () => {
        events.push('backend.dispose')
        mock.dispose()
      },
    }
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    const onReady = vi.fn()
    const onError = vi.fn()
    const { dispose } = mountTerminal({ backend: tracked, welcome: 'welcome', onReady, onError })
    await until(() => onReady.mock.calls.length > 0)
    expect(root.querySelectorAll('.xterm')).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['backend.init'])
    expect(onReady.mock.calls[0]?.[0]).toBeInstanceOf(RealDocsTerminal)
    const term = open.mock.contexts[0] as xterm.Terminal
    term.input('hello\r')
    await until(() => screen(term).length === 5 && screen(term).at(-1) === '$ ')
    expect(screen(term)).toEqual(['welcome', 'loading environment...', '$ hello', 'hi from mock', '$ '])
    dispose()
    expect(events).toEqual(['backend.init', 'backend.dispose'])
    expect(root.querySelectorAll('.xterm')).toHaveLength(0)
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
    expect(warnings).toEqual([])
  })

  it('mounts a backend that arrives later and changes the theme without a remount', async () => {
    const [current, setCurrent] = createSignal<Backend | undefined>(undefined)
    const [theme, setTheme] = createSignal<ThemePreference>({ background: '#000000', foreground: '#ffffff' })
    let handle!: DocsTerminalHandle
    const onReady = vi.fn()
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    mountTerminal({
      get backend() {
        return current()
      },
      get theme() {
        return theme()
      },
      ref: (value) => {
        handle = value
      },
      onReady,
    })
    expect(root.querySelectorAll('.xterm')).toHaveLength(0)
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    setCurrent(mock)
    flush()
    await until(() => onReady.mock.calls.length > 0)
    expect(await handle.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    const term = open.mock.contexts[0] as xterm.Terminal
    await until(() => screen(term).length === 5 && screen(term).at(-1) === '$ ')
    const before = screen(term)
    setTheme({ background: '#ffffff', foreground: '#000000' })
    flush()
    expect(root.querySelectorAll('.xterm')).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(term.options.theme).toMatchObject({ background: '#ffffff', foreground: '#000000' })
    expect(screen(term)).toEqual(before)
  })

  it('sends the events of the widget to the newest onEvent', async () => {
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const first: DocsTerminalEvent[] = []
    const second: DocsTerminalEvent[] = []
    const [listener, setListener] = createSignal(() => (event: DocsTerminalEvent) => {
      first.push(event)
    })
    let handle!: DocsTerminalHandle
    const onReady = vi.fn()
    mountTerminal({
      backend: mock,
      onReady,
      ref: (value) => {
        handle = value
      },
      get onEvent() {
        return listener()
      },
    })
    await until(() => onReady.mock.calls.length > 0)
    await handle.run('hello')
    setListener(() => (event: DocsTerminalEvent) => {
      second.push(event)
    })
    flush()
    await handle.run('hello')
    const command = { type: 'command', command: 'hello', source: 'api', exitCode: 0, durationMs: expect.any(Number) }
    expect(first).toEqual([{ type: 'ready' }, command])
    expect(second).toEqual([command])
  })
})
