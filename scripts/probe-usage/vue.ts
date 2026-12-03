import { createApp, h, ref } from 'vue'
import type { Backend } from 'docsterm'
import { DocsTerminal, type DocsTerminalProps } from 'docsterm/vue'
import { createShellBackend } from 'docsterm/shell'

declare const late: Backend | undefined

export const lateProps: DocsTerminalProps = { backend: late }

export const withLateBackend = h(DocsTerminal, { backend: late })

const terminal = ref<InstanceType<typeof DocsTerminal> | null>(null)

createApp({
  render: () =>
    h(DocsTerminal, {
      ref: terminal,
      backend: createShellBackend({ cwd: '/project' }),
      theme: 'auto',
      locale: 'en',
      onReady: (widget) => widget.focus(),
      onError: (error) => console.error(error),
      onEvent: (event) => console.info(event.type),
    }),
})

export const usage = async (): Promise<number> => {
  const report = await terminal.value?.run('ls')
  terminal.value?.insert('pwd')
  terminal.value?.clear()
  terminal.value?.focus()
  return report?.exitCode ?? terminal.value?.element?.childElementCount ?? 0
}
