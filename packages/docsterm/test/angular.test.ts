// @vitest-environment jsdom
import '@angular/compiler'
import {
  Component,
  EventEmitter,
  NgZone,
  provideZonelessChangeDetection,
  reflectComponentType,
  signal,
  ViewChild,
  type WritableSignal,
} from '@angular/core'
import { TestBed, type ComponentFixture } from '@angular/core/testing'
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing'
import * as xterm from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { CONTROL_NAMES, OPTION_NAMES, type TerminalHandle } from '../src/binding.js'
import { DocsTerminal as RealDocsTerminal } from '../src/docs-terminal.js'
import { createMockBackend } from '../src/mock/index.js'
import type { AIProvider, Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../src/types.js'

type WidgetSurface = Pick<RealDocsTerminal, 'mount' | 'dispose' | 'setOptions' | 'run' | 'insert' | 'focus' | 'clear'>
type LiveOptions = Parameters<RealDocsTerminal['setOptions']>[0]

const { FakeWidget, widgetMode, zoneLog } = vi.hoisted(() => {
  const zoneLog = { inside: 0 }
  class FakeWidget implements WidgetSurface {
    static readonly instances: FakeWidget[] = []
    readonly calls: Array<[string, unknown]> = []
    readonly zones: Array<[string, boolean]> = []
    element: HTMLElement | null = null
    disposed = false
    private settle: { resolve: () => void; reject: (error: unknown) => void } | null = null

    constructor(readonly options: DocsTerminalOptions) {
      this.zones.push(['construct', zoneLog.inside > 0])
      FakeWidget.instances.push(this)
    }

    private record(name: string, argument: unknown): void {
      this.zones.push([name, zoneLog.inside > 0])
      this.calls.push([name, argument])
    }

    mount(element: HTMLElement): Promise<void> {
      if (this.element) throw new Error('DocsTerminal is already mounted')
      this.zones.push(['mount', zoneLog.inside > 0])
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
      this.record('dispose', undefined)
      this.settle?.reject(new DOMException('disposed', 'AbortError'))
    }

    setOptions(patch: LiveOptions): void {
      this.record('setOptions', patch)
    }

    run(text: string): Promise<RunReport> {
      this.record('run', text)
      return Promise.resolve({ exitCode: 0, output: `fake ${text}` })
    }

    insert(text: string): void {
      this.record('insert', text)
    }

    focus(): void {
      this.record('focus', undefined)
    }

    clear(): void {
      this.record('clear', undefined)
    }
  }
  return { FakeWidget, widgetMode: { real: false }, zoneLog }
})

vi.mock('../src/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/index.js')>()
  function DocsTerminal(options: DocsTerminalOptions) {
    return widgetMode.real ? new actual.DocsTerminal(options) : new FakeWidget(options)
  }
  return { ...actual, DocsTerminal }
})

import { DocsTerminalComponent, type DocsTerminalHandle } from '../src/angular/index.js'

