// @vitest-environment jsdom
import { flushSync, mount, unmount, type Component } from 'svelte'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { CONTROL_NAMES, OPTION_NAMES } from '../src/binding.js'
import { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import { createMockBackend } from '../src/mock/index.js'
import type { AIProvider, Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../src/types.js'
import ActionHarness from './fixtures/svelte/ActionHarness.svelte'
import AttachmentFromAction from './fixtures/svelte/AttachmentFromAction.svelte'
import ComponentHarness from './fixtures/svelte/ComponentHarness.svelte'
import RawBackend from './fixtures/svelte/RawBackend.svelte'
import { source, type Source } from './fixtures/svelte/reactive.svelte.js'
import StateBackend from './fixtures/svelte/StateBackend.svelte'
import StateThemeAction from './fixtures/svelte/StateThemeAction.svelte'
import StateThemeComponent from './fixtures/svelte/StateThemeComponent.svelte'

type WidgetSurface = Pick<RealDocsTerminal, 'mount' | 'dispose' | 'setOptions' | 'run' | 'insert' | 'focus' | 'clear'>
type LiveOptions = Parameters<RealDocsTerminal['setOptions']>[0]

const { FakeWidget, widgetMode } = vi.hoisted(() => {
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
  return { FakeWidget, widgetMode: { real: false } }
})

vi.mock('../src/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/index.js')>()
  function DocsTerminal(options: DocsTerminalOptions) {
    return widgetMode.real ? new actual.DocsTerminal(options) : new FakeWidget(options)
  }
  return { ...actual, DocsTerminal }
})

import { DocsTerminal, docsTerminal, type DocsTerminalExports, type DocsTerminalProps } from '../src/svelte/index.js'

interface Harness {
  instance(): DocsTerminal | undefined
}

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

let target: HTMLElement
const mounted: Array<Record<string, unknown>> = []

const render = <Exports extends object = object>(
  component: unknown,
  props: Record<string, unknown>,
  options: { events?: Record<string, (event: CustomEvent) => void> } = {},
): Exports => {
  const exports = mount(component as Component<Record<string, unknown>, Exports>, { target, props, ...options })
  flushSync()
  mounted.push(exports as Record<string, unknown>)
  return exports
}

const rendered = (initial: Record<string, unknown>) => {
  const props: Source<Record<string, unknown>> = source(initial)
  const harness = render<Harness>(ComponentHarness, { props })
  return {
    props,
    harness,
    terminal: () => harness.instance() as DocsTerminal,
    set(patch: Record<string, unknown>) {
      props.value = { ...props.value, ...patch }
      flushSync()
    },
    replace(next: Record<string, unknown>) {
      props.value = next
      flushSync()
    },
  }
}

const widget = (index = 0) => {
  const found = instances[index]
  if (!found) throw new Error(`no widget #${index}`)
  return found
}

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  process.on('unhandledRejection', onUnhandled)
  target = document.createElement('div')
  document.body.append(target)
})

afterEach(async () => {
  for (const exports of mounted.splice(0)) unmount(exports)
  target.remove()
  await settle()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
})

