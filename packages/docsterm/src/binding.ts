import { DocsTerminal } from './index.js'
import type { DocsTerminalLiveOptions } from './docs-terminal.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions } from './types.js'

export interface TerminalBindingCallbacks {
  onReady?(terminal: DocsTerminal): void
  onError?(error: unknown): void
  onEvent?(event: DocsTerminalEvent): void
}

export type TerminalBindingOptions = Omit<DocsTerminalOptions, 'backend'> & { backend?: Backend | undefined }

type ControlKind = 'result' | 'queued' | 'ready'

interface Control {
  kind: ControlKind
  params: number
}

const CONTROLS = {
  run: { kind: 'result', params: 1 },
  insert: { kind: 'queued', params: 1 },
  focus: { kind: 'ready', params: 0 },
  clear: { kind: 'queued', params: 0 },
} as const satisfies Partial<Record<keyof DocsTerminal, Control>>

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

export type PropOptionName = Exclude<(typeof OPTION_NAMES)[number], 'onEvent'>

export const PROP_OPTION_NAMES: readonly PropOptionName[] = OPTION_NAMES.filter(
  (name): name is PropOptionName => name !== 'onEvent',
)

export const COMPARED_BY_VALUE = ['theme', 'pageContext'] as const satisfies ReadonlyArray<
  (typeof LIVE_OPTIONS)[number]
>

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

const comparedByValue: ReadonlySet<string> = new Set(COMPARED_BY_VALUE)

const notMounted = () => new DOMException('DocsTerminal is not mounted', 'AbortError')

const invoke = (terminal: DocsTerminal, name: ControlName, args: unknown[]): unknown =>
  (terminal[name] as Method).apply(terminal, args)

const declared = (name: ControlName, call: Method): Method => {
  const { params } = CONTROLS[name]
  return Object.defineProperty((...args: unknown[]) => call(...args.slice(0, params)), 'length', { value: params })
}

type LiveName = (typeof LIVE_OPTIONS)[number]

type Baseline = Partial<Record<LiveName, unknown>>

const valueKey = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? JSON.stringify(value) : value

const baselineOf = (options: TerminalBindingOptions): Baseline =>
  Object.fromEntries(
    LIVE_OPTIONS.map((name) => [name, comparedByValue.has(name) ? valueKey(options[name]) : options[name]]),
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
  let forwarding = callbacks.onEvent !== undefined
  const waiting: Waiting[] = []
  const whenReady = new Map<ControlName, unknown[]>()

  const forward = (event: DocsTerminalEvent): void => {
    const { onEvent: fromOptions } = latest
    if (fromOptions) safely(() => fromOptions(event))
    const { onEvent: fromCallbacks } = notifications
    if (fromCallbacks) safely(() => fromCallbacks(event))
  }

  const forwarded = (source: TerminalBindingOptions): TerminalBindingOptions =>
    forwarding ? { ...source, onEvent: forward } : source

  const mount = (target: HTMLElement, backend: Backend): void => {
    const mountOptions = forwarded(latest)
    const baseline = baselineOf(mountOptions)
    const instance = new DocsTerminal({ ...mountOptions, backend })
    widget = instance
    mounted = backend
    applied = baseline
    const queued = waiting.splice(0)
    let reached = 0
    let settling: Promise<void>
    try {
      for (const item of queued) {
        item.apply(instance)
        reached += 1
      }
      settling = instance.mount(target)
    } catch (error) {
      teardown()
      queued[reached]?.fail(error)
      waiting.unshift(...queued.slice(reached + 1))
      throw error
    }
    settling.then(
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

  const control = (name: ControlName): Method =>
    declared(name, (...args) => {
      if (widget) return invoke(widget, name, args)
      const { kind } = CONTROLS[name]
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
    })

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
      if (nextCallbacks) {
        notifications = nextCallbacks
        if (nextCallbacks.onEvent) forwarding = true
      }
      if (state !== 'attached' || !host) return
      if (next.backend !== mounted) {
        teardown()
        if (next.backend) mount(host, next.backend)
        return
      }
      if (!widget) return
      const nextOptions = forwarded(next)
      const keys = baselineOf(nextOptions)
      const patch = changedOptions(nextOptions, keys, applied)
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
    CONTROL_NAMES.map((name) => [name, declared(name, (...args) => (binding[name] as Method)(...args))]),
  )
  return {
    get element() {
      return binding.element
    },
    ...methods,
  } as TerminalHandle
}
