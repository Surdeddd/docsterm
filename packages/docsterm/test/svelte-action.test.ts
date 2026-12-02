// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { Action } from 'svelte/action'
import { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import { createMockBackend } from '../src/mock/index.js'
import type { TerminalHandle } from '../src/binding.js'
import type { AIProvider, Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../src/types.js'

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

import {
  docsTerminal,
  type DocsTerminalActionParams,
  type DocsTerminalActionReturn,
  type DocsTerminalHandle,
} from '../src/svelte/action.js'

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

let node: HTMLElement
const running: DocsTerminalActionReturn[] = []

const start = (params: DocsTerminalActionParams, target: HTMLElement = node) => {
  const action = docsTerminal(target, params)
  running.push(action)
  return action
}

const widget = (index = 0) => {
  const found = instances[index]
  if (!found) throw new Error(`no widget #${index}`)
  return found
}

const received = () => {
  const handles: Array<DocsTerminalHandle | null> = []
  return { handles, receive: (handle: DocsTerminalHandle | null) => void handles.push(handle) }
}

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  process.on('unhandledRejection', onUnhandled)
  node = document.createElement('div')
  document.body.append(node)
})

afterEach(async () => {
  for (const action of running.splice(0)) action.destroy()
  node.remove()
  await settle()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
})

