import { createShellBackend } from 'docsterm/shell'
import { DocsTerminal, docsTerminal, type DocsTerminalHandle } from 'docsterm/svelte'

let handle: DocsTerminalHandle | null = null

export function start(node: HTMLElement) {
  const action = docsTerminal(node, {
    backend: createShellBackend(),
    theme: 'dark',
    handle: (value) => {
      handle = value
    },
    onEvent: (event) => {
      if (event.type === 'command') console.log(event.exitCode)
    },
  })
  action.update({ backend: createShellBackend(), theme: 'light' })
  return action
}

export async function exitCodeOfLs(): Promise<number | undefined> {
  const report = await handle?.run('ls')
  return report?.exitCode
}

export const outputOfLs = (terminal: DocsTerminal): Promise<string> => terminal.run('ls').then((report) => report.output)

export const component: typeof DocsTerminal = DocsTerminal