describe('DocsTerminal svelte component', () => {
  it('mounts one widget into its host div and hands it only the widget options', () => {
    render(DocsTerminal, {
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
      class: 'term',
    })
    expect(instances).toHaveLength(1)
    expect(widget().element).toBe(target.firstElementChild)
    expect(widget().options).toEqual({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
      onEvent: expect.any(Function),
    })
    expect(widget().calls).toEqual([])
  })

  it('mounts nothing without a backend and mounts once one arrives', () => {
    const view = rendered({ theme: 'dark' })
    expect(instances).toHaveLength(0)
    view.set({ locale: 'ru' })
    expect(instances).toHaveLength(0)
    view.set({ backend })
    expect(instances).toHaveLength(1)
    expect(widget().options).toMatchObject({ backend, theme: 'dark', locale: 'ru' })
    expect(widget().calls).toEqual([])
  })

  it('passes id, title, role, class, style, aria-* and data-* props to the host div', () => {
    render(DocsTerminal, {
      backend,
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term',
      style: 'height: 320px',
    })
    expect(attributes(target.firstElementChild)).toEqual({
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term',
      style: 'height: 320px;',
    })
    expect(widget().options).toEqual({ backend, onEvent: expect.any(Function) })
  })

  it('turns a class array or object into the class attribute of the host, as Svelte 5 does for an element', () => {
    render(DocsTerminal, { backend, class: ['a', { b: true, c: false }] })
    expect(attributes(target.firstElementChild)).toEqual({ class: 'a b' })
  })

  it('labels the terminal, not the host div, with aria-label', () => {
    const view = rendered({ backend, 'aria-label': 'Python terminal', 'aria-describedby': 'python-hint' })
    expect(attributes(target.firstElementChild)).toEqual({ 'aria-describedby': 'python-hint' })
    expect(widget().options.ariaLabel).toBe('Python terminal')
    view.set({ 'aria-label': 'Shell' })
    expect(attributes(target.firstElementChild)).toEqual({ 'aria-describedby': 'python-hint' })
    expect(instances).toHaveLength(1)
    expect(widget().calls).toStrictEqual([['setOptions', { ariaLabel: 'Shell' }]])
  })

  it('prefers the ariaLabel prop over aria-label when both are given', () => {
    render(DocsTerminal, { backend, ariaLabel: 'From prop', 'aria-label': 'From attribute' })
    expect(widget().options.ariaLabel).toBe('From prop')
    expect(attributes(target.firstElementChild)).toEqual({})
  })

  it('keeps the host attributes in step with the props', () => {
    const view = rendered({ backend, class: 'one', 'data-state': 'idle' })
    expect(attributes(target.firstElementChild)).toEqual({ class: 'one', 'data-state': 'idle' })
    view.set({ class: 'two', 'data-state': 'busy', id: 'late' })
    expect(attributes(target.firstElementChild)).toEqual({ class: 'two', 'data-state': 'busy', id: 'late' })
    expect(instances).toHaveLength(1)
    expect(widget().calls).toEqual([])
  })

  it('applies every live prop change through setOptions without remounting', () => {
    const view = rendered({ backend, theme: 'light', locale: 'en' })
    widget().finishMount()
    view.set({ theme: 'dark' })
    view.set({ locale: 'ru' })
    view.set({ ai })
    view.set({ pageContext: { title: 'Install' } })
    view.set({ fontFamily: 'Iosevka', fontSize: 16 })
    view.set({ ariaLabel: 'Shell', screenReaderMode: true })
    view.replace({ backend })
    expect(instances).toHaveLength(1)
    expect(widget().calls).toStrictEqual([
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

  it('calls nothing for a render that changes no option', () => {
    const view = rendered({ backend, theme: 'light', locale: 'en', ai, class: 'one' })
    view.set({ class: 'two' })
    view.replace({ backend, theme: 'light', locale: 'en', ai, class: 'three' })
    expect(widget().calls).toEqual([])
  })

  it('forwards prop changes that arrive while the widget is still mounting', async () => {
    const onReady = vi.fn()
    const view = rendered({ backend, theme: 'light', onReady })
    view.set({ theme: 'dark' })
    expect(widget().calls).toStrictEqual([['setOptions', { theme: 'dark' }]])
    widget().finishMount()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('keeps welcome a mount-time option', () => {
    const view = rendered({ backend, welcome: 'first welcome' })
    view.set({ welcome: 'second welcome' })
    expect(instances).toHaveLength(1)
    expect(widget().options.welcome).toBe('first welcome')
    expect(widget().calls).toEqual([])
  })

  it('compares theme and page context by value, so only real changes reach the widget', () => {
    const view = rendered({ backend, ai, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    view.replace({ backend, ai, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    expect(instances).toHaveLength(1)
    expect(widget().calls).toEqual([])
    view.replace({ backend, ai, theme: { background: '#ffffff' }, pageContext: { title: 'Install' } })
    expect(widget().calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('notices a theme and a page context in $state that are changed in place', () => {
    const state = render<{ paint(color: string): void; retitle(title: string): void }>(StateThemeComponent, { backend })
    expect(widget().calls).toEqual([])
    state.paint('#ffffff')
    flushSync()
    state.retitle('Usage')
    flushSync()
    state.paint('#ffffff')
    flushSync()
    expect(instances).toHaveLength(1)
    expect(widget().calls).toEqual([
      ['setOptions', { theme: { background: '#ffffff' } }],
      ['setOptions', { pageContext: { title: 'Usage' } }],
    ])
  })

  it('remounts with the latest props when the backend changes', async () => {
    const view = rendered({ backend, theme: 'light' })
    view.set({ backend: otherBackend, theme: 'dark' })
    await settle()
    expect(instances).toHaveLength(2)
    expect(widget(0).calls).toEqual([['dispose', undefined]])
    expect(widget(1).options).toMatchObject({ backend: otherBackend, theme: 'dark' })
    expect(widget(1).element).toBe(widget(0).element)
    expect(widget(1).calls).toEqual([])
    expect(unhandled).toEqual([])
  })

  it('sends later prop changes to the widget of a remount, measured against its mount options', async () => {
    const view = rendered({ backend, theme: 'light', locale: 'en' })
    view.set({ backend: otherBackend, theme: 'dark' })
    await settle()
    view.set({ theme: 'dark' })
    view.set({ theme: 'light', locale: 'ru' })
    expect(widget(1).calls).toStrictEqual([['setOptions', { theme: 'light', locale: 'ru' }]])
    expect(widget(0).calls).toEqual([['dispose', undefined]])
  })
})

describe('DocsTerminal svelte component instance', () => {
  it('reaches the instance with bind:this and reads the host element from it', () => {
    const view = rendered({ backend })
    expect(view.terminal().element).toBe(target.firstElementChild)
    expect(view.terminal().element).toBe(widget().element)
  })

  it('applies run, insert, clear and focus made right after mount(), before any effect ran, in order', async () => {
    const exports = mount(DocsTerminal as Component<Record<string, unknown>, DocsTerminalExports>, {
      target,
      props: { backend },
    })
    mounted.push(exports as unknown as Record<string, unknown>)
    expect(instances).toHaveLength(0)
    const report = exports.run('ls')
    exports.insert('git status')
    exports.focus()
    exports.clear()
    expect(instances).toHaveLength(0)
    flushSync()
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['clear', undefined],
    ])
    widget().finishMount()
    await settle()
    expect(widget().calls.at(-1)).toEqual(['focus', undefined])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('rejects a run made right after mount() with an AbortError when the component is destroyed first', async () => {
    const exports = mount(DocsTerminal as Component<Record<string, unknown>, DocsTerminalExports>, {
      target,
      props: {},
    })
    const waiting = exports.run('whoami')
    flushSync()
    unmount(exports)
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(unhandled).toEqual([])
  })

  it('leaves a run made right after mount() waiting when the component is destroyed before any effect ran, and builds no widget', async () => {
    const exports = mount(DocsTerminal as Component<Record<string, unknown>, DocsTerminalExports>, {
      target,
      props: { backend },
    })
    let outcome = 'pending'
    exports.run('whoami').then(
      () => (outcome = 'resolved'),
      () => (outcome = 'rejected'),
    )
    unmount(exports)
    await settle()
    await settle()
    expect(outcome).toBe('pending')
    expect(instances).toHaveLength(0)
    expect(unhandled).toEqual([])
  })

  it('exposes run, insert, focus and clear on the instance', async () => {
    const view = rendered({ backend })
    const report = view.terminal().run('ls')
    view.terminal().insert('git status')
    view.terminal().focus()
    view.terminal().clear()
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['focus', undefined],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('applies run, insert, clear and focus made before the terminal exists in order once it does', async () => {
    const view = rendered({})
    const report = view.terminal().run('ls')
    view.terminal().insert('git status')
    view.terminal().focus()
    view.terminal().clear()
    expect(instances).toHaveLength(0)
    view.set({ backend })
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    widget().finishMount()
    await settle()
    expect(widget().calls.at(-1)).toEqual(['focus', undefined])
  })

  it('rejects a run that is still waiting when the component is destroyed with an AbortError', async () => {
    const props = source<Record<string, unknown>>({})
    const harness = render<Harness>(ComponentHarness, { props })
    const waiting = (harness.instance() as DocsTerminal).run('whoami')
    unmount(mounted.pop() as object)
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(unhandled).toEqual([])
  })

  it('keeps the instance methods safe after the component is destroyed', async () => {
    const props = source<Record<string, unknown>>({ backend })
    const harness = render<Harness>(ComponentHarness, { props })
    const instance = harness.instance() as DocsTerminal
    unmount(mounted.pop() as object)
    await expect(instance.run('ls')).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    instance.insert('ls')
    instance.focus()
    instance.clear()
    expect(widget().calls).toEqual([['dispose', undefined]])
    await settle()
    expect(instance.element).toBeNull()
  })

  it('has the methods of the handle with the arities of the handle', () => {
    const view = rendered({ backend })
    const { run, insert, focus, clear } = view.terminal()
    expect([run.length, insert.length, focus.length, clear.length]).toEqual([1, 1, 0, 0])
  })
})

describe('DocsTerminal svelte component notifications', () => {
  it('calls onReady and onEvent once each with their payloads', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const onEvent = vi.fn()
    render(DocsTerminal, { backend, onReady, onError, onEvent })
    const command: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 3 }
    widget().emit({ type: 'ready' })
    widget().emit(command)
    widget().finishMount()
    await settle()
    expect(onReady.mock.calls).toEqual([[widget()]])
    expect(onEvent.mock.calls).toEqual([[{ type: 'ready' }], [command]])
    expect(onError).not.toHaveBeenCalled()
  })

  it('dispatches ready and event once each, with the payload as detail', async () => {
    const ready = vi.fn()
    const error = vi.fn()
    const event = vi.fn()
    render(DocsTerminal, { backend }, { events: { ready, error, event } })
    const command: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 3 }
    widget().emit(command)
    widget().finishMount()
    await settle()
    expect(ready.mock.calls.map(([received]) => [received.type, received.detail])).toEqual([['ready', widget()]])
    expect(event.mock.calls.map(([received]) => [received.type, received.detail])).toEqual([['event', command]])
    expect(error).not.toHaveBeenCalled()
  })

  it('dispatches error once with the reason of a failed mount as detail', async () => {
    const error = vi.fn()
    const ready = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(DocsTerminal, { backend }, { events: { error, ready } })
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    widget().failMount(failure)
    await settle()
    expect(error.mock.calls.map(([received]) => [received.type, received.detail])).toEqual([['error', failure]])
    expect(ready).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('calls both the callback prop and the listener when both are given, once each', async () => {
    const onReady = vi.fn()
    const ready = vi.fn()
    const onEvent = vi.fn()
    const event = vi.fn()
    render(DocsTerminal, { backend, onReady, onEvent }, { events: { ready, event } })
    widget().emit({ type: 'ready' })
    widget().finishMount()
    await settle()
    expect([onReady.mock.calls.length, ready.mock.calls.length, onEvent.mock.calls.length, event.mock.calls.length]).toEqual([
      1, 1, 1, 1,
    ])
  })

  it('calls the newest callback props, not the ones it was mounted with', async () => {
    const stale = vi.fn()
    const latest = vi.fn()
    const view = rendered({ backend, onReady: stale, onEvent: stale })
    view.set({ onReady: latest, onEvent: latest })
    expect(widget().calls).toEqual([])
    widget().emit({ type: 'ready' })
    widget().finishMount()
    await settle()
    expect(stale).not.toHaveBeenCalled()
    expect(latest.mock.calls).toEqual([[{ type: 'ready' }], [widget()]])
  })

  it('reports a failed mount to onError and leaves no unhandled rejection', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(DocsTerminal, { backend, onReady, onError })
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    widget().failMount(failure)
    await settle()
    expect(onError.mock.calls).toEqual([[failure]])
    expect(onReady).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount with console.error when no onError prop is given', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(DocsTerminal, { backend })
    const failure = new Error('environment failed to start')
    widget().failMount(failure)
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(unhandled).toEqual([])
  })

  it('does not log a failed mount when a listener of the error event cancels it', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const seen: Array<[boolean, boolean]> = []
    render(
      DocsTerminal,
      { backend },
      {
        events: {
          error: (event) => {
            seen.push([event.cancelable, event.defaultPrevented])
            event.preventDefault()
          },
        },
      },
    )
    widget().failMount(new Error('cannot connect to wss://sandbox.example/shell'))
    await settle()
    expect(seen).toEqual([[true, false]])
    expect(consoleError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount when the listener of the error event leaves it alone', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = vi.fn()
    render(DocsTerminal, { backend }, { events: { error } })
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    widget().failMount(failure)
    await settle()
    expect(error).toHaveBeenCalledTimes(1)
    expect(consoleError.mock.calls).toEqual([[failure]])
  })

  it('does not log a failed mount when onError is given, and still dispatches the event', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onError = vi.fn()
    const error = vi.fn()
    render(DocsTerminal, { backend, onError }, { events: { error } })
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    widget().failMount(failure)
    await settle()
    expect([onError.mock.calls, error.mock.calls.length, consoleError.mock.calls]).toEqual([[[failure]], 1, []])
  })

  it('does not report a mount that settles after the component was destroyed', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const ready = vi.fn()
    const error = vi.fn()
    render(DocsTerminal, { backend, onReady, onError }, { events: { ready, error } })
    widget().finishMount()
    unmount(mounted.pop() as object)
    await settle()
    expect([onReady.mock.calls, onError.mock.calls, ready.mock.calls, error.mock.calls]).toEqual([[], [], [], []])
  })

  it('logs an exception thrown by onReady instead of leaving an unhandled rejection', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bug = new Error('onReady bug')
    render(DocsTerminal, {
      backend,
      onReady: () => {
        throw bug
      },
    })
    widget().finishMount()
    await settle()
    await settle()
    expect(unhandled).toEqual([])
    expect(consoleError.mock.calls).toEqual([[bug]])
  })
})

describe('DocsTerminal svelte component teardown', () => {
  it('disposes the widget when the component is destroyed', () => {
    render(DocsTerminal, { backend })
    unmount(mounted.pop() as object)
    expect(widget().calls).toEqual([['dispose', undefined]])
    expect(target.firstElementChild).toBeNull()
  })

  it('disposes a widget that is still mounting without reporting its AbortError', async () => {
    const onError = vi.fn()
    const error = vi.fn()
    render(DocsTerminal, { backend, onError }, { events: { error } })
    unmount(mounted.pop() as object)
    await settle()
    expect(widget().calls).toEqual([['dispose', undefined]])
    expect([onError.mock.calls, error.mock.calls]).toEqual([[], []])
    expect(unhandled).toEqual([])
  })

  it('mounts a fresh widget when the component is mounted again', () => {
    render(DocsTerminal, { backend })
    unmount(mounted.pop() as object)
    render(DocsTerminal, { backend })
    expect(instances).toHaveLength(2)
    expect(widget(1).calls).toEqual([])
    expect(widget(1).element).toBe(target.firstElementChild)
  })
})

describe('docsTerminal action in a Svelte 5 page', () => {
  it('mounts a widget into the node and sends params changed in place by update', () => {
    const state = render<{ paint(color: string): void }>(StateThemeAction, { backend })
    expect(instances).toHaveLength(1)
    expect(widget().element).toBe(target.querySelector('#host'))
    state.paint('#ffffff')
    flushSync()
    expect(widget().calls).toEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('hands the handle to the callback and takes it back when the node goes away', () => {
    const handles: unknown[] = []
    const params = source({ backend, handle: (value: unknown) => void handles.push(value) } as Record<string, unknown>)
    render(ActionHarness, { params })
    expect(handles).toHaveLength(1)
    unmount(mounted.pop() as object)
    expect(handles).toEqual([handles[0], null])
  })

  it('works as an attachment through fromAction, and a theme change does not remount the terminal', () => {
    const state = render<{ paint(color: string): void; speak(locale: 'en' | 'ru'): void }>(AttachmentFromAction, { backend })
    expect(instances).toHaveLength(1)
    expect(widget().element).toBe(target.querySelector('#host'))
    state.paint('#ffffff')
    flushSync()
    state.speak('ru')
    flushSync()
    expect(instances).toHaveLength(1)
    expect(widget().calls).toEqual([
      ['setOptions', { theme: { background: '#ffffff' } }],
      ['setOptions', { locale: 'ru' }],
    ])
    unmount(mounted.pop() as object)
    expect(widget().calls.at(-1)).toEqual(['dispose', undefined])
  })
})

describe('DocsTerminal svelte component with the real widget', () => {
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
    widgetMode.real = false
    vi.unstubAllGlobals()
  })

  it('opens one terminal, runs a command through the instance and reports it', async () => {
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const onReady = vi.fn()
    const events: DocsTerminalEvent[] = []
    const view = rendered({ backend: mock, welcome: 'welcome', onReady, onEvent: (event: DocsTerminalEvent) => events.push(event) })
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(target.querySelectorAll('.xterm')).toHaveLength(1)
    expect(onReady.mock.calls[0]?.[0]).toBeInstanceOf(RealDocsTerminal)
    expect(await view.terminal().run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'command', command: 'hello', source: 'api', exitCode: 0, durationMs: expect.any(Number) },
    ])
  })

  it('renders without a backend, mounts once one arrives, and survives a backend whose dispose throws', async () => {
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
    const view = rendered({ onReady, onError })
    await sleep(20)
    expect([target.querySelectorAll('.xterm').length, onError.mock.calls]).toEqual([0, []])
    view.set({ backend: fragile })
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(target.querySelectorAll('.xterm')).toHaveLength(1)
    unmount(mounted.pop() as object)
    expect(target.innerHTML).toBe('')
    expect([onError.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[], [[failure]], []])
  })

  it('keeps the scrollback when the theme changes and mounts a new terminal when the backend changes', async () => {
    const first = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const second = createMockBackend({ script: {} })
    const onReady = vi.fn()
    const view = rendered({ backend: first, theme: 'light', onReady })
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    await view.terminal().run('hello')
    const terminal = target.querySelector('.xterm')
    view.set({ theme: 'dark' })
    await settle()
    expect(target.querySelector('.xterm')).toBe(terminal)
    expect(target.querySelectorAll('.xterm')).toHaveLength(1)
    view.set({ backend: second })
    await until(() => onReady.mock.calls.length === 2, 'the second onReady')
    expect(target.querySelector('.xterm')).not.toBe(terminal)
    expect(target.querySelectorAll('.xterm')).toHaveLength(1)
  })
})

describe('a backend held in $state', () => {
  const makeBackend = (): Backend => ({
    id: 'probe',
    prompt: '$ ',
    init: async () => {},
    run: async () => ({ output: '', exitCode: 0 }),
    dispose: () => {},
  })

  it('reaches the widget as a proxy, not as the object that was made', () => {
    const made: Backend[] = []
    const create = () => {
      const created = makeBackend()
      made.push(created)
      return created
    }
    render(StateBackend, { create })
    expect(instances).toHaveLength(1)
    expect(widget().options.backend).not.toBe(made[0])
    expect(widget().options.backend.id).toBe('probe')
  })

  it('reaches the widget as the object that was made when it is held in $state.raw', () => {
    const made: Backend[] = []
    const create = () => {
      const created = makeBackend()
      made.push(created)
      return created
    }
    render(RawBackend, { create })
    expect(instances).toHaveLength(1)
    expect(widget().options.backend).toBe(made[0])
  })

  it('keeps one widget while the theme changes in place, with $state and with $state.raw', () => {
    for (const fixture of [StateBackend, RawBackend]) {
      instances.length = 0
      const state = render<{ paint(color: string): void }>(fixture, { create: makeBackend })
      state.paint('#ffffff')
      flushSync()
      expect(instances).toHaveLength(1)
      expect(widget().calls).toEqual([['setOptions', { theme: { background: '#ffffff' } }]])
    }
  })

  it('remounts when the same object is assigned to a $state again, and not when it is assigned to a $state.raw', async () => {
    const made: Backend[] = []
    const create = () => {
      const created = makeBackend()
      made.push(created)
      return created
    }
    const proxied = render<{ replace(next?: Backend): void }>(StateBackend, { create })
    proxied.replace(made[0])
    flushSync()
    await settle()
    expect(instances).toHaveLength(2)
    instances.length = 0
    made.length = 0
    const raw = render<{ replace(next?: Backend): void }>(RawBackend, { create })
    raw.replace(made[0])
    flushSync()
    await settle()
    expect(instances).toHaveLength(1)
  })
})

describe('DocsTerminal svelte component against the lists of the core', () => {
  const sorted = (names: readonly string[]) => [...names].sort()

  it('has as props the options of the widget, the three callbacks and element, and as methods the controls of the core', () => {
    const exports = render<Record<string, unknown>>(DocsTerminal, { backend })
    const names = Object.keys(exports).filter((name) => !name.startsWith('$'))
    const methods = names.filter((name) => typeof exports[name] === 'function')
    const props = names.filter((name) => typeof exports[name] !== 'function')
    expect(sorted(methods)).toEqual(sorted(CONTROL_NAMES))
    expect(sorted(props)).toEqual(sorted([...OPTION_NAMES, 'onReady', 'onError', 'element']))
  })

  it('hands each of those props over to the widget or to the notifications', () => {
    const values = Object.fromEntries(OPTION_NAMES.filter((name) => name !== 'backend').map((name) => [name, undefined]))
    render(DocsTerminal, { backend, ...values })
    expect(Object.keys(widget().options).sort()).toEqual(sorted(OPTION_NAMES))
  })
})

describe('docsterm/svelte types', () => {
  it('lists the props and the instance members of the core and nothing else', () => {
    type Option = (typeof OPTION_NAMES)[number]
    type Control = (typeof CONTROL_NAMES)[number]
    type Own = Exclude<keyof DocsTerminalProps, `aria-${string}` | `data-${string}`>
    expectTypeOf<keyof DocsTerminalExports>().toEqualTypeOf<Control | 'element'>()
    expectTypeOf<Own>().toEqualTypeOf<Option | 'onReady' | 'onError' | 'id' | 'title' | 'role' | 'class' | 'style'>()
  })

  it('is assignable to the Component type of Svelte', () => {
    expectTypeOf(DocsTerminal).toExtend<Component<DocsTerminalProps, DocsTerminalExports>>()
    const asComponent: Component<DocsTerminalProps, DocsTerminalExports> = DocsTerminal
    expect(asComponent).toBe(DocsTerminal)
  })

  it('type-checks as the argument of mount() and gives the exports back', () => {
    const exports = mount(DocsTerminal, { target, props: { backend, theme: 'dark' } })
    mounted.push(exports as unknown as Record<string, unknown>)
    expectTypeOf(exports).toExtend<DocsTerminalExports>()
    flushSync()
    expect(widget().options).toMatchObject({ theme: 'dark' })
  })

  it('takes the props of the widget, host attributes and the callbacks', () => {
    expectTypeOf<DocsTerminalProps>().toExtend<{
      backend?: Backend
      theme?: DocsTerminalOptions['theme']
      onEvent?: (event: DocsTerminalEvent) => void
      id?: string | null
      'aria-label'?: string
      'data-state'?: string
    }>()
    expectTypeOf<DocsTerminalProps['onReady']>().toEqualTypeOf<((terminal: RealDocsTerminal) => void) | undefined>()
  })

  it('has the instance methods and a read-only element', () => {
    expectTypeOf<DocsTerminal['run']>().toEqualTypeOf<(text: string) => Promise<RunReport>>()
    expectTypeOf<DocsTerminal['insert']>().toEqualTypeOf<(text: string) => void>()
    expectTypeOf<DocsTerminal['focus']>().toEqualTypeOf<() => void>()
    expectTypeOf<DocsTerminal['clear']>().toEqualTypeOf<() => void>()
    expectTypeOf<DocsTerminal['element']>().toEqualTypeOf<HTMLElement | null>()
  })

  it('exports the action from the same module', () => {
    expect(typeof docsTerminal).toBe('function')
  })
})