describe('docsTerminal action', () => {
  it('mounts one widget into its node and hands it only the widget options', () => {
    start({ backend, theme: 'dark', locale: 'ru', welcome: 'hello', ariaLabel: 'Python terminal' })
    expect(instances).toHaveLength(1)
    expect(widget().element).toBe(node)
    expect(widget().options).toEqual({
      backend,
      theme: 'dark',
      locale: 'ru',
      welcome: 'hello',
      ariaLabel: 'Python terminal',
    })
    expect(Object.keys(widget().options)).toEqual(['backend', 'theme', 'locale', 'welcome', 'ariaLabel'])
    expect(widget().calls).toEqual([])
  })

  it('does not hand the widget the notification or handle callbacks', () => {
    start({ backend, onReady: () => {}, onError: () => {}, onEvent: () => {}, handle: () => {} })
    expect(Object.keys(widget().options).sort()).toEqual(['backend', 'onEvent'])
  })

  it('mounts nothing without a backend and mounts when one arrives through update', () => {
    const action = start({ theme: 'dark' })
    expect(instances).toHaveLength(0)
    action.update({ theme: 'dark', locale: 'ru' })
    expect(instances).toHaveLength(0)
    action.update({ backend, theme: 'dark', locale: 'ru' })
    expect(instances).toHaveLength(1)
    expect(widget().element).toBe(node)
    expect(widget().options).toMatchObject({ backend, theme: 'dark', locale: 'ru' })
    expect(widget().calls).toEqual([])
  })

  it('disposes the widget and mounts a new one with the newest options when the backend object changes', async () => {
    const action = start({ backend, theme: 'light' })
    action.update({ backend: otherBackend, theme: 'dark' })
    await settle()
    expect(instances).toHaveLength(2)
    expect(widget(0).calls).toEqual([['dispose', undefined]])
    expect(widget(1).options).toMatchObject({ backend: otherBackend, theme: 'dark' })
    expect(widget(1).element).toBe(node)
    expect(widget(1).calls).toEqual([])
    expect(unhandled).toEqual([])
  })

  it('keeps one widget when update brings the same backend again', () => {
    const action = start({ backend })
    action.update({ backend })
    action.update({ backend })
    expect(instances).toHaveLength(1)
    expect(widget().calls).toEqual([])
  })

  it('sends only the changed live options to setOptions and nothing for an unchanged update', () => {
    const action = start({ backend, theme: 'light', locale: 'en' })
    widget().finishMount()
    action.update({ backend, theme: 'light', locale: 'en' })
    expect(widget().calls).toEqual([])
    action.update({ backend, theme: 'dark', locale: 'en' })
    action.update({ backend, theme: 'dark', locale: 'ru', ai })
    action.update({ backend, theme: 'dark', locale: 'ru', ai, fontFamily: 'Iosevka', fontSize: 16 })
    action.update({ backend, theme: 'dark', locale: 'ru', ai, fontFamily: 'Iosevka', fontSize: 16, ariaLabel: 'Shell', screenReaderMode: true })
    expect(instances).toHaveLength(1)
    expect(widget().calls).toStrictEqual([
      ['setOptions', { theme: 'dark' }],
      ['setOptions', { locale: 'ru', ai }],
      ['setOptions', { fontFamily: 'Iosevka', fontSize: 16 }],
      ['setOptions', { ariaLabel: 'Shell', screenReaderMode: true }],
    ])
  })

  it('treats an option that is left out as undefined', () => {
    const action = start({ backend, theme: 'dark', fontSize: 14 })
    action.update({ backend })
    expect(widget().calls).toStrictEqual([['setOptions', { theme: undefined, fontSize: undefined }]])
  })

  it('keeps welcome a mount-time option', () => {
    const action = start({ backend, welcome: 'first welcome' })
    action.update({ backend, welcome: 'second welcome' })
    expect(instances).toHaveLength(1)
    expect(widget().options.welcome).toBe('first welcome')
    expect(widget().calls).toEqual([])
  })

  it('compares theme and page context by value, so only real changes reach the widget', () => {
    const action = start({ backend, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    action.update({ backend, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    expect(widget().calls).toEqual([])
    action.update({ backend, theme: { background: '#ffffff' }, pageContext: { title: 'Install' } })
    expect(widget().calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('notices a theme and a page context that were changed in place', () => {
    const theme = { background: '#000000' }
    const pageContext = { title: 'Install' }
    const params = { backend, theme, pageContext }
    const action = start(params)
    action.update(params)
    expect(widget().calls).toEqual([])
    theme.background = '#ffffff'
    action.update(params)
    pageContext.title = 'Usage'
    action.update(params)
    action.update(params)
    expect(widget().calls).toStrictEqual([
      ['setOptions', { theme: { background: '#ffffff' } }],
      ['setOptions', { pageContext: { title: 'Usage' } }],
    ])
  })

  it('sends later changes to the widget of a remount, measured against its mount options', async () => {
    const action = start({ backend, theme: 'light', locale: 'en' })
    action.update({ backend: otherBackend, theme: 'dark', locale: 'en' })
    await settle()
    action.update({ backend: otherBackend, theme: 'dark', locale: 'en' })
    action.update({ backend: otherBackend, theme: 'light', locale: 'ru' })
    expect(widget(1).calls).toStrictEqual([['setOptions', { theme: 'light', locale: 'ru' }]])
    expect(widget(0).calls).toEqual([['dispose', undefined]])
  })
})

describe('docsTerminal action handle', () => {
  it('gives the handle once, after the node is attached, and takes it back with null on destroy', () => {
    const { handles, receive } = received()
    const action = start({ backend, handle: receive })
    expect(handles).toHaveLength(1)
    const handle = handles[0]
    expect(handle?.element).toBe(node)
    action.destroy()
    expect(handles).toEqual([handle, null])
    expect(handle?.element).toBeNull()
  })

  it('gives the handle even when no backend has arrived, and the element is the node', () => {
    const { handles, receive } = received()
    start({ handle: receive })
    expect(handles).toHaveLength(1)
    expect(handles[0]?.element).toBe(node)
  })

  it('calls a handle callback that update brings, once, and not one that stays', () => {
    const first = received()
    const second = received()
    const action = start({ backend, handle: first.receive })
    action.update({ backend, handle: first.receive })
    expect(first.handles).toHaveLength(1)
    action.update({ backend, handle: second.receive })
    expect(second.handles).toEqual([first.handles[0]])
    action.update({ backend, handle: second.receive })
    expect(second.handles).toHaveLength(1)
    action.update({ backend })
    action.destroy()
    expect(first.handles).toEqual([first.handles[0]])
    expect(second.handles).toEqual([first.handles[0]])
  })

  it('takes the handle back from the newest callback on destroy', () => {
    const first = received()
    const second = received()
    const action = start({ backend, handle: first.receive })
    action.update({ backend, handle: second.receive })
    action.destroy()
    expect(first.handles).toHaveLength(1)
    expect(second.handles).toHaveLength(2)
    expect(second.handles[1]).toBeNull()
  })

  it('runs, inserts, focuses and clears through the widget', async () => {
    const { handles, receive } = received()
    start({ backend, handle: receive })
    const handle = handles[0] as DocsTerminalHandle
    const report = handle.run('ls')
    handle.insert('git status')
    handle.focus()
    handle.clear()
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['focus', undefined],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('applies run, insert, clear and focus made before the terminal exists in order once it does', async () => {
    const { handles, receive } = received()
    const action = start({ handle: receive })
    const handle = handles[0] as DocsTerminalHandle
    const report = handle.run('ls')
    handle.insert('git status')
    handle.focus()
    handle.clear()
    action.update({ backend, handle: receive })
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

  it('rejects a run that is still waiting when the node goes away with an AbortError', async () => {
    const { handles, receive } = received()
    const action = start({ handle: receive })
    const waiting = (handles[0] as DocsTerminalHandle).run('whoami')
    action.destroy()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(unhandled).toEqual([])
  })

  it('keeps the handle safe after destroy', async () => {
    const { handles, receive } = received()
    const action = start({ backend, handle: receive })
    const handle = handles[0] as DocsTerminalHandle
    action.destroy()
    await expect(handle.run('ls')).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    handle.insert('ls')
    handle.focus()
    handle.clear()
    expect(widget().calls).toEqual([['dispose', undefined]])
  })

  it('forwards exactly the declared parameters', () => {
    const { handles, receive } = received()
    start({ backend, handle: receive })
    const handle = handles[0] as DocsTerminalHandle
    expect([handle.run.length, handle.insert.length, handle.focus.length, handle.clear.length]).toEqual([1, 1, 0, 0])
  })
})

describe('docsTerminal action notifications', () => {
  it('calls onReady once with the widget when the mount resolves', async () => {
    const onReady = vi.fn()
    start({ backend, onReady })
    expect(onReady).not.toHaveBeenCalled()
    widget().finishMount()
    await settle()
    expect(onReady).toHaveBeenCalledTimes(1)
    expect(onReady.mock.calls[0]?.[0]).toBe(widget())
    expect(onReady.mock.contexts).toEqual([undefined])
  })

  it('calls the newest onReady and onError, not the ones it was started with', async () => {
    const staleReady = vi.fn()
    const staleError = vi.fn()
    const latestReady = vi.fn()
    const latestError = vi.fn()
    const action = start({ backend, onReady: staleReady, onError: staleError })
    action.update({ backend, onReady: latestReady, onError: latestError })
    widget().finishMount()
    await settle()
    expect([staleReady.mock.calls, staleError.mock.calls, latestReady.mock.calls.length, latestError.mock.calls]).toEqual([
      [],
      [],
      1,
      [],
    ])
  })

  it('reports a failed mount to onError once and leaves no unhandled rejection', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    start({ backend, onReady, onError })
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    widget().failMount(failure)
    await settle()
    expect(onError.mock.calls).toEqual([[failure]])
    expect(onReady).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount with console.error when no onError is given', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    start({ backend })
    const failure = new Error('environment failed to start')
    widget().failMount(failure)
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
    expect(unhandled).toEqual([])
  })

  it('does not report a mount that settles after the node went away', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const action = start({ backend, onReady, onError })
    widget().finishMount()
    action.destroy()
    await settle()
    expect([onReady.mock.calls, onError.mock.calls]).toEqual([[], []])
  })

  it('calls onEvent once for each event with its payload', () => {
    const onEvent = vi.fn()
    start({ backend, onEvent })
    const ready: DocsTerminalEvent = { type: 'ready' }
    const command: DocsTerminalEvent = { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 3 }
    widget().emit(ready)
    widget().emit(command)
    expect(onEvent.mock.calls).toEqual([[ready], [command]])
    expect(widget().calls).toEqual([])
  })

  it('calls the newest onEvent without touching the widget', () => {
    const first = vi.fn()
    const second = vi.fn()
    const action = start({ backend, onEvent: first })
    action.update({ backend, onEvent: second })
    widget().emit({ type: 'ready' })
    expect([first.mock.calls, second.mock.calls]).toEqual([[], [[{ type: 'ready' }]]])
    expect(widget().calls).toEqual([])
  })

  it('hears an onEvent that appears after the start', () => {
    const onEvent = vi.fn()
    const action = start({ backend })
    action.update({ backend, onEvent })
    expect(widget().calls).toEqual([['setOptions', { onEvent: expect.any(Function) }]])
    const [, patch] = widget().calls[0] as [string, LiveOptions]
    patch.onEvent?.({ type: 'ready' })
    expect(onEvent.mock.calls).toEqual([[{ type: 'ready' }]])
  })
})

describe('docsTerminal action teardown', () => {
  it('disposes the widget on destroy', () => {
    const action = start({ backend })
    action.destroy()
    expect(widget().calls).toEqual([['dispose', undefined]])
  })

  it('disposes a widget that is still mounting without reporting its AbortError', async () => {
    const onError = vi.fn()
    const action = start({ backend, onError })
    action.destroy()
    await settle()
    expect(widget().calls).toEqual([['dispose', undefined]])
    expect(onError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('mounts a new widget when the same node is used by a new action after destroy', () => {
    const first = start({ backend })
    first.destroy()
    start({ backend })
    expect(instances).toHaveLength(2)
    expect(widget(1).element).toBe(node)
  })
})

describe('docsTerminal action with the real widget', () => {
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

  it('opens one terminal, runs a command through the handle and reports it', async () => {
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const events: DocsTerminalEvent[] = []
    const { handles, receive } = received()
    const onReady = vi.fn()
    start({ backend: mock, welcome: 'welcome', onReady, onEvent: (event) => events.push(event), handle: receive })
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(node.querySelectorAll('.xterm')).toHaveLength(1)
    expect(onReady.mock.calls[0]?.[0]).toBeInstanceOf(RealDocsTerminal)
    expect(await handles[0]?.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    expect(events).toEqual([
      { type: 'ready' },
      { type: 'command', command: 'hello', source: 'api', exitCode: 0, durationMs: expect.any(Number) },
    ])
  })

  it('survives a backend whose dispose throws', async () => {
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
    const action = start({ backend: fragile, onReady, onError })
    await until(() => onReady.mock.calls.length > 0, 'onReady')
    expect(() => action.destroy()).not.toThrow()
    expect(node.querySelectorAll('.xterm')).toHaveLength(0)
    expect([onError.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[], [[failure]], []])
  })
})

describe('docsTerminal action types', () => {
  it('declares a handle equal to the one of the core', () => {
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<TerminalHandle>()
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<{
      readonly element: HTMLElement | null
      run(text: string): Promise<RunReport>
      insert(text: string): void
      focus(): void
      clear(): void
    }>()
  })

  it('is usable as a Svelte action', () => {
    expectTypeOf(docsTerminal).toExtend<Action<HTMLElement, DocsTerminalActionParams>>()
  })

  it('takes every option of the widget as optional and the three notifications and the handle callback', () => {
    expectTypeOf<DocsTerminalActionParams>().toExtend<Partial<Omit<DocsTerminalOptions, 'onEvent'>>>()
    expectTypeOf<Required<DocsTerminalActionParams>['onEvent']>().toEqualTypeOf<(event: DocsTerminalEvent) => void>()
    expectTypeOf<Required<DocsTerminalActionParams>['onError']>().toEqualTypeOf<(error: unknown) => void>()
    expectTypeOf<Required<DocsTerminalActionParams>['onReady']>().toEqualTypeOf<(terminal: RealDocsTerminal) => void>()
    expectTypeOf<Required<DocsTerminalActionParams>['handle']>().toEqualTypeOf<
      (handle: DocsTerminalHandle | null) => void
    >()
  })
})
