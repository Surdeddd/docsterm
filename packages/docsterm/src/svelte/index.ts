import type {} from 'svelte'
import type { DocsTerminal as DocsTerminalWidget, DocsTerminalEvent } from '../index.js'
import type { DocsTerminalActionParams, DocsTerminalHandle } from './action.js'
import DocsTerminalSource from './DocsTerminal.svelte'

export { docsTerminal } from './action.js'
export type { DocsTerminalActionParams, DocsTerminalActionReturn, DocsTerminalHandle } from './action.js'

type ClassValue = string | number | bigint | boolean | null | undefined | ClassValue[] | { [name: string]: unknown }

interface HostAttributes {
  id?: string | null
  title?: string | null
  role?: string | null
  class?: ClassValue
  style?: string | null
}

type AriaAttributes = { [attribute: `aria-${string}`]: string | number | boolean | null | undefined }

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | null | undefined }

export interface DocsTerminalProps
  extends Omit<DocsTerminalActionParams, 'handle'>, HostAttributes, AriaAttributes, DataAttributes {}

export interface DocsTerminalEvents {
  ready: CustomEvent<DocsTerminalWidget>
  error: CustomEvent<unknown>
  event: CustomEvent<DocsTerminalEvent>
}

export interface DocsTerminalExports extends Omit<DocsTerminalHandle, 'element'> {
  readonly element: HTMLElement | null
}

export interface DocsTerminalConstructorOptions {
  target: Element | Document | ShadowRoot
  anchor?: Element
  props?: DocsTerminalProps
  context?: Map<unknown, unknown>
  hydrate?: boolean
  intro?: boolean
  recover?: boolean
}

export interface DocsTerminalInstance extends DocsTerminalExports {
  $$prop_def: DocsTerminalProps
  $$events_def: DocsTerminalEvents
  $$slot_def: Record<string, never>
  $set(props: Partial<DocsTerminalProps>): void
  $on<Name extends keyof DocsTerminalEvents>(
    type: Name,
    callback: (event: DocsTerminalEvents[Name]) => void,
  ): () => void
  $destroy(): void
}

interface DocsTerminalComponent {
  new (options: DocsTerminalConstructorOptions): DocsTerminalInstance
  (internal: unknown, props: DocsTerminalProps & { $$events?: DocsTerminalEvents }): DocsTerminalExports & {
    $set?(props: Partial<DocsTerminalProps>): void
    $on?(type: string, callback: (event: CustomEvent) => void): () => void
  }
  z_$$bindings?: ''
}

export const DocsTerminal = DocsTerminalSource as unknown as DocsTerminalComponent

export type DocsTerminal = InstanceType<typeof DocsTerminal>
