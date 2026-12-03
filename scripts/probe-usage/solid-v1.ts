import { createComponent } from 'solid-js'
import type { Backend } from 'docsterm'
import { createShellBackend } from 'docsterm/shell'
import { DocsTerminal, type DocsTerminalHandle, type DocsTerminalProps } from 'docsterm/solid-v1'

declare const late: Backend | undefined

export const withLateBackend = createComponent(DocsTerminal, { backend: late })

let handle: DocsTerminalHandle | undefined

const props: DocsTerminalProps = {
  backend: createShellBackend(),
  theme: 'dark',
  locale: 'en',
  class: 'terminal',
  classList: { active: true },
  'aria-label': 'Shell',
  'data-testid': 'terminal',
  ref: (value) => {
    handle = value
  },
  onReady: (terminal) => terminal.focus(),
  onError: (error) => console.error(error),
  onEvent: (event) => console.log(event.type),
}

export const terminal = createComponent(DocsTerminal, props)

export const run = (text: string): Promise<{ exitCode: number; output: string }> | undefined => handle?.run(text)

export const element = (): HTMLElement | null | undefined => handle?.element
