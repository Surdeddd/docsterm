// @vitest-environment jsdom
import * as xterm from '@xterm/xterm'
import { renderToString } from 'vue/server-renderer'
import {
  createApp,
  createSSRApp,
  defineComponent,
  h,
  isReactive,
  KeepAlive,
  markRaw,
  nextTick,
  onMounted,
  reactive,
  ref,
  shallowReactive,
  shallowRef,
  Suspense,
  Transition,
  type App,
  type Component,
} from 'vue'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { TerminalHandle } from '../src/binding.js'
import { OPTION_NAMES } from '../src/binding.js'
import { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import { createMockBackend } from '../src/mock/index.js'
import type {
  AIProvider,
  Backend,
  BackendHost,
  DocsTerminalEvent,
  DocsTerminalOptions,
  RunReport,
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

import { DocsTerminal, type DocsTerminalHandle, type DocsTerminalProps } from '../src/vue/index.js'

type Instance = InstanceType<typeof DocsTerminal>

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

const until = async (check: () => boolean, label: string) => {
  const deadline = Date.now() + 15_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(2)
  }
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

interface View {
  app: App
  container: HTMLElement
  props: Record<string, unknown>
  handle: { value: Instance | null }
  host(): Element | null
  unmount(): void
}

const views: View[] = []

function track(app: App, container: HTMLElement, handle: { value: Instance | null }, props: Record<string, unknown> = {}): View {
  let mounted = true
  const view: View = {
    app,
    container,
    props,
    handle,
    host: () => container.firstElementChild,
    unmount: () => {
      if (!mounted) return
      mounted = false
      app.unmount()
    },
  }
  views.push(view)
  return view
}

function mountApp(render: (handle: { value: Instance | null }) => unknown, props: Record<string, unknown> = {}): View {
  const handle = shallowRef<Instance | null>(null)
  const container = document.createElement('div')
  document.body.append(container)
  const app = createApp({ render: () => render(handle) as never })
  app.mount(container)
  return track(app, container, handle, props)
}

function mountVue(initial: Record<string, unknown>): View {
  const props = shallowReactive<Record<string, unknown>>({ ...initial })
  return mountApp((handle) => h(DocsTerminal, { ref: handle, ...props } as never), props)
}

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  process.on('unhandledRejection', onUnhandled)
})

afterEach(async () => {
  for (const view of views.splice(0)) {
    view.unmount()
    view.container.remove()
  }
  await settle()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
})

