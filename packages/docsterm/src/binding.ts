import { DocsTerminal } from './index.js'
import type { DocsTerminalLiveOptions } from './docs-terminal.js'
import type { Backend, DocsTerminalOptions } from './types.js'

export interface TerminalBindingCallbacks {
  onReady?(terminal: DocsTerminal): void
  onError?(error: unknown): void
}

export type TerminalBindingOptions = Omit<DocsTerminalOptions, 'backend'> & { backend?: Backend }

type ControlKind = 'result' | 'queued' | 'ready'

const CONTROLS = {
  run: 'result',
  insert: 'queued',
  focus: 'ready',
  clear: 'queued',
} as const satisfies Partial<Record<keyof DocsTerminal, ControlKind>>

type ControlName = keyof typeof CONTROLS

export const CONTROL_NAMES = Object.keys(CONTROLS) as readonly ControlName[]

export const LIVE_OPTIONS = [
  'theme',
  'locale',
  'ai',
  'pageContext',
  'fontFamily',
  'fontSize',
  'ariaLabel',
  'screenReaderMode',
  'onEvent',
] as const satisfies ReadonlyArray<keyof DocsTerminalLiveOptions>

export const OPTION_NAMES = [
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
  'onEvent',
] as const satisfies ReadonlyArray<keyof DocsTerminalOptions>

export interface TerminalHandle extends Pick<DocsTerminal, ControlName> {
  readonly element: HTMLElement | null
}

export interface TerminalBinding extends TerminalHandle {
  readonly terminal: DocsTerminal | null
  attach(host: HTMLElement): void
  update(options: TerminalBindingOptions, callbacks?: TerminalBindingCallbacks): void
  detach(): void
}

interface Waiting {
  apply(terminal: DocsTerminal): void
  fail(error: unknown): void
}

type Method = (...args: unknown[]) => unknown

const COMPARED_BY_VALUE = new Set<keyof DocsTerminalLiveOptions>(['theme', 'pageContext'])

const notMounted = () => new DOMException('DocsTerminal is not mounted', 'AbortError')

const invoke = (terminal: DocsTerminal, name: ControlName, args: unknown[]): unknown =>
  (terminal[name] as Method).apply(terminal, args)

type LiveName = (typeof LIVE_OPTIONS)[number]

type Baseline = Partial<Record<LiveName, unknown>>

const valueKey = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? JSON.stringify(value) : value

const baselineOf = (options: TerminalBindingOptions): Baseline =>
  Object.fromEntries(
    LIVE_OPTIONS.map((name) => [name, COMPARED_BY_VALUE.has(name) ? valueKey(options[name]) : options[name]]),
  )

function changedOptions(
  next: TerminalBindingOptions,
  keys: Baseline,
  applied: Baseline,
): DocsTerminalLiveOptions | null {
  const patch: Record<string, unknown> = {}
  let changed = false
  for (const name of LIVE_OPTIONS) {
    if (Object.is(keys[name], applied[name])) continue
    patch[name] = next[name]
    changed = true
  }
  return changed ? (patch as DocsTerminalLiveOptions) : null
}

function safely(call: () => void): void {
  try {
    call()
  } catch (error) {
    console.error(error)
  }
}

export function createTerminalBinding(
  options: TerminalBindingOptions,
  callbacks: TerminalBindingCallbacks = {},
): TerminalBinding {
  let state: 'idle' | 'attached' | 'detached' = 'idle'
  let host: HTMLElement | null = null
  let widget: DocsTerminal | null = null
  let mounted: Backend | undefined
  let latest = options
  let applied: Baseline = {}
  let notifications = callbacks
  const waiting: Waiting[] = []
  const whenReady = new Map<ControlName, unknown[]>()

  const mount = (target: HTMLElement, backend: Backend): void => {
    const baseline = baselineOf(latest)
    const instance = new DocsTerminal({ ...latest, backend })
    widget = instance
    mounted = backend
    applied = baseline
    for (const item of waiting.splice(0)) item.apply(instance)
    instance.mount(target).then(
      () => {
        if (widget !== instance) return
        for (const [name, args] of whenReady) invoke(instance, name, args)
        whenReady.clear()
        const { onReady } = notifications
        if (onReady) safely(() => onReady(instance))
      },
      (error: unknown) => {
        if (widget !== instance) return
        const { onError } = notifications
        if (onError) safely(() => onError(error))
        else console.error(error)
      },
    )
  }

  const teardown = (): void => {
    const instance = widget
    widget = null
    mounted = undefined
    if (!instance) return
    try {
      instance.dispose()
    } catch (error) {
      console.error(error)
    }
  }

  const control =
    (name: ControlName): Method =>
    (...args) => {
      if (widget) return invoke(widget, name, args)
      const kind: ControlKind = CONTROLS[name]
      if (kind === 'result') {
        return new Promise((resolve, reject) => {
          const item: Waiting = {
            apply: (terminal) => Promise.resolve(invoke(terminal, name, args)).then(resolve, reject),
            fail: reject,
          }
          if (state === 'detached') item.fail(notMounted())
          else waiting.push(item)
        })
      }
      if (state === 'detached') return undefined
      if (kind === 'ready') whenReady.set(name, args)
      else waiting.push({ apply: (terminal) => invoke(terminal, name, args), fail: () => {} })
      return undefined
    }

  const binding = {
    get terminal() {
      return widget
    },
    get element() {
      return widget?.element ?? host
    },
    attach(target: HTMLElement): void {
      teardown()
      host = target
      state = 'attached'
      if (latest.backend) mount(target, latest.backend)
    },
    update(next: TerminalBindingOptions, nextCallbacks?: TerminalBindingCallbacks): void {
      latest = next
      if (nextCallbacks) notifications = nextCallbacks
      if (state !== 'attached' || !host) return
      if (next.backend !== mounted) {
        teardown()
        if (next.backend) mount(host, next.backend)
        return
      }
      if (!widget) return
      const keys = baselineOf(next)
      const patch = changedOptions(next, keys, applied)
      if (!patch) return
      applied = keys
      widget.setOptions(patch)
    },
    detach(): void {
      teardown()
      host = null
      state = 'detached'
      queueMicrotask(() => {
        if (state !== 'detached') return
        whenReady.clear()
        for (const item of waiting.splice(0)) item.fail(notMounted())
      })
    },
    ...Object.fromEntries(CONTROL_NAMES.map((name) => [name, control(name)])),
  }
  return binding as TerminalBinding
}

export function terminalHandle(binding: TerminalHandle): TerminalHandle {
  const methods = Object.fromEntries(
    CONTROL_NAMES.map((name) => [name, (...args: unknown[]) => (binding[name] as Method)(...args)]),
  )
  return {
    get element() {
      return binding.element
    },
    ...methods,
  } as TerminalHandle
}
