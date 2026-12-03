import {
  createComponent,
  createEffect,
  mergeProps,
  onCleanup,
  onMount,
  splitProps,
  untrack,
  type Component,
  type JSX,
  type Ref,
} from 'solid-js'
import { unwrap } from 'solid-js/store'
import { Dynamic, isServer } from 'solid-js/web'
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

type HostAttributes = Pick<
  JSX.HTMLAttributes<HTMLDivElement>,
  'id' | 'title' | 'class' | 'classList' | 'style' | 'role'
>

type AriaAttributes = { [attribute: `aria-${string}`]: string | number | boolean | undefined }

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

const COMPARED_BY_VALUE = new Set<string>(['theme', 'pageContext'])

const NOT_FOR_HOST: readonly string[] = [...OPTION_NAMES, 'onReady', 'onError', 'aria-label']

const OPTIONS_IN_PROPS = OPTION_NAMES.filter((name) => name !== 'onEvent')

function followed(value: unknown): unknown {
  if (typeof value === 'object' && value !== null) JSON.stringify(value)
  return unwrap(value)
}

function optionsOf(props: DocsTerminalProps): TerminalBindingOptions {
  const source = props as Record<string, unknown>
  const options: Record<string, unknown> = {}
  for (const name of OPTIONS_IN_PROPS) {
    const value = source[name]
    options[name] = COMPARED_BY_VALUE.has(name) ? followed(value) : value
  }
  options.ariaLabel ??= props['aria-label']
  return options as TerminalBindingOptions
}

function callbacksOf(props: DocsTerminalProps): TerminalBindingCallbacks {
  return { onReady: props.onReady, onError: props.onError, onEvent: props.onEvent }
}

export const DocsTerminal: Component<DocsTerminalProps> = (props) => {
  const binding = createTerminalBinding({})
  let element: HTMLElement | undefined
  if (typeof props.ref === 'function') props.ref(terminalHandle(binding))
  createEffect(() => {
    const options = optionsOf(props)
    const callbacks = callbacksOf(props)
    untrack(() => binding.update(options, callbacks))
  })
  onMount(() => binding.attach(element as HTMLElement))
  if (!isServer) onCleanup(() => binding.detach())
  const [, host] = splitProps(props as Record<string, unknown>, NOT_FOR_HOST)
  return createComponent(
    Dynamic,
    mergeProps(host, {
      component: 'div',
      ref: (value: HTMLElement) => {
        element = value
      },
    }),
  )
}