describe('DocsTerminal vue component', () => {
  it('mounts one widget into its host div and hands it the widget options and a forwarding onEvent', () => {
    const view = mountVue({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
      class: 'term',
    })
    expect(view.container.children).toHaveLength(1)
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(view.host())
    expect(instances[0]?.options).toStrictEqual({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
      onEvent: expect.any(Function),
    })
    expect(instances[0]?.calls).toEqual([])
  })

  it('exposes its handle from setup, not through the expose option that needs the Options API', () => {
    expect((DocsTerminal as unknown as { expose?: unknown }).expose).toBeUndefined()
  })

  it('declares exactly the option names of the core as props, onEvent excluded', () => {
    const declared = DocsTerminal as unknown as { props: object; emits: object }
    expect(Object.keys(declared.props)).toEqual(OPTION_NAMES.filter((name) => name !== 'onEvent'))
    expect(declared.emits).toEqual({
      ready: expect.any(Function),
      error: expect.any(Function),
      event: expect.any(Function),
    })
  })

  it('mounts nothing without a backend, then mounts once one arrives', async () => {
    const view = mountVue({ theme: 'dark' })
    expect(instances).toHaveLength(0)
    expect(view.container.innerHTML).toBe('<div></div>')
    view.props.backend = backend
    await nextTick()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(view.host())
    expect(instances[0]?.options).toStrictEqual({ backend, theme: 'dark', onEvent: expect.any(Function) })
  })

  it('remounts with the latest props when the backend object changes, and not for the same one', async () => {
    const view = mountVue({ backend, theme: 'light' })
    view.props.backend = backend
    view.props.theme = 'dark'
    view.props.backend = otherBackend
    await nextTick()
    await settle()
    expect(instances).toHaveLength(2)
    const [first, second] = instances
    expect(first?.calls).toEqual([['dispose', undefined]])
    expect(second?.options).toStrictEqual({ backend: otherBackend, theme: 'dark', onEvent: expect.any(Function) })
    expect(second?.element).toBe(first?.element)
    expect(second?.calls).toEqual([])
    expect(unhandled).toEqual([])
  })

  it('removes the widget when the backend goes away and mounts a new one when it comes back', async () => {
    const view = mountVue({ backend })
    view.props.backend = undefined
    await nextTick()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(instances).toHaveLength(1)
    view.props.backend = backend
    await nextTick()
    expect(instances).toHaveLength(2)
    expect(instances[1]?.disposed).toBe(false)
  })

  it('applies every live prop change through setOptions without remounting, only the changed keys', async () => {
    const view = mountVue({ backend, theme: 'light', locale: 'en' })
    const widget = instances[0]
    widget?.finishMount()
    const change = async (patch: Record<string, unknown>) => {
      Object.assign(view.props, patch)
      await nextTick()
    }
    await change({ theme: 'dark' })
    await change({ locale: 'ru' })
    await change({ ai })
    await change({ pageContext: { title: 'Install' } })
    await change({ fontFamily: 'Iosevka', fontSize: 16 })
    await change({ ariaLabel: 'Shell', screenReaderMode: true })
    await change({
      theme: undefined,
      locale: undefined,
      ai: undefined,
      pageContext: undefined,
      fontFamily: undefined,
      fontSize: undefined,
      ariaLabel: undefined,
      screenReaderMode: undefined,
    })
    expect(instances).toHaveLength(1)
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
  })

  it('forwards prop changes that arrive while the widget is still mounting', async () => {
    const onReady = vi.fn()
    const view = mountVue({ backend, theme: 'light', onReady })
    view.props.theme = 'dark'
    await nextTick()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: 'dark' }]])
    instances[0]?.finishMount()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('keeps welcome a mount-time option', async () => {
    const view = mountVue({ backend, welcome: 'first welcome' })
    view.props.welcome = 'second welcome'
    await nextTick()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.options.welcome).toBe('first welcome')
    expect(instances[0]?.calls).toEqual([])
  })

  it('calls nothing when a render brings the same values, a theme equal by value included', async () => {
    const view = mountVue({ backend, ai, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    view.props.theme = { background: '#000000' }
    view.props.pageContext = { title: 'Install' }
    view.props.locale = undefined
    await nextTick()
    view.props.backend = backend
    await nextTick()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toEqual([])
    view.props.theme = { background: '#ffffff' }
    await nextTick()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('notices a reactive theme and a reactive page context changed in place, and hands the widget the raw objects', async () => {
    const theme = reactive({ background: '#000000', foreground: '#ffffff' })
    const pageContext = reactive({ title: 'Install' })
    mountVue({ backend, theme, pageContext })
    expect(isReactive(theme)).toBe(true)
    const calls = (): Array<['setOptions', { theme?: object; pageContext?: object }]> =>
      structuredClone(instances[0]?.calls ?? []) as never
    theme.background = '#101010'
    await nextTick()
    expect(calls()).toStrictEqual([['setOptions', { theme: { background: '#101010', foreground: '#ffffff' } }]])
    pageContext.title = 'Usage'
    await nextTick()
    expect(calls().at(-1)).toStrictEqual(['setOptions', { pageContext: { title: 'Usage' } }])
    theme.foreground = '#eeeeee'
    pageContext.title = 'Usage again'
    await nextTick()
    expect(calls().at(-1)).toStrictEqual([
      'setOptions',
      { theme: { background: '#101010', foreground: '#eeeeee' }, pageContext: { title: 'Usage again' } },
    ])
    expect(calls()).toHaveLength(3)
    const sent = (instances[0]?.calls ?? []).map(([, patch]) => patch as { theme?: object; pageContext?: object })
    expect(sent.flatMap((patch) => [patch.theme, patch.pageContext]).filter(Boolean).map((value) => isReactive(value))).toEqual([
      false,
      false,
      false,
      false,
    ])
    expect(instances).toHaveLength(1)
  })

  it('does not send a theme again when a fresh copy equal by value follows an in-place change', async () => {
    const theme = reactive({ background: '#000000' })
    const view = mountVue({ backend, theme })
    theme.background = '#101010'
    await nextTick()
    view.props.theme = { background: '#101010' }
    await nextTick()
    expect(instances[0]?.calls).toHaveLength(1)
  })

  it('hands a backend held in a deep ref to the widget as the raw object', async () => {
    const held = ref(backend)
    expect(isReactive(held.value)).toBe(true)
    const view = mountVue({ backend: held.value })
    expect(instances[0]?.options.backend).toBe(backend)
    view.props.backend = backend
    await nextTick()
    expect(instances).toHaveLength(1)
    view.props.backend = held.value
    await nextTick()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toEqual([])
  })

  it('never reads or tracks a backend or an AI provider held in a deep ref', async () => {
    const reads = { backend: 0, ai: 0 }
    const heldBackend = ref({
      ...backend,
      state: { count: 0 },
      get probe() {
        reads.backend += 1
        return 1
      },
    })
    const heldAi = ref({
      ...ai,
      state: { count: 0 },
      get probe() {
        reads.ai += 1
        return 1
      },
    })
    expect([isReactive(heldBackend.value.state), isReactive(heldAi.value.state)]).toEqual([true, true])
    const view = mountVue({ backend: heldBackend.value, ai: heldAi.value })
    view.props.locale = 'ru'
    await nextTick()
    view.props.theme = 'dark'
    await nextTick()
    heldBackend.value.state.count += 1
    heldAi.value.state.count += 1
    await nextTick()
    expect(reads).toEqual({ backend: 0, ai: 0 })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toStrictEqual([
      ['setOptions', { locale: 'ru' }],
      ['setOptions', { theme: 'dark' }],
    ])
  })

  it('leaves a shallowRef backend and a markRaw backend alone', () => {
    const shallow = shallowRef(backend)
    const marked = markRaw({ ...otherBackend })
    mountVue({ backend: shallow.value })
    mountVue({ backend: marked })
    expect(instances.map((instance) => instance.options.backend)).toEqual([backend, marked])
    expect(instances[0]?.options.backend).toBe(backend)
    expect(instances[1]?.options.backend).toBe(marked)
  })

  it('hands an AI provider held in a deep ref to the widget as the raw object, at mount and live', async () => {
    const held = ref(ai)
    const view = mountVue({ backend, ai: held.value })
    expect(instances[0]?.options.ai).toBe(ai)
    const other: AIProvider = { ...ai, id: 'other-ai' }
    view.props.ai = ref(other).value
    await nextTick()
    const calls = instances[0]?.calls ?? []
    expect(calls).toStrictEqual([['setOptions', { ai: other }]])
    const patch = calls[0]?.[1] as { ai?: AIProvider } | undefined
    expect(patch?.ai).toBe(other)
  })

  it('labels the terminal, not the host div, with aria-label', async () => {
    const view = mountVue({ backend, 'aria-label': 'Python terminal', 'aria-describedby': 'python-hint' })
    expect(attributes(view.host())).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances[0]?.options.ariaLabel).toBe('Python terminal')
    view.props['aria-label'] = 'Shell'
    await nextTick()
    expect(attributes(view.host())).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { ariaLabel: 'Shell' }]])
  })

  it('prefers ariaLabel to aria-label when both are written, in either order', () => {
    mountVue({ backend, ariaLabel: 'From option', 'aria-label': 'From attribute' })
    mountVue({ backend, 'aria-label': 'From attribute', ariaLabel: 'From option' })
    expect(instances.map((instance) => instance.options.ariaLabel)).toEqual(['From option', 'From option'])
  })

  it('falls back to aria-label when ariaLabel is written but undefined', () => {
    mountVue({ backend, 'aria-label': 'From attribute', ariaLabel: undefined })
    mountVue({ backend, ariaLabel: undefined, 'aria-label': 'From attribute' })
    expect(instances.map((instance) => instance.options.ariaLabel)).toEqual(['From attribute', 'From attribute'])
  })

  it('applies a change of the ariaLabel that wins even when aria-label is written after it and stays the same', async () => {
    const view = mountVue({ backend, ariaLabel: 'First', 'aria-label': 'Attribute' })
    view.props.ariaLabel = 'Second'
    await nextTick()
    view.props['aria-label'] = 'Other attribute'
    await nextTick()
    view.props.ariaLabel = undefined
    await nextTick()
    expect(instances[0]?.calls).toStrictEqual([
      ['setOptions', { ariaLabel: 'Second' }],
      ['setOptions', { ariaLabel: 'Other attribute' }],
    ])
  })

  it('puts id, title, role, class, style, aria-* and data-* on the host div and no option on it', () => {
    const view = mountVue({
      backend,
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: ['term', { wide: true }],
      style: { height: '320px' },
    })
    expect(attributes(view.host())).toEqual({
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term wide',
      style: 'height: 320px;',
    })
    expect(Object.keys(instances[0]?.options ?? {}).sort()).toEqual(['backend', 'onEvent'])
  })

  it('listens to a native event on the host div through an attribute listener', () => {
    const onClick = vi.fn()
    const view = mountVue({ backend, onClick })
    ;(view.host() as HTMLElement).click()
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('calls ready once with the widget when the mount resolves, and not before', async () => {
    const onReady = vi.fn()
    mountVue({ backend, onReady })
    await settle()
    expect(onReady).not.toHaveBeenCalled()
    instances[0]?.finishMount()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
    expect(onReady.mock.calls[0]).toHaveLength(1)
    expect(onReady.mock.calls[0]?.[0]).toBe(instances[0])
  })

  it('calls the latest ready listener', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    const view = mountVue({ backend, onReady: stale })
    view.props.onReady = latest
    await nextTick()
    instances[0]?.finishMount()
    await settle()
    expect(stale).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
  })

  it('reports a mount that rejects to the error notification once, with the reason', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    mountVue({ backend, onReady, onError })
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    instances[0]?.failMount(failure)
    await settle()
    expect(onError.mock.calls).toEqual([[failure]])
    expect(onError.mock.calls[0]?.[0]).toBe(failure)
    expect(onReady).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount with console.error when no error listener is given', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mountVue({ backend })
    const failure = new Error('environment failed to start')
    instances[0]?.failMount(failure)
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(consoleError.mock.calls[0]?.[0]).toBe(failure)
    expect(unhandled).toEqual([])
  })

  it('does not log a failed mount that an error listener takes, written as @error, @error.once or onError', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const plain = vi.fn()
    const once = vi.fn()
    mountVue({ backend, onError: plain })
    mountVue({ backend, onErrorOnce: once })
    const failure = new Error('environment failed to start')
    instances[0]?.failMount(failure)
    instances[1]?.failMount(failure)
    await settle()
    expect([plain.mock.calls, once.mock.calls]).toEqual([[[failure]], [[failure]]])
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('logs a failed mount again after the error listener is removed, and not while one is added later', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const listener = vi.fn()
    const view = mountVue({ backend })
    view.props.onError = listener
    await nextTick()
    instances[0]?.failMount(new Error('first'))
    await settle()
    expect([listener.mock.calls.length, consoleError.mock.calls.length]).toEqual([1, 0])
    view.props.onError = undefined
    view.props.backend = otherBackend
    await nextTick()
    await settle()
    const failure = new Error('second')
    instances[1]?.failMount(failure)
    await settle()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(consoleError.mock.calls).toEqual([[failure]])
  })

  it('does not report a mount that settles after the component unmounted', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const view = mountVue({ backend, onReady, onError })
    instances[0]?.finishMount()
    view.unmount()
    await settle()
    expect(onReady).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('does not report the AbortError of a widget that is replaced while it mounts', async () => {
    const onError = vi.fn()
    const view = mountVue({ backend, onError })
    view.props.backend = otherBackend
    await nextTick()
    await settle()
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('calls an event listener once per event, whether it is written as @event or passed as onEvent', () => {
    const listener = vi.fn()
    mountVue({ backend, onEvent: listener })
    const event: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 3 }
    const forward = instances[0]?.options.onEvent
    forward?.({ type: 'ready' })
    forward?.(event)
    expect(listener.mock.calls).toEqual([[{ type: 'ready' }], [event]])
    expect(listener.mock.calls[1]?.[0]).toBe(event)
  })

  it('sends events to the latest listener without touching the widget, and none when there is no listener', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const view = mountVue({ backend, onEvent: first })
    const forward = instances[0]?.options.onEvent
    forward?.({ type: 'ready' })
    view.props.onEvent = second
    await nextTick()
    forward?.({ type: 'ready' })
    view.props.onEvent = undefined
    await nextTick()
    expect(() => forward?.({ type: 'ready' })).not.toThrow()
    expect(instances[0]?.calls).toEqual([])
    expect(instances[0]?.options.onEvent).toBe(forward)
    expect([first.mock.calls, second.mock.calls]).toEqual([[[{ type: 'ready' }]], [[{ type: 'ready' }]]])
  })

  it('disposes a widget that is still mounting on unmount, and leaves the host empty', async () => {
    const onError = vi.fn()
    const view = mountVue({ backend, onError })
    view.unmount()
    await settle()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
    expect(view.container.innerHTML).toBe('')
  })

  it('exposes run, insert, focus, clear and element through a template ref, and nothing else of its own', async () => {
    const view = mountVue({ backend })
    const handle = view.handle.value as Instance
    expect(Object.keys(handle).sort()).toEqual(['clear', 'element', 'focus', 'insert', 'run'])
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
    expect(handle.element).toBe(view.host())
    expect(handle.run.length).toBe(1)
    expect(handle.insert.length).toBe(1)
    expect(handle.focus.length).toBe(0)
    expect(handle.clear.length).toBe(0)
  })

  it('forwards to the widget exactly the parameters its methods declare', () => {
    const view = mountVue({ backend })
    const handle = view.handle.value as unknown as Record<string, (...args: unknown[]) => unknown>
    void handle.run?.('ls', 'extra')
    handle.insert?.('pwd', 'extra')
    handle.focus?.('extra')
    handle.clear?.('extra')
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'pwd'],
      ['focus', undefined],
      ['clear', undefined],
    ])
  })

  it('applies run, insert, clear and focus made before the terminal exists, in order, once it does', async () => {
    const early: Array<Promise<RunReport>> = []
    const mountedCalls: Array<() => void> = []
    const view = mountApp((handle) => [
      h(
        defineComponent({
          setup() {
            onMounted(() => {
              const terminal = handle.value as Instance
              early.push(terminal.run('ls'))
              terminal.insert('git status')
              terminal.clear()
              terminal.focus()
              mountedCalls.push(() => {})
            })
            return () => null
          },
        }),
      ),
      h(DocsTerminal, { ref: handle, backend } as never),
    ])
    expect(mountedCalls).toHaveLength(1)
    expect(view.handle.value).not.toBeNull()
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

  it('queues handle calls while the backend is missing, and rejects the waiting run when the component unmounts', async () => {
    const view = mountVue({})
    const handle = view.handle.value as Instance
    const first = handle.run('ls')
    handle.insert('pwd')
    view.props.backend = backend
    await nextTick()
    await expect(first).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'pwd'],
    ])
    view.props.backend = undefined
    await nextTick()
    const waiting = handle.run('whoami')
    view.unmount()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(instances).toHaveLength(1)
    expect(unhandled).toEqual([])
  })

  it('keeps the handle safe after unmount', async () => {
    const view = mountVue({ backend })
    const handle = view.handle.value as Instance
    view.unmount()
    expect(view.handle.value).toBeNull()
    await expect(handle.run('ls')).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    handle.insert('ls')
    handle.focus()
    handle.clear()
    expect(handle.element).toBeNull()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('points the template ref at the new widget after a remount', async () => {
    const view = mountVue({ backend })
    view.props.backend = otherBackend
    await nextTick()
    await settle()
    ;(view.handle.value as Instance).insert('ls')
    expect(instances.map((instance) => instance.calls)).toEqual([[['dispose', undefined]], [['insert', 'ls']]])
  })

  it('reaches the host element through the handle before the terminal is attached', () => {
    let seen: Element | null | undefined
    const view = mountApp((handle) => [
      h(
        defineComponent({
          setup() {
            onMounted(() => {
              seen = handle.value?.element
            })
            return () => null
          },
        }),
      ),
      h(DocsTerminal, { ref: handle, backend } as never),
    ])
    expect(seen).toBe(view.container.firstElementChild)
    expect(view.handle.value?.element).toBe(instances[0]?.element)
  })

  it('stays one terminal across a KeepAlive switch, with the ref cleared while hidden and the handle still working', async () => {
    const shown = ref(true)
    const view = mountApp((handle) =>
      h(KeepAlive, null, {
        default: () => (shown.value ? h(DocsTerminal, { ref: handle, backend } as never) : h('p', 'elsewhere')),
      }),
    )
    const element = instances[0]?.element
    const handle = view.handle.value as Instance
    shown.value = false
    await nextTick()
    expect(view.container.innerHTML).toBe('<p>elsewhere</p>')
    expect(view.handle.value).toBeNull()
    void handle.run('while hidden')
    expect(handle.element).toBe(element)
    shown.value = true
    await nextTick()
    await settle()
    expect(instances).toHaveLength(1)
    expect(view.container.firstElementChild).toBe(element)
    expect(view.handle.value).toBe(handle)
    expect(instances[0]?.calls).toEqual([['run', 'while hidden']])
    expect(instances[0]?.disposed).toBe(false)
  })

  it('mounts after a Suspense with an async parent resolves, into a host that is in the document', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const Parent = defineComponent({
      async setup() {
        await gate
        return () => h(DocsTerminal, { backend })
      },
    })
    const view = mountApp(() => h(Suspense, null, { default: () => h(Parent), fallback: () => h('p', 'loading') }))
    expect(view.container.innerHTML).toBe('<p>loading</p>')
    expect(instances).toHaveLength(0)
    release()
    await until(() => instances.length > 0, 'the widget')
    expect(view.container.innerHTML).toBe('<div></div>')
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(view.container.firstElementChild)
    expect(instances[0]?.element?.isConnected).toBe(true)
  })

  it('unmounts cleanly while a Suspense is still waiting for its async parent', async () => {
    const Parent = defineComponent({
      async setup() {
        await new Promise(() => {})
        return () => h(DocsTerminal, { backend })
      },
    })
    const view = mountApp(() => h(Suspense, null, { default: () => h(Parent), fallback: () => h('p', 'loading') }))
    view.unmount()
    await settle()
    expect(instances).toHaveLength(0)
    expect(unhandled).toEqual([])
  })

  it('never mounts a terminal that was unmounted while a Suspense was still waiting for a sibling', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const Slow = defineComponent({
      async setup() {
        await gate
        return () => h('p', 'slow')
      },
    })
    const view = mountApp(() =>
      h(Suspense, null, {
        default: () => h('section', [h(DocsTerminal, { backend }), h(Slow)]),
        fallback: () => h('p', 'loading'),
      }),
    )
    expect(instances).toHaveLength(0)
    view.unmount()
    release()
    await settle()
    await settle()
    expect(instances).toHaveLength(0)
    expect(unhandled).toEqual([])
  })

  it('hydrates server markup without a mismatch warning and mounts the terminal into the existing host', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const props = { backend, id: 'python', class: 'term', 'aria-describedby': 'hint', style: { height: '320px' } }
    const html = await renderToString(createSSRApp({ render: () => h(DocsTerminal, props as never) }))
    expect(instances).toHaveLength(0)
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    const host = container.firstElementChild
    const app = createSSRApp({ render: () => h(DocsTerminal, props as never) })
    app.mount(container)
    track(app, container, shallowRef(null))
    expect(warn).not.toHaveBeenCalled()
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(host)
    expect(container.innerHTML).toBe(html)
  })

  it('types its props, notifications and handle', () => {
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<TerminalHandle>()
    expectTypeOf<Pick<Instance, keyof DocsTerminalHandle>>().toEqualTypeOf<DocsTerminalHandle>()
    expectTypeOf<DocsTerminalProps['backend']>().toEqualTypeOf<Backend | undefined>()
    expectTypeOf<DocsTerminalProps['theme']>().toEqualTypeOf<ThemePreference | undefined>()
    expectTypeOf<DocsTerminalProps['fontSize']>().toEqualTypeOf<number | undefined>()
    expectTypeOf<DocsTerminalProps['screenReaderMode']>().toEqualTypeOf<boolean | undefined>()
    expectTypeOf<DocsTerminalProps['locale']>().toEqualTypeOf<'en' | 'ru' | undefined>()
    expectTypeOf<keyof DocsTerminalProps>().toEqualTypeOf<Exclude<(typeof OPTION_NAMES)[number], 'onEvent'>>()
    expectTypeOf<NonNullable<Instance['$props']['onReady']>>().parameter(0).toEqualTypeOf<RealDocsTerminal>()
    expectTypeOf<NonNullable<Instance['$props']['onError']>>().parameter(0).toEqualTypeOf<unknown>()
    expectTypeOf<NonNullable<Instance['$props']['onEvent']>>().parameter(0).toEqualTypeOf<DocsTerminalEvent>()
    expectTypeOf<DocsTerminalProps>().not.toHaveProperty('onEvent')
    expectTypeOf<Instance>().not.toHaveProperty('setHost')
    expectTypeOf(DocsTerminal).not.toBeAny()
    expectTypeOf(DocsTerminal).toExtend<Component>()
    h(DocsTerminal, { key: 'terminal', class: 'term', style: { height: '320px' }, ref: 'shell', id: 'python' })
    // @ts-expect-error
    h(DocsTerminal, { fontSize: 'big' })
    // @ts-expect-error
    h(DocsTerminal, { theme: 3 })
  })
})

