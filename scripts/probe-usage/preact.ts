import { createRef, h } from 'preact'
import type { Backend } from 'docsterm'
import { createShellBackend } from 'docsterm/shell'
import { DocsTerminal, type DocsTerminalHandle, type DocsTerminalProps } from 'docsterm/preact'

declare const late: Backend | undefined

export const withLateBackend = h(DocsTerminal, { backend: late })

let handle: DocsTerminalHandle | null = null

const props: DocsTerminalProps = {
  backend: createShellBackend(),
  theme: 'dark',
  locale: 'en',
  class: 'terminal',
  style: 'height: 320px',
  'aria-label': 'Shell',
  'data-testid': 'terminal',
  ref: (value) => {
    handle = value
  },
  onReady: (terminal) => terminal.focus(),
  onError: (error) => console.error(error),
  onEvent: (event) => console.log(event.type),
}

export const terminal = h(DocsTerminal, props)

const objectRef = createRef<DocsTerminalHandle>()

export const withObjectRef = h(DocsTerminal, { backend: createShellBackend(), ref: objectRef })

export const run = (text: string): Promise<{ exitCode: number; output: string }> | undefined => handle?.run(text)

export const element = (): HTMLElement | null | undefined => handle?.element ?? objectRef.current?.element
