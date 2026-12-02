import { createTerminalBinding, terminalHandle, type TerminalBindingOptions } from '../binding.js'
import type { DocsTerminal } from '../index.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../index.js'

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

function split({ onReady, onError, onEvent, handle: _handle, ...options }: DocsTerminalActionParams) {
  return { options: options as TerminalBindingOptions, callbacks: { onReady, onError, onEvent } }
}

export function docsTerminal(node: HTMLElement, params: DocsTerminalActionParams): DocsTerminalActionReturn {
  const { options, callbacks } = split(params)
  const binding = createTerminalBinding(options, callbacks)
  const handle = terminalHandle(binding)
  let receiver = params.handle
  binding.attach(node)
  receiver?.(handle)
  return {
    update(next) {
      const parts = split(next)
      binding.update(parts.options, parts.callbacks)
      if (next.handle !== receiver) {
        receiver = next.handle
        receiver?.(handle)
      }
    },
    destroy() {
      binding.detach()
      receiver?.(null)
    },
  }
}
