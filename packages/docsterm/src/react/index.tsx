'use client'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { AriaAttributes, ForwardRefExoticComponent, HTMLAttributes, RefAttributes } from 'react'
import { createTerminalBinding, terminalHandle, type TerminalBindingOptions } from '../binding.js'
import type { DocsTerminal as DocsTerminalWidget } from '../index.js'
import type { Backend, DocsTerminalOptions, RunReport } from '../index.js'

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined }

type HostAttributes = Pick<HTMLAttributes<HTMLDivElement>, 'id' | 'title' | 'role' | 'className' | 'style'>

export interface DocsTerminalProps
  extends Omit<DocsTerminalOptions, 'backend'>, HostAttributes, AriaAttributes, DataAttributes {
  backend?: Backend | undefined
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

const HOST_ATTRIBUTES = new Set(['id', 'title', 'role', 'className', 'style'])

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
  return { host: host as HTMLAttributes<HTMLDivElement>, options: options as TerminalBindingOptions }
}

export const DocsTerminal: ForwardRefExoticComponent<DocsTerminalProps & RefAttributes<DocsTerminalHandle>> =
  forwardRef<DocsTerminalHandle, DocsTerminalProps>(function DocsTerminal({ onReady, onError, ...props }, ref) {
    const { host, options } = splitProps(props)
    const container = useRef<HTMLDivElement>(null)
    const [binding] = useState(() => createTerminalBinding(options, { onReady, onError }))

    useImperativeHandle(
      ref,
      () =>
        Object.defineProperty(terminalHandle(binding), 'element', {
          get: () => binding.element ?? container.current,
          enumerable: true,
        }),
      [binding],
    )

    useEffect(() => {
      binding.update(options, { onReady, onError })
    })

    useEffect(() => {
      const element = container.current
      if (!element) return
      binding.attach(element)
      return () => binding.detach()
    }, [binding])

    return <div ref={container} {...host} />
  })
