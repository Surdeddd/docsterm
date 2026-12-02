import { createTerminalBinding, terminalHandle, type TerminalBindingOptions } from '../binding.js'
import type { DocsTerminalActionParams, DocsTerminalActionReturn, DocsTerminalHandle } from './action.js'

export interface BoundTerminal {
  readonly handle: DocsTerminalHandle
  action(node: HTMLElement, params: DocsTerminalActionParams): DocsTerminalActionReturn
}

function split({ onReady, onError, onEvent, handle: _handle, ...options }: DocsTerminalActionParams) {
  return { options: options as TerminalBindingOptions, callbacks: { onReady, onError, onEvent } }
}

export function boundTerminal(): BoundTerminal {
  const binding = createTerminalBinding({})
  const handle = terminalHandle(binding)
  return {
    handle,
    action(node, params) {
      const first = split(params)
      binding.update(first.options, first.callbacks)
      binding.attach(node)
      let receiver = params.handle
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
    },
  }
}