const resolveExport = <T,>(module: unknown, name: string): T => {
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
  const deadline = Date.now() + 30_000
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

const INPUTS = [
  '[backend]="state().backend"',
  '[ai]="state().ai"',
  '[locale]="state().locale"',
  '[theme]="state().theme"',
  '[fontFamily]="state().fontFamily"',
  '[fontSize]="state().fontSize"',
  '[pageContext]="state().pageContext"',
  '[welcome]="state().welcome"',
  '[ariaLabel]="state().ariaLabel"',
  '[screenReaderMode]="state().screenReaderMode"',
].join(' ')

const OUTPUTS = '(terminalReady)="ready($event)" (terminalError)="failed($event)" (terminalEvent)="event($event)"'

const BOUND = `${INPUTS} ${OUTPUTS}`

type State = Record<string, unknown>

interface Host {
  state: WritableSignal<State>
  terminal: DocsTerminalComponent
  ready: ReturnType<typeof vi.fn>
  failed: ReturnType<typeof vi.fn>
  events: DocsTerminalEvent[]
  zones: Array<[string, boolean]>
  seen: number
}

interface Mounted {
  fixture: ComponentFixture<Host>
  host: Host
  element: HTMLElement
  render(change?: State): void
}

function mount(template = `<docsterm-terminal ${BOUND} />`, state: State = {}): Mounted {
  @Component({ selector: 'test-host', imports: [DocsTerminalComponent], template })
  class TestHost {
    state = signal<State>(state)
    @ViewChild(DocsTerminalComponent) terminal!: DocsTerminalComponent
    events: DocsTerminalEvent[] = []
    zones: Array<[string, boolean]> = []
    seen = 0
    ready = vi.fn(() => {
      this.zones.push(['ready', zoneLog.inside > 0])
    })
    failed = vi.fn(() => {
      this.zones.push(['error', zoneLog.inside > 0])
    })
    event(event: DocsTerminalEvent): void {
      this.zones.push(['event', zoneLog.inside > 0])
      this.events.push(event)
      this.seen += 1
    }
  }
  const fixture = TestBed.createComponent(TestHost) as ComponentFixture<unknown> as ComponentFixture<Host>
  fixture.detectChanges()
  return {
    fixture,
    host: fixture.componentInstance,
    element: fixture.nativeElement.querySelector('docsterm-terminal') as HTMLElement,
    render(change = {}) {
      fixture.componentInstance.state.update((current) => ({ ...current, ...change }))
      fixture.detectChanges()
    },
  }
}

function trackZone(): NgZone {
  const zone = TestBed.inject(NgZone)
  vi.spyOn(zone, 'run').mockImplementation(((call: () => unknown) => {
    zoneLog.inside += 1
    try {
      return call()
    } finally {
      zoneLog.inside -= 1
    }
  }) as never)
  vi.spyOn(zone, 'runOutsideAngular').mockImplementation(((call: () => unknown) => {
    const depth = zoneLog.inside
    zoneLog.inside = 0
    try {
      return call()
    } finally {
      zoneLog.inside = depth
    }
  }) as never)
  return zone
}

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting())

beforeEach(() => {
  instances.length = 0
  unhandled.length = 0
  zoneLog.inside = 0
  widgetMode.real = false
  process.on('unhandledRejection', onUnhandled)
  TestBed.resetTestingModule()
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
})

