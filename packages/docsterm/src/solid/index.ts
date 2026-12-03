import {
  createComponent,
  createEffect,
  deep,
  isWrappable,
  merge,
  omit,
  onCleanup,
  onSettled,
  type Component,
  type Ref,
} from 'solid-js'
import { dynamic, isServer, type JSX } from '@solidjs/web'
import {
  createTerminalBinding,
  OPTION_NAMES,
  terminalHandle,
  type TerminalBindingCallbacks,
  type TerminalBindingOptions,
} from '../binding.js'
import type { DocsTerminal as DocsTerminalWidget } from '../index.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../index.js'

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined }

type HostAttributes = Pick<JSX.HTMLAttributes<HTMLDivElement>, 'id' | 'title' | 'class' | 'style'>

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

export interface DocsTerminalProps
  extends Omit<DocsTerminalOptions, 'backend' | 'onEvent'>, HostAttributes, JSX.AriaAttributes, DataAttributes {
  backend?: Backend
  ref?: Ref<DocsTerminalHandle>
  onReady?: (terminal: DocsTerminalWidget) => void
  onError?: (error: unknown) => void
  onEvent?: (event: DocsTerminalEvent) => void
}

const COMPARED_BY_VALUE = new Set<string>(['theme', 'pageContext'])

const NOT_FOR_HOST: readonly string[] = [...OPTION_NAMES, 'onReady', 'onError', 'ref', 'aria-label']

const OPTIONS_IN_PROPS = OPTION_NAMES.filter((name) => name !== 'onEvent')

const Host = dynamic(() => 'div', { static: true })

function optionsOf(props: DocsTerminalProps): TerminalBindingOptions {
  const source = props as Record<string, unknown>
  const options: Record<string, unknown> = {}
  for (const name of OPTIONS_IN_PROPS) {
    const value = source[name]
    options[name] = COMPARED_BY_VALUE.has(name) && isWrappable(value) ? deep(value) : value
  }
  options.ariaLabel ??= props['aria-label']
  return options as TerminalBindingOptions
}

function callbacksOf(props: DocsTerminalProps): TerminalBindingCallbacks {
  return { onReady: props.onReady, onError: props.onError, onEvent: props.onEvent }
}

function giveHandle(ref: DocsTerminalProps['ref'], handle: DocsTerminalHandle): void {
  if (Array.isArray(ref)) for (const entry of ref) giveHandle(entry, handle)
  else if (typeof ref === 'function') ref(handle)
}

export const DocsTerminal: Component<DocsTerminalProps> = (props) => {
  const binding = createTerminalBinding({})
  let element: HTMLElement | undefined
  giveHandle(props.ref, terminalHandle(binding))
  createEffect(
    () => [optionsOf(props), callbacksOf(props)] as const,
    ([options, callbacks]) => {
      binding.update(options, callbacks)
    },
  )
  if (!isServer) onCleanup(() => binding.detach())
  onSettled(() => {
    binding.attach(element as HTMLElement)
  })
  const host = merge(omit(props as Record<string, unknown>, ...NOT_FOR_HOST), {
    ref: (value: HTMLElement) => {
      element = value
    },
  })
  return createComponent(Host, host)
}
