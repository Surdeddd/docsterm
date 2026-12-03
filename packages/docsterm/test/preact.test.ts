// @vitest-environment jsdom
import * as xterm from '@xterm/xterm'
import { Component, createRef, h, hydrate, render, type FunctionComponent, type Ref, type VNode } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { TerminalHandle } from '../src/binding.js'
import { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import { createMockBackend } from '../src/mock/index.js'
import type {
  AIProvider,
  Backend,
  BackendHost,
  DocsTerminalEvent,
  DocsTerminalOptions,
  RunReport,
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

import { DocsTerminal, type DocsTerminalHandle, type DocsTerminalProps } from '../src/preact/index.js'
import { defineRefCountTests } from './preact-ref-counts.js'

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
  const deadline = Date.now() + 3000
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

const PREACT_10 = process.env.DOCSTERM_PREACT_MAJOR === '10'

let root: HTMLElement

const show = (vnode: VNode | null) =>
  act(() => {
    render(vnode, root)
  })

const terminal = (props: DocsTerminalProps = {}) => h(DocsTerminal, props)

const host = () => root.firstElementChild

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  process.on('unhandledRejection', onUnhandled)
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await show(null)
  await settle()
  root.remove()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
})

describe('DocsTerminal preact component', () => {
  it('mounts one widget into its host div and hands it only the widget options', async () => {
    await show(
      terminal({ backend, theme: 'dark', locale: 'ru', welcome: 'hello', ariaLabel: 'Python terminal', class: 'term' }),
    )
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(host())
    expect(host()?.tagName).toBe('DIV')
    expect(instances[0]?.options).toEqual({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
    })
    expect(instances[0]?.options.backend).toBe(backend)
    expect(instances[0]?.calls).toEqual([])
  })

  it('passes id, title, role, class, className, style, aria-* and data-* props to the host div', async () => {
    await show(
      terminal({
        backend,
        id: 'python',
        title: 'Python playground',
        role: 'group',
        'aria-describedby': 'python-hint',
        'data-testid': 'python-terminal',
        class: 'term',
        style: 'height: 320px',
      }),
    )
    expect(attributes(host())).toEqual({
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term',
      style: 'height: 320px;',
    })
    expect(instances[0]?.options).toEqual({ backend })
    await show(null)
    await show(terminal({ backend, className: 'other', style: { height: '200px' } }))
    expect(attributes(host())).toEqual({ class: 'other', style: 'height: 200px;' })
  })

  it('labels the terminal, not the host div, with aria-label', async () => {
    await show(terminal({ backend, 'aria-label': 'Python terminal', 'aria-describedby': 'python-hint' }))
    expect(attributes(host())).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances[0]?.options).toEqual({ backend, ariaLabel: 'Python terminal' })
    await show(terminal({ backend, 'aria-label': 'Shell', 'aria-describedby': 'python-hint' }))
    expect(attributes(host())).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { ariaLabel: 'Shell' }]])
  })

  it('prefers the ariaLabel option over aria-label when both are given', async () => {
    await show(terminal({ backend, ariaLabel: 'From option', 'aria-label': 'From attribute' }))
    expect(instances[0]?.options).toEqual({ backend, ariaLabel: 'From option' })
  })

  it('does not mount without a backend and mounts once one arrives, then waits again when it goes', async () => {
    await show(terminal({ theme: 'dark' }))
    expect(instances).toHaveLength(0)
    expect(host()?.childElementCount).toBe(0)
    await show(terminal({ backend, theme: 'dark' }))
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(host())
    expect(instances[0]?.options).toEqual({ backend, theme: 'dark' })
    await show(terminal({ theme: 'dark' }))
    expect(instances.map((instance) => instance.calls)).toEqual([[['dispose', undefined]]])
    await show(terminal({ backend, theme: 'dark' }))
    expect(instances).toHaveLength(2)
    expect(instances[1]?.calls).toEqual([])
  })

  it('remounts with the latest props when the backend object changes', async () => {
    await show(terminal({ backend, theme: 'light' }))
    await show(terminal({ backend: otherBackend, theme: 'dark' }))
    await settle()
    expect(instances).toHaveLength(2)
    const [first, second] = instances
    expect(first?.calls).toEqual([['dispose', undefined]])
    expect(second?.options).toEqual({ backend: otherBackend, theme: 'dark' })
    expect(second?.element).toBe(first?.element)
    expect(second?.calls).toEqual([])
    expect(unhandled).toEqual([])
  })

  it('applies every live prop change through setOptions without remounting', async () => {
    await show(terminal({ backend, theme: 'light', locale: 'en' }))
    const widget = instances[0]
    widget?.finishMount()
    await show(terminal({ backend, theme: 'dark', locale: 'en' }))
    await show(terminal({ backend, theme: 'dark', locale: 'ru' }))
    await show(terminal({ backend, theme: 'dark', locale: 'ru', ai }))
    await show(terminal({ backend, theme: 'dark', locale: 'ru', ai, pageContext: { title: 'Install' } }))
    await show(
      terminal({
        backend,
        theme: 'dark',
        locale: 'ru',
        ai,
        pageContext: { title: 'Install' },
        fontFamily: 'Iosevka',
        fontSize: 16,
      }),
    )
    await show(
      terminal({
        backend,
        theme: 'dark',
        locale: 'ru',
        ai,
        pageContext: { title: 'Install' },
        fontFamily: 'Iosevka',
        fontSize: 16,
        ariaLabel: 'Shell',
        screenReaderMode: true,
      }),
    )
    await show(terminal({ backend }))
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
    const providerPatch = widget?.calls[2]?.[1] as LiveOptions | undefined
    expect(providerPatch?.ai).toBe(ai)
  })

  it('forwards prop changes that arrive while the widget is still mounting', async () => {
    const onReady = vi.fn()
    await show(terminal({ backend, theme: 'light', onReady }))
    await show(terminal({ backend, theme: 'dark', onReady }))
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: 'dark' }]])
    instances[0]?.finishMount()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('keeps welcome a mount-time option', async () => {
    await show(terminal({ backend, welcome: 'first welcome' }))
    await show(terminal({ backend, welcome: 'second welcome' }))
    expect(instances).toHaveLength(1)
    expect(instances[0]?.options.welcome).toBe('first welcome')
    expect(instances[0]?.calls).toEqual([])
  })

  it('calls nothing on a render that changes nothing, and compares theme and page context by value', async () => {
    const props = () =>
      terminal({ backend, ai, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    await show(props())
    await show(props())
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toEqual([])
    await show(terminal({ backend, ai, theme: { background: '#ffffff' }, pageContext: { title: 'Install' } }))
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('sees a theme that is changed in place', async () => {
    const theme = { background: '#000000' }
    await show(terminal({ backend, theme }))
    theme.background = '#ffffff'
    await show(terminal({ backend, theme }))
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('calls the latest onReady once the mount resolves', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    await show(terminal({ backend, onReady: stale }))
    await show(terminal({ backend, onReady: latest }))
    instances[0]?.finishMount()
    await settle()
    expect(stale).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
    expect(latest.mock.calls[0]?.[0]).toBe(instances[0])
  })

  it('calls the latest onError once the mount fails', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    await show(terminal({ backend, onError: stale }))
    await show(terminal({ backend, onError: latest }))
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    instances[0]?.failMount(failure)
    await settle()
    expect(stale).not.toHaveBeenCalled()
    expect(latest.mock.calls).toEqual([[failure]])
    expect(unhandled).toEqual([])
  })

  it('does not report a mount that settles after the component unmounted', async () => {
    const onReady = vi.fn()
    await show(terminal({ backend, onReady }))
    instances[0]?.finishMount()
    await show(null)
    await settle()
    expect(onReady).not.toHaveBeenCalled()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('reports a failed mount to onError and leaves no unhandled rejection', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    await show(terminal({ backend, onReady, onError }))
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    instances[0]?.failMount(failure)
    await settle()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0]).toBe(failure)
    expect(onReady).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount with console.error when no onError is given', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await show(terminal({ backend }))
    const failure = new Error('environment failed to start')
    instances[0]?.failMount(failure)
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(unhandled).toEqual([])
  })

  it('logs an exception thrown by onReady instead of leaving an unhandled rejection', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bug = new Error('onReady bug')
    const onError = vi.fn()
    await show(
      terminal({
        backend,
        onReady: () => {
          throw bug
        },
        onError,
      }),
    )
    instances[0]?.finishMount()
    await settle()
    await settle()
    expect(unhandled).toEqual([])
    expect(consoleError.mock.calls).toEqual([[bug]])
    expect(onError).not.toHaveBeenCalled()
  })

  it('calls the latest onEvent once per event, and a new listener sends nothing to the widget', async () => {
    const first = vi.fn()
    const second = vi.fn()
    await show(terminal({ backend, onEvent: first }))
    const widget = instances[0]
    const ready: DocsTerminalEvent = { type: 'ready' }
    widget?.options.onEvent?.(ready)
    expect(first.mock.calls).toEqual([[ready]])
    await show(terminal({ backend, onEvent: second }))
    const command: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 4 }
    widget?.options.onEvent?.(command)
    expect(first.mock.calls).toEqual([[ready]])
    expect(second.mock.calls).toEqual([[command]])
    expect(instances).toHaveLength(1)
    expect(widget?.calls).toEqual([])
  })

  it('gives the widget no listener without an onEvent, and the forwarding listener once one appears', async () => {
    const listener = vi.fn()
    await show(terminal({ backend }))
    expect(instances[0]?.options.onEvent).toBeUndefined()
    await show(terminal({ backend, onEvent: listener }))
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { onEvent: expect.any(Function) }]])
    await show(terminal({ backend, onEvent: vi.fn() }))
    await show(terminal({ backend }))
    expect(instances[0]?.calls).toHaveLength(1)
  })

  it('disposes a widget that is still mounting on unmount without reporting its AbortError', async () => {
    const onError = vi.fn()
    await show(terminal({ backend, onError }))
    await show(null)
    await settle()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('keeps going when the widget of an unmounted component throws from dispose', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('dispose blew up')
    await show(terminal({ backend }))
    vi.spyOn(instances[0] as FakeWidgetInstance, 'dispose').mockImplementation(() => {
      throw failure
    })
    await expect(show(null)).resolves.toBeUndefined()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(root.innerHTML).toBe('')
  })

  it('does nothing when its mount hook runs after it was unmounted, and a kept handle then rejects with an AbortError', async () => {
    let kept: DocsTerminalHandle | undefined
    class Unmounter extends Component {
      componentDidMount() {
        render(null, root)
      }

      render() {
        return null
      }
    }
    await act(() => {
      render(
        h('section', {}, [
          h(Unmounter, {}),
          terminal({
            backend,
            ref: (value) => {
              if (value) kept = value
            },
          }),
        ]),
        root,
      )
    })
    expect(instances).toHaveLength(0)
    await expect((kept as DocsTerminalHandle).run('ls')).rejects.toMatchObject({
      name: 'AbortError',
      message: 'DocsTerminal is not mounted',
    })
    expect(unhandled).toEqual([])
  })

  it('mounts a new terminal when the component comes back after an unmount', async () => {
    await show(terminal({ backend }))
    await show(null)
    await show(terminal({ backend }))
    expect(instances).toHaveLength(2)
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(instances[1]?.calls).toEqual([])
    expect(instances[1]?.element).toBe(host())
  })

  it('is a function component typed with the props and the handle it exports', () => {
    expectTypeOf(DocsTerminal).toEqualTypeOf<FunctionComponent<DocsTerminalProps>>()
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<TerminalHandle>()
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<{
      readonly element: HTMLElement | null
      run(text: string): Promise<RunReport>
      insert(text: string): void
      focus(): void
      clear(): void
    }>()
    expectTypeOf<DocsTerminalProps['ref']>().toEqualTypeOf<Ref<DocsTerminalHandle> | undefined>()
  })

  it('exposes run, insert, focus and clear through a ref object', async () => {
    const ref = createRef<DocsTerminalHandle>()
    await show(terminal({ ref, backend }))
    const report = ref.current?.run('ls')
    ref.current?.insert('git status')
    ref.current?.focus()
    ref.current?.clear()
    expect(ref.current?.element).toBe(host())
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['focus', undefined],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('exposes the handle to a ref callback and clears it with null on unmount', async () => {
    const seen: Array<DocsTerminalHandle | null> = []
    const record = (value: DocsTerminalHandle | null) => void seen.push(value)
    await show(terminal({ backend, ref: record }))
    expect(seen).toHaveLength(1)
    const handle = seen[0] as DocsTerminalHandle
    expect(['run', 'insert', 'focus', 'clear'].map((name) => typeof handle[name as 'run'])).toEqual(Array(4).fill('function'))
    expect(handle.element).toBe(host())
    await show(terminal({ backend, ref: record, theme: 'dark' }))
    expect(seen).toHaveLength(1)
    await show(null)
    expect(seen).toHaveLength(2)
    expect(seen.at(-1)).toBeNull()
  })

  it('hands the handle to a new ref callback and lets the old one go when the ref changes', async () => {
    const first = vi.fn()
    const second = vi.fn()
    await show(terminal({ backend, ref: first }))
    await show(terminal({ backend, ref: second }))
    expect(first.mock.calls.map(([value]) => (value === null ? null : 'handle'))).toEqual(['handle', null])
    expect(second.mock.calls.map(([value]) => (value === null ? null : 'handle'))).toEqual(['handle'])
    expect(second.mock.calls[0]?.[0]).toBe(first.mock.calls[0]?.[0])
    await show(null)
    expect(second.mock.calls.map(([value]) => (value === null ? null : 'handle'))).toEqual(['handle', null])
  })

  it.skipIf(PREACT_10)('moves an object ref to the new object and clears the old one (Preact 11)', async () => {
    const first = createRef<DocsTerminalHandle>()
    const second = createRef<DocsTerminalHandle>()
    await show(terminal({ backend, ref: first }))
    const handle = first.current
    expect(handle).not.toBeNull()
    await show(terminal({ backend, ref: second }))
    expect([first.current, second.current]).toEqual([null, handle])
    await show(terminal({ backend }))
    expect(second.current).toBeNull()
  })

  it.skipIf(PREACT_10)('runs the cleanup that a ref callback returns instead of calling it with null (Preact 11)', async () => {
    const cleanup = vi.fn()
    const ref = vi.fn(() => cleanup)
    await show(terminal({ backend, ref }))
    expect(ref).toHaveBeenCalledTimes(1)
    await show(null)
    expect(cleanup).toHaveBeenCalledTimes(1)
    expect(ref).toHaveBeenCalledTimes(1)
  })

  it('run() called from the layout effect of the parent waits for the terminal', async () => {
    const ref = createRef<DocsTerminalHandle>()
    const early: Array<Promise<RunReport> | undefined> = []
    const Page: FunctionComponent = () => {
      useLayoutEffect(() => {
        early.push(ref.current?.run('ls'))
        ref.current?.insert('git status')
        ref.current?.clear()
        ref.current?.focus()
      }, [])
      return terminal({ ref, backend })
    }
    await show(h(Page, {}))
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

  it('queues handle calls while the backend is missing and rejects a waiting run on unmount', async () => {
    const ref = createRef<DocsTerminalHandle>()
    await show(terminal({ ref }))
    const first = ref.current?.run('ls')
    ref.current?.insert('pwd')
    await show(terminal({ ref, backend }))
    await expect(first).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'pwd'],
    ])
    await show(terminal({ ref }))
    const handle = ref.current as DocsTerminalHandle
    const waiting = handle.run('whoami')
    await show(null)
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(instances).toHaveLength(1)
    expect(unhandled).toEqual([])
  })

  it('points the ref at the new widget after a remount', async () => {
    const ref = createRef<DocsTerminalHandle>()
    await show(terminal({ ref, backend }))
    await show(terminal({ ref, backend: otherBackend }))
    await settle()
    ref.current?.insert('ls')
    expect(instances.map((instance) => instance.calls)).toEqual([[['dispose', undefined]], [['insert', 'ls']]])
  })

  it('keeps the ref handle safe after unmount', async () => {
    const ref = createRef<DocsTerminalHandle>()
    await show(terminal({ ref, backend }))
    const handle = ref.current as DocsTerminalHandle
    await show(null)
    expect(ref.current).toBe(PREACT_10 ? handle : null)
    expect(handle.element).toBeNull()
    await expect(handle.run('ls')).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    handle.insert('ls')
    handle.focus()
    handle.clear()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('reads the element of the handle from the host div before the terminal has one', async () => {
    const ref = createRef<DocsTerminalHandle>()
    const early: Array<HTMLElement | null | undefined> = []
    const Page: FunctionComponent = () => {
      useLayoutEffect(() => {
        early.push(ref.current?.element)
      }, [])
      return terminal({ ref, backend })
    }
    await show(h(Page, {}))
    expect(early).toEqual([host()])
  })

  it('works without a ref', async () => {
    await expect(show(terminal({ backend }))).resolves.toBeUndefined()
  })

  it('adopts the host element that the server rendered and mounts the terminal into it', async () => {
    root.innerHTML = '<div id="python" class="term"></div>'
    const server = root.firstElementChild
    await act(() => {
      hydrate(terminal({ backend, id: 'python', class: 'term', theme: 'dark' }), root)
    })
    expect(root.firstElementChild).toBe(server)
    expect(root.children).toHaveLength(1)
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(server)
    expect(instances[0]?.options.theme).toBe('dark')
  })

  it('constructs the fake widget exactly like the real one', () => {
    expectTypeOf(FakeWidget).constructorParameters.toEqualTypeOf<ConstructorParameters<typeof RealDocsTerminal>>()
    expectTypeOf<InstanceType<typeof FakeWidget>>().toExtend<WidgetSurface>()
  })
})

type FakeWidgetInstance = InstanceType<typeof FakeWidget>

describe('DocsTerminal preact component, the ref bound once without preact/compat', () => {
  defineRefCountTests({ backend, show, terminal, clearsObjectRef: !PREACT_10 })
})

describe('DocsTerminal preact component with the real widget', () => {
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

  afterEach(async () => {
    await show(null)
    widgetMode.real = false
    vi.unstubAllGlobals()
  })

  it('opens one terminal, never initialises the backend twice, runs a command and tears down on unmount', async () => {
    const events: string[] = []
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const tracked: Backend = {
      ...mock,
      init: async (backendHost: BackendHost) => {
        events.push('backend.init')
        await mock.init(backendHost)
      },
      dispose: () => {
        events.push('backend.dispose')
        mock.dispose()
      },
    }
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    const onReady = vi.fn()
    const onError = vi.fn()
    await show(terminal({ backend: tracked, welcome: 'welcome', onReady, onError }))
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(root.querySelectorAll('.xterm')).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['backend.init'])
    expect(onReady.mock.calls[0]?.[0]).toBeInstanceOf(RealDocsTerminal)
    const term = open.mock.contexts[0] as xterm.Terminal
    term.input('hello\r')
    await until(() => screen(term).length === 5 && screen(term).at(-1) === '$ ', 'the command output')
    expect(screen(term)).toEqual(['welcome', 'loading environment...', '$ hello', 'hi from mock', '$ '])
    await show(null)
    await sleep(20)
    expect(events).toEqual(['backend.init', 'backend.dispose'])
    expect(root.querySelectorAll('.xterm')).toHaveLength(0)
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('renders without a backend, mounts once one arrives and survives a backend whose dispose throws', async () => {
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
    await show(terminal({ onReady, onError }))
    await sleep(20)
    expect([root.querySelectorAll('.xterm').length, onError.mock.calls]).toEqual([0, []])
    await show(terminal({ backend: fragile, onReady, onError }))
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(root.querySelectorAll('.xterm')).toHaveLength(1)
    await show(null)
    expect(root.innerHTML).toBe('')
    expect([onError.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[], [[failure]], []])
  })

  it('runs a command through the ref and applies a new theme without a remount', async () => {
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const ref = createRef<DocsTerminalHandle>()
    const first: DocsTerminalEvent[] = []
    const second: DocsTerminalEvent[] = []
    const onReady = vi.fn()
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    const props = (theme: string, events: DocsTerminalEvent[]) =>
      terminal({
        ref,
        backend: mock,
        theme: { background: theme },
        onReady,
        onEvent: (event) => void events.push(event),
      })
    await show(props('#000000', first))
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(await ref.current?.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    const term = open.mock.contexts[0] as xterm.Terminal
    await until(() => screen(term).at(-1) === '$ ', 'the prompt after the command')
    const before = screen(term)
    await show(props('#ffffff', second))
    expect(await ref.current?.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    const command = { type: 'command', command: 'hello', source: 'api', exitCode: 0, durationMs: expect.any(Number) }
    expect(first).toEqual([{ type: 'ready' }, command])
    expect(second).toEqual([command])
    expect(open).toHaveBeenCalledTimes(1)
    expect(term.options.theme).toMatchObject({ background: '#ffffff' })
    await until(() => screen(term).length === before.length + 2, 'the second prompt')
    expect(screen(term)).toEqual([...before.slice(0, -1), '$ hello', 'hi from mock', '$ '])
  })
})