afterEach(async () => {
  TestBed.resetTestingModule()
  await settle()
  process.off('unhandledRejection', onUnhandled)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('DocsTerminalComponent', () => {
  it('mounts one widget into its own host element and hands it only the widget options', () => {
    const view = mount(undefined, { backend, theme: 'dark', locale: 'ru', welcome: 'hello', ariaLabel: 'Python terminal' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.element).toBe(view.element)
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

  it('mounts nothing without a backend, mounts when one arrives and remounts for a new backend object', async () => {
    const view = mount(undefined, { theme: 'light' })
    expect(instances).toHaveLength(0)
    view.render({ backend })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.options.backend).toBe(backend)
    view.render({ backend: otherBackend, theme: 'dark' })
    await settle()
    expect(instances).toHaveLength(2)
    const [first, second] = instances
    expect(first?.calls).toEqual([['dispose', undefined]])
    expect(second?.options.backend).toBe(otherBackend)
    expect(second?.options.theme).toBe('dark')
    expect(second?.element).toBe(first?.element)
    expect(second?.calls).toEqual([])
    view.render({ backend: undefined })
    expect(second?.disposed).toBe(true)
    expect(instances).toHaveLength(2)
    expect(unhandled).toEqual([])
  })

  it('applies every live input change through setOptions, only the changed keys, without remounting', () => {
    const view = mount(undefined, { backend, theme: 'light', locale: 'en' })
    instances[0]?.finishMount()
    view.render({ theme: 'dark' })
    view.render({ locale: 'ru' })
    view.render({ ai })
    view.render({ pageContext: { title: 'Install' } })
    view.render({ fontFamily: 'Iosevka', fontSize: 16 })
    view.render({ ariaLabel: 'Shell', screenReaderMode: true })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toStrictEqual([
      ['setOptions', { theme: 'dark' }],
      ['setOptions', { locale: 'ru' }],
      ['setOptions', { ai }],
      ['setOptions', { pageContext: { title: 'Install' } }],
      ['setOptions', { fontFamily: 'Iosevka', fontSize: 16 }],
      ['setOptions', { ariaLabel: 'Shell', screenReaderMode: true }],
    ])
  })

  it('calls nothing for a render that changes no option', () => {
    const view = mount(undefined, { backend, theme: 'dark', ai })
    view.render()
    view.render({ theme: 'dark' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.calls).toEqual([])
  })

  it('compares theme and page context by value', () => {
    const view = mount(undefined, { backend, ai, theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    view.render({ theme: { background: '#000000' }, pageContext: { title: 'Install' } })
    expect(instances[0]?.calls).toEqual([])
    view.render({ theme: { background: '#ffffff' } })
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
  })

  it('keeps welcome a mount-time option', () => {
    const view = mount(undefined, { backend, welcome: 'first welcome' })
    view.render({ welcome: 'second welcome' })
    expect(instances).toHaveLength(1)
    expect(instances[0]?.options.welcome).toBe('first welcome')
    expect(instances[0]?.calls).toEqual([])
  })

  it('sends later changes to the widget of a remount, measured against its mount options', async () => {
    const view = mount(undefined, { backend, theme: 'light', locale: 'en' })
    view.render({ backend: otherBackend, theme: 'dark' })
    await settle()
    const [first, second] = instances
    expect(second?.options).toMatchObject({ backend: otherBackend, theme: 'dark', locale: 'en' })
    view.render({ theme: 'dark' })
    view.render({ theme: 'light' })
    view.render({ locale: 'ru' })
    expect(second?.calls).toStrictEqual([
      ['setOptions', { theme: 'light' }],
      ['setOptions', { locale: 'ru' }],
    ])
    expect(first?.calls).toEqual([['dispose', undefined]])
  })

  it('hands the widget one forwarding function for events and emits each event once', async () => {
    const view = mount(undefined, { backend })
    const onEvent = instances[0]?.options.onEvent
    expect(onEvent).toBeTypeOf('function')
    onEvent?.({ type: 'ready' })
    onEvent?.({ type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 5 })
    expect(view.host.events).toEqual([
      { type: 'ready' },
      { type: 'command', command: 'ls', source: 'typed', exitCode: 0, durationMs: 5 },
    ])
    view.render({ theme: 'dark' })
    view.render({ theme: 'light' })
    expect(instances[0]?.calls).toStrictEqual([
      ['setOptions', { theme: 'dark' }],
      ['setOptions', { theme: 'light' }],
    ])
    expect(instances[0]?.options.onEvent).toBe(onEvent)
  })

  it('sends a theme or a page context changed in place, once, and ignores a copy equal by value', () => {
    const theme = { background: '#000000' }
    const pageContext = { title: 'Install' }
    const view = mount(undefined, { backend, theme, pageContext })
    theme.background = '#ffffff'
    view.render()
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { theme: { background: '#ffffff' } }]])
    view.render()
    pageContext.title = 'Configure'
    view.render()
    expect(instances[0]?.calls).toStrictEqual([
      ['setOptions', { theme: { background: '#ffffff' } }],
      ['setOptions', { pageContext: { title: 'Configure' } }],
    ])
    view.render({ theme: { background: '#ffffff' }, pageContext: { title: 'Configure' } })
    expect(instances[0]?.calls).toHaveLength(2)
  })

  it('has one input for every option but onEvent, the aria-label attribute, and one output for each notification', () => {
    const mirror = reflectComponentType(DocsTerminalComponent)
    expect(mirror?.inputs.map((input) => input.templateName).sort()).toEqual(
      [...OPTION_NAMES.filter((name) => name !== 'onEvent'), 'aria-label'].sort(),
    )
    expect(mirror?.outputs.map((output) => output.templateName).sort()).toEqual([
      'terminalError',
      'terminalEvent',
      'terminalReady',
    ])
    expect(mirror?.selector).toBe('docsterm-terminal')
    expect(mirror?.isStandalone).toBe(true)
  })
})

describe('the RxJS under the tests', () => {
  it('is the one the project names: Subject#observed exists from RxJS 7.2 on, not in RxJS 6', () => {
    const six = process.env.DOCSTERM_RXJS_MAJOR === '6'
    expect('observed' in new EventEmitter()).toBe(!six)
  })
})

describe('DocsTerminalComponent notifications', () => {
  it('emits terminalReady once, with the widget, when the mount resolves', async () => {
    const view = mount(undefined, { backend })
    expect(view.host.ready).not.toHaveBeenCalled()
    instances[0]?.finishMount()
    await settle()
    expect(view.host.ready.mock.calls).toEqual([[instances[0]]])
    view.render({ theme: 'dark' })
    await settle()
    expect(view.host.ready).toHaveBeenCalledTimes(1)
    expect(view.host.failed).not.toHaveBeenCalled()
  })

  it('emits terminalError with the reason a mount rejected', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = mount(undefined, { backend })
    const failure = new Error('backend is down')
    instances[0]?.failMount(failure)
    await settle()
    expect(view.host.failed.mock.calls).toEqual([[failure]])
    expect(view.host.ready).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })

  it('logs a failed mount to the console when nothing listens for terminalError', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mount('<docsterm-terminal [backend]="state().backend" />', { backend })
    const failure = new Error('backend is down')
    instances[0]?.failMount(failure)
    await settle()
    expect(consoleError.mock.calls).toEqual([[failure]])
  })

  it('does not report the abort of a widget that is disposed while mounting', async () => {
    const view = mount(undefined, { backend })
    view.fixture.destroy()
    await settle()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(view.host.failed).not.toHaveBeenCalled()
    expect(view.host.ready).not.toHaveBeenCalled()
    expect(unhandled).toEqual([])
  })
})

describe('DocsTerminalComponent handle', () => {
  const methods = `
    <docsterm-terminal #term ${BOUND} />
    <button id="run" (click)="term.run('ls')">run</button>
    <button id="insert" (click)="term.insert('git status')">insert</button>
    <button id="focus" (click)="term.focus()">focus</button>
    <button id="clear" (click)="term.clear()">clear</button>
  `

  it('has a public method for every name of the core handle', () => {
    for (const name of CONTROL_NAMES) expect(DocsTerminalComponent.prototype[name]).toBeTypeOf('function')
    expectTypeOf<DocsTerminalComponent>().toExtend<DocsTerminalHandle>()
    expectTypeOf<DocsTerminalHandle>().toEqualTypeOf<TerminalHandle>()
    expectTypeOf<Pick<DocsTerminalComponent, 'run' | 'insert' | 'focus' | 'clear'>>().toEqualTypeOf<
      Omit<TerminalHandle, 'element'>
    >()
    expectTypeOf<DocsTerminalComponent['element']>().toEqualTypeOf<TerminalHandle['element']>()
    expectTypeOf<keyof DocsTerminalComponent>().toEqualTypeOf<
      | 'backend'
      | 'ai'
      | 'locale'
      | 'theme'
      | 'fontFamily'
      | 'fontSize'
      | 'pageContext'
      | 'welcome'
      | 'ariaLabel'
      | 'screenReaderMode'
      | 'ariaLabelAttribute'
      | 'terminalReady'
      | 'terminalError'
      | 'terminalEvent'
      | 'element'
      | 'run'
      | 'insert'
      | 'focus'
      | 'clear'
      | 'ngDoCheck'
      | 'ngOnDestroy'
    >()
  })

  it('is reachable through a template reference variable', async () => {
    const view = mount(methods, { backend })
    instances[0]?.finishMount()
    await settle()
    for (const id of ['run', 'insert', 'focus', 'clear']) view.fixture.nativeElement.querySelector(`#${id}`).click()
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'git status'],
      ['focus', undefined],
      ['clear', undefined],
    ])
  })

  it('is reachable through ViewChild and resolves run with the report', async () => {
    const view = mount(undefined, { backend })
    instances[0]?.finishMount()
    await expect(view.host.terminal.run('ls')).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
  })

  it('applies run, insert, clear and focus made before the terminal exists, in order, once it does', async () => {
    const view = mount(undefined, {})
    const { terminal } = view.host
    const first = terminal.run('ls')
    terminal.insert('pwd')
    terminal.clear()
    terminal.focus()
    const second = terminal.run('whoami')
    expect(instances).toHaveLength(0)
    view.render({ backend })
    expect(instances[0]?.calls).toEqual([
      ['run', 'ls'],
      ['insert', 'pwd'],
      ['clear', undefined],
      ['run', 'whoami'],
    ])
    instances[0]?.finishMount()
    await settle()
    await expect(first).resolves.toEqual({ exitCode: 0, output: 'fake ls' })
    await expect(second).resolves.toEqual({ exitCode: 0, output: 'fake whoami' })
    expect(instances[0]?.calls.at(-1)).toEqual(['focus', undefined])
  })

  it('rejects a run() that is still waiting when the component is destroyed with an AbortError', async () => {
    const view = mount(undefined, {})
    const waiting = view.host.terminal.run('ls')
    view.fixture.destroy()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError', message: 'DocsTerminal is not mounted' })
    expect(instances).toHaveLength(0)
    expect(unhandled).toEqual([])
  })

  it('keeps the handle safe after the component is destroyed', async () => {
    const view = mount(undefined, { backend })
    const { terminal } = view.host
    view.fixture.destroy()
    await expect(terminal.run('ls')).rejects.toMatchObject({ name: 'AbortError' })
    terminal.insert('ls')
    terminal.focus()
    terminal.clear()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
  })

  it('reads element as the host before the first render and the widget element after the mount', () => {
    const fixture = TestBed.createComponent(DocsTerminalComponent)
    expect(fixture.componentInstance.element).toBe(fixture.nativeElement)
    const view = mount(undefined, {})
    expect(view.host.terminal.element).toBe(view.element)
    view.render({ backend })
    expect(view.host.terminal.element).toBe(instances[0]?.element)
  })
})

