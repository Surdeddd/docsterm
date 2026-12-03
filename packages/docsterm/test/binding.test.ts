// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { DocsTerminal as RealDocsTerminal, DocsTerminalLiveOptions } from '../src/docs-terminal.js'
import type { AIProvider, Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../src/types.js'

type WidgetSurface = Pick<RealDocsTerminal, 'mount' | 'dispose' | 'setOptions' | 'run' | 'insert' | 'focus' | 'clear'>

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

    dispose(): void {
      this.calls.push(['dispose', undefined])
      this.settle?.reject(new DOMException('disposed', 'AbortError'))
    }

    setOptions(patch: DocsTerminalLiveOptions): void {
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

import {
  COMPARED_BY_VALUE,
  CONTROL_NAMES,
  createTerminalBinding,
  LIVE_OPTIONS,
  OPTION_NAMES,
  PROP_OPTION_NAMES,
  terminalHandle,
  type TerminalBinding,
  type TerminalHandle,
} from '../src/binding.js'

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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let host: HTMLElement
const bindings: TerminalBinding[] = []

const bind = (...args: Parameters<typeof createTerminalBinding>) => {
  const binding = createTerminalBinding(...args)
  bindings.push(binding)
  return binding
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
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(async () => {
  for (const binding of bindings.splice(0)) binding.detach()
  host.remove()
  await settle()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
})

describe('createTerminalBinding', () => {
  it('mounts one widget into the host on attach and hands it the options', () => {
    const binding = bind({ backend, theme: 'dark', welcome: 'hi' })
    expect([instances.length, binding.terminal, binding.element]).toEqual([0, null, null])
    binding.attach(host)
    expect(instances).toHaveLength(1)
    expect(widget().options).toEqual({ backend, theme: 'dark', welcome: 'hi' })
    expect([widget().element, binding.terminal, binding.element]).toEqual([host, widget(), host])
    expect(widget().calls).toEqual([])
  })

  it('waits for a late backend and mounts once update brings it', () => {
    const binding = bind({ theme: 'light' })
    binding.attach(host)
    expect([instances.length, binding.terminal, binding.element]).toEqual([0, null, host])
    binding.update({ theme: 'light' })
    expect(instances).toHaveLength(0)
    binding.update({ backend, theme: 'dark' })
    expect(instances).toHaveLength(1)
    expect(widget().options).toEqual({ backend, theme: 'dark' })
    expect(widget().calls).toEqual([])
  })

  it('remounts with the latest options when the backend object changes and reports nothing for the old widget', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const binding = bind({ backend, theme: 'light' }, { onReady, onError })
    binding.attach(host)
    binding.update({ backend, theme: 'light' })
    binding.update({ backend: otherBackend, theme: 'dark' })
    await settle()
    expect(instances).toHaveLength(2)
    expect(widget(0).calls).toEqual([['dispose', undefined]])
    expect([widget(1).options, widget(1).calls, binding.terminal]).toEqual([
      { backend: otherBackend, theme: 'dark' },
      [],
      widget(1),
    ])
    binding.update({ theme: 'dark' })
    expect([widget(1).calls, binding.terminal, instances.length]).toEqual([[['dispose', undefined]], null, 2])
    expect([onReady.mock.calls, onError.mock.calls, unhandled]).toEqual([[], [], []])
  })

  it('mounts a new widget when the backend that was removed comes back', () => {
    const binding = bind({ backend })
    binding.attach(host)
    binding.update({})
    expect([instances.length, binding.terminal]).toEqual([1, null])
    binding.update({ backend })
    expect(instances).toHaveLength(2)
    expect([widget(0).calls, widget(1).calls, binding.terminal]).toEqual([
      [['dispose', undefined]],
      [],
      widget(1),
    ])
  })

  it('keeps the live options of an update that comes while there is no widget and mounts with them', () => {
    const binding = bind({})
    binding.attach(host)
    expect(() => binding.update({ theme: 'dark', locale: 'ru' })).not.toThrow()
    expect(instances).toHaveLength(0)
    binding.update({ backend, theme: 'dark', locale: 'ru' })
    expect(instances).toHaveLength(1)
    expect([widget().options, widget().calls]).toEqual([{ backend, theme: 'dark', locale: 'ru' }, []])
  })

  it('sends only the changed live options to setOptions, theme and page context by value', () => {
    const binding = bind({ backend, theme: { background: '#000000' }, pageContext: { title: 'Install' }, locale: 'en' })
    binding.attach(host)
    binding.update({ backend, theme: { background: '#000000' }, pageContext: { title: 'Install' }, locale: 'en' })
    binding.update({ backend, theme: { background: '#ffffff' }, pageContext: { title: 'Install' }, locale: 'en' })
    binding.update({ backend, theme: { background: '#ffffff' }, pageContext: { title: 'Install' }, locale: 'ru', ai })
    binding.update({
      backend,
      theme: { background: '#ffffff' },
      pageContext: { title: 'Install' },
      locale: 'ru',
      ai,
      welcome: 'ignored after mount',
      fontFamily: 'Iosevka',
      fontSize: 16,
      ariaLabel: 'Shell',
      screenReaderMode: true,
    })
    binding.update({ backend })
    expect(widget().calls).toStrictEqual([
      ['setOptions', { theme: { background: '#ffffff' } }],
      ['setOptions', { locale: 'ru', ai }],
      ['setOptions', { fontFamily: 'Iosevka', fontSize: 16, ariaLabel: 'Shell', screenReaderMode: true }],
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
    expect(instances).toHaveLength(1)
  })

  it('compares the live options other than theme and page context by identity, a copy equal by value included', () => {
    const binding = bind({ backend, ai })
    binding.attach(host)
    const copy = { ...ai }
    binding.update({ backend, ai: copy })
    binding.update({ backend, ai: copy })
    expect(widget().calls).toStrictEqual([['setOptions', { ai: copy }]])
  })

  it('compares theme and page context with the key they had when applied, so a change made in place reaches the widget', () => {
    const theme = { background: '#000000' }
    const pageContext = { title: 'A' }
    const binding = bind({ backend, theme, pageContext })
    binding.attach(host)
    theme.background = '#ffffff'
    pageContext.title = 'B'
    binding.update({ backend, theme, pageContext })
    binding.update({ backend, theme, pageContext })
    const copy = { background: '#ffffff' }
    binding.update({ backend, theme: copy, pageContext: { title: 'B' } })
    copy.background = '#123456'
    binding.update({ backend, theme: copy, pageContext: { title: 'B' } })
    expect(widget().calls).toStrictEqual([
      ['setOptions', { theme: { background: '#ffffff' }, pageContext: { title: 'B' } }],
      ['setOptions', { theme: { background: '#123456' } }],
    ])
  })

  it('passes a new onEvent listener live and measures changes of a remount against its own mount options', () => {
    const first = vi.fn()
    const second = vi.fn()
    const binding = bind({ backend, onEvent: first, theme: 'light' })
    binding.attach(host)
    binding.update({ backend, onEvent: second, theme: 'light' })
    binding.update({ backend: otherBackend, onEvent: second, theme: 'dark' })
    binding.update({ backend: otherBackend, onEvent: second, theme: 'dark' })
    binding.update({ backend: otherBackend, onEvent: second, theme: 'light' })
    expect(widget(0).calls).toStrictEqual([['setOptions', { onEvent: second }], ['dispose', undefined]])
    expect(widget(1).calls).toStrictEqual([['setOptions', { theme: 'light' }]])
  })

  it('applies run, insert and clear made before the widget exists in their order once it does', async () => {
    const binding = bind({})
    const report = binding.run('ls')
    binding.insert('git status')
    binding.clear()
    binding.attach(host)
    const later = binding.run('pwd')
    expect(instances).toHaveLength(0)
    binding.update({ backend })
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['clear', undefined],
      ['run', 'pwd'],
    ])
    await expect(Promise.all([report, later])).resolves.toEqual([
      { exitCode: 0, output: 'fake ls' },
      { exitCode: 0, output: 'fake pwd' },
    ])
  })

  it('calls the widget at once when it exists, also before its mount settled', async () => {
    const binding = bind({ backend })
    binding.attach(host)
    const report = binding.run('ls')
    binding.insert('pwd')
    binding.focus()
    binding.clear()
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['insert', 'pwd'],
      ['focus', undefined],
      ['clear', undefined],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('focuses once the widget is ready when focus() came before it existed', async () => {
    const binding = bind({ backend })
    binding.focus()
    binding.attach(host)
    expect(widget().calls).toEqual([])
    widget().finishMount()
    await settle()
    expect(widget().calls).toEqual([['focus', undefined]])
  })

  it('applies a focus() made before the first mount once, not again to the widget of a later backend', async () => {
    const binding = bind({ backend })
    binding.focus()
    binding.attach(host)
    widget(0).finishMount()
    await settle()
    binding.update({ backend: otherBackend })
    widget(1).finishMount()
    await settle()
    expect([widget(0).calls, widget(1).calls]).toEqual([[['focus', undefined], ['dispose', undefined]], []])
  })

  it('applies a focus() made before the mount before it calls onReady', async () => {
    const seen: unknown[] = []
    const binding = bind({ backend }, { onReady: () => seen.push([...widget().calls]) })
    binding.focus()
    binding.attach(host)
    widget().finishMount()
    await settle()
    expect(seen).toEqual([[['focus', undefined]]])
  })

  it('disposes the widget of an earlier attach when attach comes again without a detach', () => {
    const binding = bind({ backend })
    const other = document.createElement('div')
    binding.attach(host)
    binding.attach(other)
    expect(instances).toHaveLength(2)
    expect([widget(0).calls, widget(1).calls, binding.terminal]).toEqual([[['dispose', undefined]], [], widget(1)])
    expect(binding.element).toBe(other)
  })

  it('rejects the caller of a waiting run when the widget rejects it', async () => {
    const failure = new Error('rejected by the widget')
    vi.spyOn(FakeWidget.prototype, 'run').mockRejectedValue(failure)
    const binding = bind({})
    const report = binding.run('ls').then(
      () => 'resolved',
      (error: unknown) => error,
    )
    binding.attach(host)
    binding.update({ backend })
    expect(await Promise.race([report, settle().then(() => 'still waiting')])).toBe(failure)
    expect(unhandled).toEqual([])
  })

  it('fails waiting calls one microtask after detach, and later calls at once', async () => {
    const binding = bind({})
    binding.attach(host)
    const waiting = binding.run('ls').then(
      () => 'resolved',
      (error: unknown) => error,
    )
    binding.insert('pwd')
    binding.focus()
    binding.detach()
    expect(binding.element).toBeNull()
    const failure = await waiting
    expect(failure).toBeInstanceOf(DOMException)
    expect([(failure as DOMException).name, (failure as DOMException).message]).toEqual([
      'AbortError',
      'DocsTerminal is not mounted',
    ])
    await expect(binding.run('later')).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    binding.insert('dropped')
    binding.focus()
    binding.clear()
    binding.update({ backend })
    expect(instances).toHaveLength(0)
    binding.attach(host)
    expect(widget().calls).toEqual([])
    widget().finishMount()
    await settle()
    expect(widget().calls).toEqual([])
    expect(unhandled).toEqual([])
  })

  it('keeps the waiting calls when attach comes again in the same tick', async () => {
    const binding = bind({})
    const report = binding.run('ls')
    binding.focus()
    binding.attach(host)
    binding.detach()
    binding.attach(host)
    binding.update({ backend })
    expect(widget().calls).toEqual([['run', 'ls']])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    widget().finishMount()
    await settle()
    expect(widget().calls).toEqual([
      ['run', 'ls'],
      ['focus', undefined],
    ])
  })

  it('disposes on detach, mounts a fresh widget on the next attach and reports only for the live one', async () => {
    const onReady = vi.fn()
    const binding = bind({ backend }, { onReady })
    binding.attach(host)
    binding.detach()
    binding.attach(host)
    expect(instances).toHaveLength(2)
    expect([widget(0).calls, widget(1).calls]).toEqual([[['dispose', undefined]], []])
    widget(1).finishMount()
    await settle()
    expect(onReady.mock.calls).toEqual([[widget(1)]])
    expect(unhandled).toEqual([])
  })

  it('logs a dispose() that throws instead of rethrowing it, on detach and on a backend change', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('dispose blew up')
    vi.spyOn(FakeWidget.prototype, 'dispose').mockImplementation(() => {
      throw failure
    })
    const binding = bind({ backend })
    binding.attach(host)
    expect(() => binding.update({ backend: otherBackend })).not.toThrow()
    expect(() => binding.detach()).not.toThrow()
    expect([instances.length, binding.terminal, consoleError.mock.calls]).toEqual([2, null, [[failure], [failure]]])
  })

  it('reports a mount that rejects to onError, or logs it without one', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('cannot connect to wss://sandbox.example/shell')
    const onError = vi.fn()
    const reported = bind({ backend }, { onError })
    reported.attach(host)
    widget(0).failMount(failure)
    const logged = bind({ backend })
    logged.attach(document.createElement('div'))
    widget(1).failMount(failure)
    await settle()
    expect([onError.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[[failure]], [[failure]], []])
  })

  it('calls the newest callbacks, keeps them when update brings none, and logs a callback that throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const stale = vi.fn()
    const bug = new Error('onReady bug')
    const latest = vi.fn(() => {
      throw bug
    })
    const binding = bind({ backend }, { onReady: stale })
    binding.attach(host)
    binding.update({ backend }, { onReady: latest })
    binding.update({ backend })
    widget().finishMount()
    await settle()
    expect([stale.mock.calls, latest.mock.calls, consoleError.mock.calls, unhandled]).toEqual([
      [],
      [[widget()]],
      [[bug]],
      [],
    ])
  })

  it('logs an onError that throws instead of rethrowing it', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const bug = new Error('onError bug')
    const binding = bind(
      { backend },
      {
        onError: () => {
          throw bug
        },
      },
    )
    binding.attach(host)
    widget().failMount(new Error('cannot connect'))
    await settle()
    expect([consoleError.mock.calls, unhandled]).toEqual([[[bug]], []])
  })

  it('calls onReady and onError without a this', async () => {
    const onReady = vi.fn()
    const onError = vi.fn()
    const ready = bind({ backend }, { onReady, onError })
    ready.attach(host)
    widget(0).finishMount()
    const failing = bind({ backend }, { onReady, onError })
    failing.attach(document.createElement('div'))
    widget(1).failMount(new Error('no connection'))
    await settle()
    expect([onReady.mock.calls.length, onReady.mock.contexts]).toEqual([1, [undefined]])
    expect([onError.mock.calls.length, onError.mock.contexts]).toEqual([1, [undefined]])
  })

  it('reports nothing for a widget detached before its mount settled', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onReady = vi.fn()
    const onError = vi.fn()
    const rejected = bind({ backend }, { onReady, onError })
    rejected.attach(host)
    rejected.detach()
    widget(0).finishMount()
    const resolved = bind({ backend }, { onReady, onError })
    resolved.attach(document.createElement('div'))
    widget(1).finishMount()
    resolved.detach()
    await settle()
    expect([widget(0).calls, widget(1).calls]).toEqual([[['dispose', undefined]], [['dispose', undefined]]])
    expect([onReady.mock.calls, onError.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[], [], [], []])
  })

  it('disposes a widget that was never mounted when a waiting call throws, lets the error out and keeps the calls behind it', async () => {
    const failure = new Error('insert blew up')
    const mount = vi.spyOn(FakeWidget.prototype, 'mount')
    const insert = vi.spyOn(FakeWidget.prototype, 'insert').mockImplementationOnce(() => {
      throw failure
    })
    const binding = bind({ backend })
    binding.clear()
    binding.insert('boom')
    const report = binding.run('after')
    binding.insert('tail')
    expect(() => binding.attach(host)).toThrow(failure)
    expect([instances.length, widget(0).calls, mount.mock.calls.length, binding.terminal]).toEqual([
      1,
      [
        ['clear', undefined],
        ['dispose', undefined],
      ],
      0,
      null,
    ])
    binding.update({ backend })
    expect(instances).toHaveLength(2)
    expect([widget(1).calls, mount.mock.calls.length, binding.terminal, insert.mock.calls]).toEqual([
      [
        ['run', 'after'],
        ['insert', 'tail'],
      ],
      1,
      widget(1),
      [['boom'], ['tail']],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake after' })
    expect(unhandled).toEqual([])
  })

  it('rejects the caller of a waiting run whose call throws while the widget is being created', async () => {
    const failure = new Error('run blew up')
    vi.spyOn(FakeWidget.prototype, 'run').mockImplementationOnce(() => {
      throw failure
    })
    const binding = bind({})
    const report = binding.run('ls').then(
      () => 'resolved',
      (error: unknown) => error,
    )
    binding.attach(host)
    expect(() => binding.update({ backend })).toThrow(failure)
    expect(await Promise.race([report, settle().then(() => 'still waiting')])).toBe(failure)
    expect([widget().calls, binding.terminal]).toEqual([[['dispose', undefined]], null])
  })

  it('disposes a widget whose mount() throws before it returns and lets the error out', () => {
    const failure = new Error('mount blew up')
    vi.spyOn(FakeWidget.prototype, 'mount').mockImplementationOnce(() => {
      throw failure
    })
    const binding = bind({ backend })
    expect(() => binding.attach(host)).toThrow(failure)
    expect([widget(0).calls, binding.terminal]).toEqual([[['dispose', undefined]], null])
    binding.update({ backend })
    expect([instances.length, widget(1).calls, binding.terminal]).toEqual([2, [], widget(1)])
  })

  it('reports the element of the widget once it has one, the host before that and null without a host', () => {
    vi.spyOn(FakeWidget.prototype, 'mount').mockImplementation(() => new Promise<void>(() => {}))
    const inner = document.createElement('div')
    const binding = bind({ backend })
    const handle = terminalHandle(binding)
    expect([binding.element, handle.element]).toEqual([null, null])
    binding.attach(host)
    expect(widget().element).toBeNull()
    expect(binding.element).toBe(host)
    expect(handle.element).toBe(host)
    widget().element = inner
    expect(binding.element).toBe(inner)
    expect(handle.element).toBe(inner)
    expect(inner).not.toBe(host)
    binding.detach()
    expect([binding.element, handle.element]).toEqual([null, null])
  })

  it('gives a handle with only the element and the control methods, all bound to the binding', async () => {
    const binding = bind({})
    const handle = terminalHandle(binding)
    expect(Object.keys(handle).sort()).toEqual(['clear', 'element', 'focus', 'insert', 'run'])
    const report = handle.run('ls')
    handle.insert('pwd')
    binding.attach(host)
    expect(handle.element).toBe(host)
    binding.update({ backend })
    expect([handle.element, widget().calls]).toEqual([
      host,
      [
        ['run', 'ls'],
        ['insert', 'pwd'],
      ],
    ])
    await expect(report).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('forwards to the widget exactly the parameters its methods declare, with the arity of those methods', async () => {
    const spies = {
      run: vi.spyOn(FakeWidget.prototype, 'run'),
      insert: vi.spyOn(FakeWidget.prototype, 'insert'),
      focus: vi.spyOn(FakeWidget.prototype, 'focus'),
      clear: vi.spyOn(FakeWidget.prototype, 'clear'),
    }
    type Loose = Record<'run' | 'insert' | 'focus' | 'clear', (...args: unknown[]) => unknown>
    const early = bind({})
    const earlyHandle = terminalHandle(early) as unknown as Loose
    void earlyHandle.insert('before', 'extra', 1)
    early.attach(host)
    early.update({ backend })
    const binding = bind({ backend })
    binding.attach(document.createElement('div'))
    const handle = terminalHandle(binding) as unknown as Loose
    await handle.run('a', 'extra', 1)
    handle.insert('b', 'extra', 1)
    handle.focus('event-ish', 1)
    handle.clear('extra')
    await (binding as unknown as Loose).run('c', 'extra', 1)
    ;(binding as unknown as Loose).insert('d', 'extra', 1)
    ;(binding as unknown as Loose).focus('event-ish', 1)
    ;(binding as unknown as Loose).clear('extra')
    expect(spies.run.mock.calls).toEqual([['a'], ['c']])
    expect(spies.insert.mock.calls).toEqual([['before'], ['b'], ['d']])
    expect(spies.focus.mock.calls).toEqual([[], []])
    expect(spies.clear.mock.calls).toEqual([[], []])
    const { DocsTerminal: Real } = await vi.importActual<typeof import('../src/docs-terminal.js')>(
      '../src/docs-terminal.js',
    )
    const arities = (target: Loose) => [target.run.length, target.insert.length, target.focus.length, target.clear.length]
    expect(arities(Real.prototype as unknown as Loose)).toEqual([1, 1, 0, 0])
    expect([arities(handle), arities(binding as unknown as Loose)]).toEqual([
      [1, 1, 0, 0],
      [1, 1, 0, 0],
    ])
  })

  it('derives the option, live option and control lists from the widget types', () => {
    expectTypeOf<(typeof LIVE_OPTIONS)[number]>().toEqualTypeOf<keyof DocsTerminalLiveOptions>()
    expectTypeOf<(typeof OPTION_NAMES)[number]>().toEqualTypeOf<keyof DocsTerminalOptions>()
    expectTypeOf<(typeof CONTROL_NAMES)[number] | 'element'>().toEqualTypeOf<keyof TerminalHandle>()
    expect([LIVE_OPTIONS.length, OPTION_NAMES.length, [...CONTROL_NAMES]]).toEqual([
      9,
      11,
      ['run', 'insert', 'focus', 'clear'],
    ])
  })

  it('shares the options compared by value and the options an adapter takes as props', () => {
    expectTypeOf<(typeof COMPARED_BY_VALUE)[number]>().toExtend<(typeof LIVE_OPTIONS)[number]>()
    expectTypeOf<(typeof PROP_OPTION_NAMES)[number]>().toEqualTypeOf<Exclude<keyof DocsTerminalOptions, 'onEvent'>>()
    expect([[...COMPARED_BY_VALUE], [...PROP_OPTION_NAMES]]).toEqual([
      ['theme', 'pageContext'],
      [
        'backend',
        'ai',
        'locale',
        'theme',
        'fontFamily',
        'fontSize',
        'pageContext',
        'welcome',
        'ariaLabel',
        'screenReaderMode',
      ],
    ])
  })
})

describe('the onEvent callback of a binding', () => {
  const ready: DocsTerminalEvent = { type: 'ready' }
  const emit = (index: number, event: DocsTerminalEvent = ready) => widget(index).options.onEvent?.(event)
  const order: string[] = []
  const listener = (name: string) =>
    vi.fn(() => {
      order.push(name)
    })

  beforeEach(() => {
    order.length = 0
  })

  it('gives every widget the same forwarding function that calls the newest options.onEvent and then the newest callback', () => {
    const optionsFirst = listener('options 1')
    const callbackFirst = listener('callback 1')
    const optionsSecond = listener('options 2')
    const callbackSecond = listener('callback 2')
    const binding = bind({ backend, onEvent: optionsFirst }, { onEvent: callbackFirst })
    binding.attach(host)
    const forward = widget(0).options.onEvent
    expect([typeof forward, forward === optionsFirst, forward === callbackFirst]).toEqual(['function', false, false])
    emit(0)
    binding.update({ backend, onEvent: optionsSecond }, { onEvent: callbackSecond })
    emit(0)
    binding.update({ backend: otherBackend, onEvent: optionsSecond }, { onEvent: callbackSecond })
    expect(widget(1).options.onEvent).toBe(forward)
    emit(1)
    expect(order).toEqual(['options 1', 'callback 1', 'options 2', 'callback 2', 'options 2', 'callback 2'])
    expect([optionsFirst.mock.calls, callbackFirst.mock.calls]).toEqual([[[ready]], [[ready]]])
    expect([optionsSecond.mock.calls, callbackSecond.mock.calls]).toEqual([
      [[ready], [ready]],
      [[ready], [ready]],
    ])
    expect([optionsFirst.mock.contexts, callbackFirst.mock.contexts]).toEqual([[undefined], [undefined]])
    expect([widget(0).calls, widget(1).calls]).toEqual([[['dispose', undefined]], []])
  })

  it('does not call setOptions when only options.onEvent or only the callback changes', () => {
    const binding = bind({ backend, onEvent: listener('options 1') }, { onEvent: listener('callback 1') })
    binding.attach(host)
    binding.update({ backend, onEvent: listener('options 2') })
    binding.update({ backend, onEvent: listener('options 2') }, { onEvent: listener('callback 2') })
    binding.update({ backend }, { onEvent: listener('callback 3') })
    binding.update({ backend, onEvent: undefined }, { onEvent: undefined })
    expect(widget().calls).toEqual([])
    emit(0)
    expect(order).toEqual([])
  })

  it('mounts with the forwarding function when the callback is there before the options.onEvent and calls it alone', () => {
    const callback = listener('callback')
    const binding = bind({ backend }, { onEvent: callback })
    binding.attach(host)
    emit(0)
    binding.update({ backend, onEvent: listener('options') })
    emit(0)
    expect(order).toEqual(['callback', 'options', 'callback'])
    expect(widget().calls).toEqual([])
  })

  it('hands options.onEvent to the widget as it is while no callback was ever given', () => {
    const first = listener('first')
    const second = listener('second')
    const binding = bind({ backend, onEvent: first }, { onReady: () => {} })
    binding.attach(host)
    expect(widget().options.onEvent).toBe(first)
    binding.update({ backend, onEvent: second }, { onEvent: undefined })
    binding.update({ backend, onEvent: second }, { onReady: () => {} })
    expect(widget().calls).toStrictEqual([['setOptions', { onEvent: second }]])
    binding.update({ backend: otherBackend, onEvent: second })
    expect(widget(1).options.onEvent).toBe(second)
  })

  it('switches a widget to the forwarding function once, when a callback appears in a later update', () => {
    const first = listener('options 1')
    const second = listener('options 2')
    const callback = listener('callback')
    const binding = bind({ backend, onEvent: first })
    binding.attach(host)
    binding.update({ backend, onEvent: first }, { onEvent: callback })
    expect(widget().calls).toHaveLength(1)
    const [method, sent] = widget().calls[0] ?? []
    const patch = (sent ?? {}) as { onEvent?: unknown }
    const { onEvent: forward } = patch
    expect([method, Object.keys(patch), typeof forward, forward === first, forward === callback]).toEqual([
      'setOptions',
      ['onEvent'],
      'function',
      false,
      false,
    ])
    binding.update({ backend, onEvent: second }, { onEvent: callback })
    binding.update({ backend, onEvent: first })
    expect(widget().calls).toHaveLength(1)
    ;(forward as (event: DocsTerminalEvent) => void)(ready)
    expect(order).toEqual(['options 1', 'callback'])
    binding.update({ backend: otherBackend, onEvent: second })
    expect(widget(1).options.onEvent).toBe(forward)
  })

  it('keeps the forwarding function without a setOptions when the callback disappears and when it returns', () => {
    const options = listener('options')
    const callback = listener('callback')
    const again = listener('again')
    const binding = bind({ backend, onEvent: options }, { onEvent: callback })
    binding.attach(host)
    const forward = widget().options.onEvent
    binding.update({ backend, onEvent: options }, { onReady: () => {} })
    emit(0)
    binding.update({ backend, onEvent: options }, { onEvent: again })
    emit(0)
    expect(order).toEqual(['options', 'options', 'again'])
    expect(widget().calls).toEqual([])
    binding.update({ backend: otherBackend, onEvent: options }, { onReady: () => {} })
    expect(widget(1).options.onEvent).toBe(forward)
  })

  it('mounts with the forwarding function when the callback comes before the widget exists', () => {
    const callback = listener('callback')
    const binding = bind({})
    binding.attach(host)
    binding.update({ backend, onEvent: listener('options') }, { onEvent: callback })
    expect(instances).toHaveLength(1)
    emit(0)
    expect(order).toEqual(['options', 'callback'])
    expect(widget().calls).toEqual([])
  })

  it('logs a listener that throws and still calls the other one', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const optionsBug = new Error('options.onEvent bug')
    const callbackBug = new Error('callback bug')
    const callback = listener('callback')
    const binding = bind(
      {
        backend,
        onEvent: () => {
          throw optionsBug
        },
      },
      { onEvent: callback },
    )
    binding.attach(host)
    expect(() => emit(0)).not.toThrow()
    binding.update(
      { backend, onEvent: listener('options') },
      {
        onEvent: () => {
          throw callbackBug
        },
      },
    )
    expect(() => emit(0)).not.toThrow()
    expect([order, consoleError.mock.calls]).toEqual([
      ['callback', 'options'],
      [[optionsBug], [callbackBug]],
    ])
  })
})
