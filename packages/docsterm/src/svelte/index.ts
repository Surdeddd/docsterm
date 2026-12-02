import type { ComponentConstructorOptions, SvelteComponent } from 'svelte'
import type { HTMLAttributes } from 'svelte/elements'
import type { DocsTerminal as DocsTerminalWidget, DocsTerminalEvent } from '../index.js'
import type { DocsTerminalActionParams, DocsTerminalHandle } from './action.js'
import DocsTerminalSource from './DocsTerminal.svelte'

export { docsTerminal } from './action.js'
export type { DocsTerminalActionParams, DocsTerminalActionReturn, DocsTerminalHandle } from './action.js'

type HostAttributes = Pick<HTMLAttributes<HTMLDivElement>, 'id' | 'title' | 'role' | 'class' | 'style'>

type AriaAttributes = { [attribute: `aria-${string}`]: string | number | boolean | undefined }

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined }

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

interface DocsTerminalComponent {
  new (options: ComponentConstructorOptions<DocsTerminalProps>): SvelteComponent<
    DocsTerminalProps,
    DocsTerminalEvents
  > &
    DocsTerminalExports
  (internal: unknown, props: DocsTerminalProps & { $$events?: DocsTerminalEvents }): DocsTerminalExports & {
    $set?: unknown
    $on?: unknown
  }
}

export const DocsTerminal = DocsTerminalSource as unknown as DocsTerminalComponent

export type DocsTerminal = InstanceType<typeof DocsTerminal>