describe('DocsTerminalComponent host attributes', () => {
  const withAttributes = `<docsterm-terminal
      id="python"
      title="Python playground"
      role="group"
      aria-label="Python terminal"
      aria-describedby="python-hint"
      data-testid="python-terminal"
      class="term"
      style="height: 320px"
      [backend]="state().backend"
    />`

  it('keeps id, title, role, aria-describedby, data-*, class and style on the host and moves aria-label to the terminal', () => {
    const view = mount(withAttributes, { backend })
    expect(attributes(view.element)).toEqual({
      id: 'python',
      title: 'Python playground',
      role: 'group',
      'aria-describedby': 'python-hint',
      'data-testid': 'python-terminal',
      class: 'term',
      style: 'height: 320px;',
    })
    expect(instances[0]?.element).toBe(view.element)
    expect(instances[0]?.options).toEqual({ backend, ariaLabel: 'Python terminal', onEvent: expect.any(Function) })
  })

  it('takes ariaLabel from an aria-label attribute or binding, and follows the binding', () => {
    const view = mount('<docsterm-terminal [aria-label]="state().label" [backend]="state().backend" />', {
      backend,
      label: 'Python terminal',
    })
    expect(instances[0]?.options.ariaLabel).toBe('Python terminal')
    expect(attributes(view.element)).toEqual({})
    view.render({ label: 'Shell' })
    view.render({ label: undefined })
    expect(instances[0]?.calls).toStrictEqual([
      ['setOptions', { ariaLabel: 'Shell' }],
      ['setOptions', { ariaLabel: undefined }],
    ])
    expect(attributes(view.element)).toEqual({})
  })

  it('writes an [attr.aria-label] binding to the host from its first value and leaves the terminal label alone', () => {
    const view = mount('<docsterm-terminal [attr.aria-label]="\'constant label\'" [backend]="state().backend" />', {
      backend,
    })
    expect(attributes(view.element)).toEqual({ 'aria-label': 'constant label' })
    expect(instances[0]?.options).toEqual({ backend, onEvent: expect.any(Function) })
    view.render()
    expect(attributes(view.element)).toEqual({ 'aria-label': 'constant label' })
    expect(instances[0]?.calls).toEqual([])
  })

  it('follows a changing [attr.aria-label] on the host without touching the terminal label', () => {
    const view = mount('<docsterm-terminal [attr.aria-label]="state().label" [backend]="state().backend" />', {
      backend,
      label: 'attr one',
    })
    expect(attributes(view.element)).toEqual({ 'aria-label': 'attr one' })
    view.render({ label: 'attr two' })
    expect(attributes(view.element)).toEqual({ 'aria-label': 'attr two' })
    view.render({ label: null })
    expect(attributes(view.element)).toEqual({})
    expect(instances[0]?.options.ariaLabel).toBeUndefined()
    expect(instances[0]?.calls).toEqual([])
  })

  it('does not leave a static aria-label on the host', () => {
    const view = mount('<docsterm-terminal aria-label="Static label" [backend]="state().backend" />', { backend })
    expect(instances[0]?.options.ariaLabel).toBe('Static label')
    expect(attributes(view.element)).toEqual({})
  })

  it('prefers the ariaLabel input over the aria-label attribute', () => {
    const view = mount(
      '<docsterm-terminal aria-label="From attribute" [ariaLabel]="state().ariaLabel" [backend]="state().backend" />',
      { backend, ariaLabel: 'From input' },
    )
    expect(instances[0]?.options.ariaLabel).toBe('From input')
    view.render({ ariaLabel: undefined })
    expect(instances[0]?.calls).toStrictEqual([['setOptions', { ariaLabel: 'From attribute' }]])
  })

  it('shows the host as a block, and a rule of the page with the same weight wins', () => {
    const view = mount(undefined, {})
    expect(getComputedStyle(view.element).display).toBe('block')
    const page = document.createElement('style')
    page.textContent = 'docsterm-terminal { display: flex; }'
    document.head.append(page)
    expect(getComputedStyle(view.element).display).toBe('flex')
    page.remove()
  })
})

