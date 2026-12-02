import { h, type AriaAttributes, type FunctionComponent, type HTMLAttributes, type Ref } from 'preact'
import { useEffect, useImperativeHandle, useRef, useState } from 'preact/hooks'
import { createTerminalBinding, OPTION_NAMES, terminalHandle, type TerminalBindingOptions } from '../binding.js'
import type { DocsTerminal as DocsTerminalWidget } from '../index.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../index.js'

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined }

type HostAttributes = Pick<HTMLAttributes<HTMLDivElement>, 'id' | 'title' | 'role' | 'class' | 'className' | 'style'>

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

export interface DocsTerminalProps
  extends Omit<DocsTerminalOptions, 'backend' | 'onEvent'>, HostAttributes, AriaAttributes, DataAttributes {
  backend?: Backend
  ref?: Ref<DocsTerminalHandle>
  onReady?: (terminal: DocsTerminalWidget) => void
  onError?: (error: unknown) => void
  onEvent?: (event: DocsTerminalEvent) => void
}

const HOST_ATTRIBUTES = new Set(['id', 'title', 'role', 'class', 'className', 'style'])

const isHostAttribute = (name: string): boolean =>
  HOST_ATTRIBUTES.has(name) || name.startsWith('aria-') || name.startsWith('data-')

function splitProps(props: DocsTerminalProps) {
  const source = props as Record<string, unknown>
  const host: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(source)) {
    if (name !== 'aria-label' && isHostAttribute(name)) host[name] = value
  }
  const options: Record<string, unknown> = {}
  for (const name of OPTION_NAMES) options[name] = source[name]
  options.ariaLabel ??= props['aria-label']
  return { host, options: options as TerminalBindingOptions }
}

export const DocsTerminal: FunctionComponent<DocsTerminalProps> = function DocsTerminal({
  ref,
  onReady,
  onError,
  onEvent,
  ...props
}) {
  const { host, options } = splitProps(props)
  const container = useRef<HTMLDivElement | null>(null)
  const [binding] = useState(() => createTerminalBinding(options, { onReady, onError, onEvent }))

  useImperativeHandle(
    ref ?? null,
    () =>
      Object.defineProperty(terminalHandle(binding), 'element', {
        get: () => binding.element ?? container.current,
        enumerable: true,
      }),
    [binding],
  )

  useEffect(() => {
    binding.update(options, { onReady, onError, onEvent })
  })

  useEffect(() => {
    const element = container.current
    if (!element) return
    binding.attach(element)
    return () => binding.detach()
  }, [binding])

  return h('div', { ref: container, ...host })
}