describe('DocsTerminal vue component with the real widget', { timeout: 30_000 }, () => {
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
    for (const view of views.splice(0)) {
      view.unmount()
      view.container.remove()
    }
    widgetMode.real = false
    vi.unstubAllGlobals()
  })

  it('opens one terminal, initialises the backend once, runs a command and cleans up on unmount', async () => {
    const events: string[] = []
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const tracked: Backend = {
      ...mock,
      init: async (host: BackendHost) => {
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
    const view = mountVue({ backend: tracked, welcome: 'welcome', onReady, onError })
    await until(() => onReady.mock.calls.length > 0, 'ready')
    expect(view.container.querySelectorAll('.xterm')).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['backend.init'])
    expect(onReady.mock.calls[0]?.[0]).toBeInstanceOf(RealDocsTerminal)
    const term = open.mock.contexts[0] as xterm.Terminal
    term.input('hello\r')
    await until(() => screen(term).length === 5 && screen(term).at(-1) === '$ ', 'the command output')
    expect(screen(term)).toEqual(['welcome', 'loading environment...', '$ hello', 'hi from mock', '$ '])
    view.unmount()
    await sleep(20)
    expect(events).toEqual(['backend.init', 'backend.dispose'])
    expect(view.container.querySelectorAll('.xterm')).toHaveLength(0)
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('renders without a backend, mounts when one arrives, and survives a backend whose dispose throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('dispose blew up')
    const fragile: Backend = {
      ...createMockBackend({ script: {} }),
      dispose: () => {
        throw failure
      },
    }
    const onReady = vi.fn()
    const onError = vi.fn()
    const view = mountVue({ onReady, onError })
    await sleep(20)
    expect([view.container.querySelectorAll('.xterm').length, onError.mock.calls]).toEqual([0, []])
    view.props.backend = fragile
    await until(() => onReady.mock.calls.length > 0, 'ready')
    expect(view.container.querySelectorAll('.xterm')).toHaveLength(1)
    expect(() => view.unmount()).not.toThrow()
    expect(view.container.innerHTML).toBe('')
    expect([onError.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[], [[failure]], []])
  })

  it('reports a backend that fails to start to the error notification, once, and prints the reason in the terminal', async () => {
    const failure = new Error('environment failed to start')
    const broken: Backend = {
      ...backend,
      init: async () => {
        throw failure
      },
    }
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    const onReady = vi.fn()
    const onError = vi.fn()
    const view = mountVue({ backend: broken, onReady, onError })
    await until(() => onError.mock.calls.length > 0, 'error')
    const term = open.mock.contexts[0] as xterm.Terminal
    await until(() => screen(term).join('\n').includes('environment failed to start'), 'the reason in the terminal')
    await settle()
    expect(onError.mock.calls).toEqual([[failure]])
    expect(onError.mock.calls[0]?.[0]).toBe(failure)
    expect(onReady).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
    view.unmount()
  })

  it('gives the terminal element through the handle, not the host div around it', async () => {
    const onReady = vi.fn()
    const view = mountVue({ backend: createMockBackend({ script: {} }), onReady })
    await until(() => onReady.mock.calls.length > 0, 'ready')
    const widget = onReady.mock.calls[0]?.[0] as RealDocsTerminal
    const element = (view.handle.value as Instance).element
    expect(element).toBeInstanceOf(HTMLElement)
    expect(element).toBe(widget.element)
    expect(element).not.toBe(view.host())
    expect(element?.parentElement).toBe(view.host())
    expect(element?.querySelector('.xterm')).not.toBeNull()
  })

  it('disposes the terminal when its component starts to leave a Transition, so the leaving box is empty', async () => {
    const shown = ref(true)
    let finish = () => {}
    const onReady = vi.fn()
    const view = mountApp(() =>
      h(
        Transition,
        {
          css: false,
          onLeave: (_element: Element, done: () => void) => {
            finish = done
          },
        },
        {
          default: () =>
            shown.value ? h(DocsTerminal, { backend: createMockBackend({ script: {} }), onReady } as never) : null,
        },
      ),
    )
    await until(() => onReady.mock.calls.length > 0, 'ready')
    const host = view.host()
    expect(host?.querySelectorAll('.xterm')).toHaveLength(1)
    shown.value = false
    await nextTick()
    expect(view.container.firstElementChild).toBe(host)
    expect(host?.querySelectorAll('.xterm')).toHaveLength(0)
    finish()
    await nextTick()
    expect(view.container.firstElementChild).toBeNull()
  })

  it('runs a backend that keeps private state when it is held in a deep ref', async () => {
    class Counting implements Backend {
      readonly id = 'counting'
      readonly prompt = '$ '
      #runs = 0
      async init(): Promise<void> {}
      async run(): Promise<{ output: string; exitCode: number }> {
        this.#runs += 1
        return { output: `run ${this.#runs}`, exitCode: 0 }
      }
      dispose(): void {}
    }
    const held = ref(new Counting())
    expect(isReactive(held.value)).toBe(true)
    const onReady = vi.fn()
    const view = mountVue({ backend: held.value, onReady })
    await until(() => onReady.mock.calls.length > 0, 'ready')
    expect(await (view.handle.value as Instance).run('count')).toEqual({ exitCode: 0, output: 'run 1' })
  })

  it('applies a reactive theme changed in place to the running terminal', async () => {
    const theme = reactive({ background: '#101010', foreground: '#eeeeee' })
    const onReady = vi.fn()
    const view = mountVue({ backend: createMockBackend({ script: {} }), theme, onReady })
    await until(() => onReady.mock.calls.length > 0, 'ready')
    const widget = onReady.mock.calls[0]?.[0] as RealDocsTerminal
    const setTheme = vi.spyOn(widget, 'setTheme')
    theme.background = '#202020'
    await nextTick()
    expect(setTheme.mock.calls).toEqual([[{ background: '#202020', foreground: '#eeeeee' }]])
    expect(isReactive(setTheme.mock.calls[0]?.[0])).toBe(false)
    expect(view.container.querySelectorAll('.xterm')).toHaveLength(1)
  })

  it('runs a command through the handle and sends the events once to the latest listener', async () => {
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const first: DocsTerminalEvent[] = []
    const second: DocsTerminalEvent[] = []
    const onReady = vi.fn()
    const view = mountVue({ backend: mock, welcome: 'welcome', onReady, onEvent: (event: DocsTerminalEvent) => first.push(event) })
    await until(() => onReady.mock.calls.length > 0, 'ready')
    const handle = view.handle.value as Instance
    expect(await handle.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    view.props.onEvent = (event: DocsTerminalEvent) => second.push(event)
    await nextTick()
    expect(await handle.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    const command = { type: 'command', command: 'hello', source: 'api', exitCode: 0, durationMs: expect.any(Number) }
    expect(first).toEqual([{ type: 'ready' }, command])
    expect(second).toEqual([command])
  })
})