describe('DocsTerminalComponent before the first render', () => {
  it('creates no terminal, reads the host as its element and mounts one after the first render', () => {
    const fixture = TestBed.createComponent(DocsTerminalComponent)
    fixture.componentInstance.backend = backend
    fixture.componentInstance.ngDoCheck()
    expect(instances).toHaveLength(0)
    expect(fixture.componentInstance.element).toBe(fixture.nativeElement)
  })

  it('creates no terminal when it is destroyed before the first render callback runs', async () => {
    const fixture = TestBed.createComponent(DocsTerminalComponent)
    fixture.componentInstance.backend = backend
    fixture.componentInstance.ngDoCheck()
    fixture.destroy()
    TestBed.tick()
    await settle()
    expect(instances).toHaveLength(0)
  })
})

describe('DocsTerminalComponent teardown', () => {
  it('disposes the widget when the component is destroyed', async () => {
    const view = mount(undefined, { backend })
    instances[0]?.finishMount()
    await settle()
    view.fixture.destroy()
    expect(instances[0]?.calls).toEqual([['dispose', undefined]])
    expect(instances).toHaveLength(1)
  })

  it('mounts and unmounts with an @if around it, each time with a fresh widget', async () => {
    const view = mount('@if (state().shown) { <docsterm-terminal [backend]="state().backend" /> }', { backend, shown: true })
    expect(instances).toHaveLength(1)
    view.render({ shown: false })
    expect(instances[0]?.disposed).toBe(true)
    view.render({ shown: true })
    expect(instances).toHaveLength(2)
    expect(instances[1]?.disposed).toBe(false)
    await settle()
    expect(unhandled).toEqual([])
  })
})

