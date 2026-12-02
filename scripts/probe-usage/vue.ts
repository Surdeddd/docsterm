import { createApp, h, ref } from 'vue'
import { DocsTerminal } from 'docsterm/vue'
import { createShellBackend } from 'docsterm/shell'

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
