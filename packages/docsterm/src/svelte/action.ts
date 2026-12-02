import type { DocsTerminal } from '../index.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../index.js'
import { boundTerminal } from './bound.js'

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

export interface DocsTerminalActionParams extends Omit<DocsTerminalOptions, 'backend' | 'onEvent'> {
  backend?: Backend
  onReady?: (terminal: DocsTerminal) => void
  onError?: (error: unknown) => void
  onEvent?: (event: DocsTerminalEvent) => void
  handle?: (handle: DocsTerminalHandle | null) => void
}

export interface DocsTerminalActionReturn {
  update(params: DocsTerminalActionParams): void
  destroy(): void
}

export function docsTerminal(node: HTMLElement, params: DocsTerminalActionParams): DocsTerminalActionReturn {
  return boundTerminal().action(node, params)
}