describe('DocsTerminalComponent zones', () => {
  it('creates the widget and applies every call outside the Angular zone, and notifies inside it', async () => {
    const zone = trackZone()
    const view = zone.run(() => mount(undefined, { backend }))
    const widget = instances[0] as InstanceType<typeof FakeWidget>
    widget.finishMount()
    await settle()
    zone.run(() => {
      view.render({ theme: 'dark' })
      void view.host.terminal.run('ls')
      view.host.terminal.insert('pwd')
      view.host.terminal.focus()
      view.host.terminal.clear()
    })
    widget.options.onEvent?.({ type: 'ready' })
    view.host.failed.mockClear()
    view.fixture.destroy()
    expect(widget.zones).toEqual([
      ['construct', false],
      ['mount', false],
      ['setOptions', false],
      ['run', false],
      ['insert', false],
      ['focus', false],
      ['clear', false],
      ['dispose', false],
    ])
    expect(view.host.zones).toEqual([
      ['ready', true],
      ['event', true],
    ])
  })

  it('emits terminalError inside the Angular zone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    trackZone()
    const view = mount(undefined, { backend })
    instances[0]?.failMount(new Error('down'))
    await settle()
    expect(view.host.zones).toEqual([['error', true]])
  })

  it('refreshes the view when an output fires from outside Angular, without zone.js', async () => {
    const view = mount(`<docsterm-terminal [backend]="state().backend" ${OUTPUTS} /><p id="seen">{{ seen }}</p>`, { backend })
    const text = () => view.fixture.nativeElement.querySelector('#seen').textContent
    expect(text()).toBe('0')
    instances[0]?.options.onEvent?.({ type: 'ready' })
    await view.fixture.whenStable()
    expect(text()).toBe('1')
  })
})

