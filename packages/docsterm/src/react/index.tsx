'use client'
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import type { AriaAttributes, ForwardRefExoticComponent, HTMLAttributes, RefAttributes } from 'react'
import { DocsTerminal as DocsTerminalWidget } from '../index.js'
import type { Backend, DocsTerminalOptions, RunReport } from '../index.js'

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined }

type HostAttributes = Pick<HTMLAttributes<HTMLDivElement>, 'id' | 'title' | 'role' | 'className' | 'style'>

type LiveOptions = Parameters<DocsTerminalWidget['setOptions']>[0]

type WidgetOptions = Omit<DocsTerminalOptions, 'backend'> & { backend?: Backend }

export interface DocsTerminalProps
  extends Omit<DocsTerminalOptions, 'backend'>, HostAttributes, AriaAttributes, DataAttributes {
  backend?: Backend
  onReady?: (terminal: DocsTerminalWidget) => void
  onError?: (error: unknown) => void
}

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

interface Early {
  apply(terminal: DocsTerminalWidget): void
  fail(error: unknown): void
}

const HOST_ATTRIBUTES = new Set(['id', 'title', 'role', 'className', 'style'])

const LIVE_OPTIONS = [
  'theme',
  'locale',
  'ai',
  'pageContext',
  'fontFamily',
  'fontSize',
  'ariaLabel',
  'screenReaderMode',
  'onEvent',
] as const satisfies ReadonlyArray<keyof LiveOptions>

const COMPARED_BY_VALUE = new Set<keyof LiveOptions>(['theme', 'pageContext'])

const isHostAttribute = (name: string): boolean =>
  HOST_ATTRIBUTES.has(name) || name.startsWith('aria-') || name.startsWith('data-')

function splitProps(props: Omit<DocsTerminalProps, 'onReady' | 'onError'>) {
  const host: Record<string, unknown> = {}
  const options: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(props)) {
    if (name === 'aria-label') continue
    if (isHostAttribute(name)) host[name] = value
    else options[name] = value
  }
  if (options.ariaLabel === undefined && props['aria-label'] !== undefined) options.ariaLabel = props['aria-label']
  return { host: host as HTMLAttributes<HTMLDivElement>, options: options as WidgetOptions }
}

const valueKey = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? JSON.stringify(value) : value

function changedOptions(next: WidgetOptions, applied: WidgetOptions): LiveOptions | null {
  const patch: Record<string, unknown> = {}
  let changed = false
  for (const name of LIVE_OPTIONS) {
    const same = COMPARED_BY_VALUE.has(name)
      ? valueKey(next[name]) === valueKey(applied[name])
      : Object.is(next[name], applied[name])
    if (same) continue
    patch[name] = next[name]
    changed = true
  }
  return changed ? (patch as LiveOptions) : null
}

function notify<T>(callback: ((value: T) => void) | undefined, value: T): void {
  try {
    callback?.(value)
  } catch (error) {
    console.error(error)
  }
}

const notMounted = () => new DOMException('DocsTerminal is not mounted', 'AbortError')

export const DocsTerminal: ForwardRefExoticComponent<DocsTerminalProps & RefAttributes<DocsTerminalHandle>> =
  forwardRef<DocsTerminalHandle, DocsTerminalProps>(function DocsTerminal({ onReady, onError, ...props }, ref) {
    const { host, options } = splitProps(props)
    const container = useRef<HTMLDivElement>(null)
    const widget = useRef<DocsTerminalWidget | null>(null)
    const applied = useRef(options)
    const latest = useRef({ options, onReady, onError })
    const early = useRef<Early[]>([])
    const gone = useRef(false)
    const focusOnReady = useRef(false)

    useImperativeHandle(ref, () => {
      const later = (item: Early): void => {
        if (gone.current) item.fail(notMounted())
        else early.current.push(item)
      }
      const act = (action: (terminal: DocsTerminalWidget) => void): void => {
        const instance = widget.current
        if (instance) action(instance)
        else later({ apply: action, fail: () => {} })
      }
      return {
        get element() {
          return widget.current?.element ?? container.current
        },
        run: (text) => {
          const instance = widget.current
          if (instance) return instance.run(text)
          return new Promise<RunReport>((resolve, reject) => {
            later({ apply: (terminal) => terminal.run(text).then(resolve, reject), fail: reject })
          })
        },
        insert: (text) => act((terminal) => terminal.insert(text)),
        focus: () => {
          const instance = widget.current
          if (instance) instance.focus()
          else if (!gone.current) focusOnReady.current = true
        },
        clear: () => act((terminal) => terminal.clear()),
      }
    }, [])

    useEffect(() => {
      latest.current = { options, onReady, onError }
      const instance = widget.current
      if (!instance) return
      const patch = changedOptions(options, applied.current)
      if (!patch) return
      applied.current = options
      instance.setOptions(patch)
    })

    useEffect(() => {
      gone.current = false
      const leave = (): void => {
        gone.current = true
        queueMicrotask(() => {
          if (!gone.current) return
          focusOnReady.current = false
          for (const item of early.current.splice(0)) item.fail(notMounted())
        })
      }
      const element = container.current
      const { backend } = latest.current.options
      if (!element || !backend) return leave
      const instance = new DocsTerminalWidget({ ...latest.current.options, backend })
      let active = true
      widget.current = instance
      applied.current = latest.current.options
      for (const item of early.current.splice(0)) item.apply(instance)
      instance.mount(element).then(
        () => {
          if (!active) return
          if (focusOnReady.current) {
            focusOnReady.current = false
            instance.focus()
          }
          notify(latest.current.onReady, instance)
        },
        (error: unknown) => {
          if (!active) return
          const report = latest.current.onError
          if (report) notify(report, error)
          else console.error(error)
        },
      )
      return () => {
        active = false
        widget.current = null
        try {
          instance.dispose()
        } catch (error) {
          console.error(error)
        }
        leave()
      }
    }, [options.backend])

    return <div ref={container} {...host} />
  })