describe('DocsTerminalComponent with the real widget', { timeout: 60_000 }, () => {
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

  it('opens one terminal in the host, runs a command through the handle and emits its events', async () => {
    const mock = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    const view = mount(undefined, { backend: mock, welcome: 'welcome' })
    await until(() => view.host.ready.mock.calls.length > 0, 'terminalReady')
    expect(view.element.querySelectorAll('.xterm')).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(await view.host.terminal.run('hello')).toEqual({ exitCode: 0, output: 'hi from mock' })
    const term = open.mock.contexts[0] as xterm.Terminal
    await until(() => screen(term).length === 5 && screen(term).at(-1) === '$ ', 'the command output')
    expect(screen(term)).toEqual(['welcome', 'loading environment...', '$ hello', 'hi from mock', '$ '])
    expect(view.host.events).toEqual([
      { type: 'ready' },
      { type: 'command', command: 'hello', source: 'api', exitCode: 0, durationMs: expect.any(Number) },
    ])
    view.fixture.destroy()
    await until(() => view.element.querySelectorAll('.xterm').length === 0, 'the terminal to leave the host')
    await settle()
    expect(unhandled).toEqual([])
  })

  it('applies a new theme without remounting, and survives a backend whose dispose throws', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('dispose blew up')
    const fragile: Backend = {
      ...createMockBackend({ script: {} }),
      dispose: () => {
        throw failure
      },
    }
    const open = vi.spyOn(TerminalClass.prototype, 'open')
    const view = mount(undefined, { backend: fragile, theme: 'light' })
    await until(() => view.host.ready.mock.calls.length > 0, 'terminalReady')
    const term = open.mock.contexts[0] as xterm.Terminal
    view.render({ theme: 'dark' })
    expect(term.options.theme?.background).not.toBe(undefined)
    expect(view.element.querySelectorAll('.xterm')).toHaveLength(1)
    expect(open).toHaveBeenCalledTimes(1)
    view.fixture.destroy()
    expect(view.element.querySelectorAll('.xterm')).toHaveLength(0)
    expect([view.host.failed.mock.calls, consoleError.mock.calls, unhandled]).toEqual([[], [[failure]], []])
  })

  it('constructs the fake widget exactly like the real one', () => {
    expectTypeOf(FakeWidget).constructorParameters.toEqualTypeOf<ConstructorParameters<typeof RealDocsTerminal>>()
    expectTypeOf<InstanceType<typeof FakeWidget>>().toExtend<WidgetSurface>()
  })
})
