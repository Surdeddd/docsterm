import { defineComponent, h, ref, shallowRef } from 'vue'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminal } from 'docsterm/vue'
import { describeEvent } from '../event-log'
import { fill, getPageStrings } from '../i18n'
import { createOrbitBackend } from '../orbit'
import {
  pageLocale,
  pageTheme,
  remember,
  TERMINAL_FONT,
  TERMINAL_FONT_SIZE,
  terminalThemes,
  THEME_KEY,
  type PageTheme,
} from '../page'
import { getVueStrings } from './strings'

const locale = pageLocale()
const strings = getVueStrings(locale)
const pageStrings = getPageStrings(locale)
const pageContext = { title: strings.title }

export const App = defineComponent({
  name: 'VueDemo',
  setup() {
    const backend = createOrbitBackend(pageStrings.shellBanner)
    const theme = ref<PageTheme>(pageTheme())
    const shown = ref(true)
    const notifications = ref({ count: 0, last: '' })
    const members = ref('')
    const report = ref('')
    const terminal = shallowRef<InstanceType<typeof DocsTerminal> | null>(null)

    const notify = (text: string) => {
      notifications.value = { count: notifications.value.count + 1, last: text }
    }

    const toggleTheme = () => {
      const next: PageTheme = theme.value === 'dark' ? 'light' : 'dark'
      document.documentElement.dataset.theme = next
      remember(THEME_KEY, next)
      theme.value = next
    }

    const toggleTerminal = () => {
      shown.value = !shown.value
      if (!shown.value) {
        members.value = ''
        report.value = ''
      }
    }

    const runStatus = () => {
      terminal.value?.focus()
      terminal.value?.run('orbit status').then(
        ({ exitCode, output }) => {
          report.value = fill(strings.report, { exitCode, line: output.split('\n')[0] ?? '' })
        },
        () => undefined,
      )
    }

    return () =>
      h('main', { class: 'vue-page' }, [
        h('a', { class: 'text-link', href: `${import.meta.env.BASE_URL}${location.search}` }, strings.back),
        h('h1', { class: 'vue-title' }, strings.title),
        h('p', { class: 'prose' }, strings.lead),
        h('div', { class: 'vue-controls' }, [
          h('button', { type: 'button', class: 'action ghost', id: 'vue-theme', onClick: toggleTheme }, strings.themeToggle),
          h(
            'button',
            { type: 'button', class: 'action ghost', id: 'vue-run', disabled: !shown.value, onClick: runStatus },
            strings.runStatus,
          ),
          h(
            'button',
            { type: 'button', class: 'action ghost', id: 'vue-toggle', onClick: toggleTerminal },
            shown.value ? strings.unmount : strings.mount,
          ),
        ]),
        h('p', { class: 'vue-stats' }, [
          h(
            'span',
            { id: 'vue-mounted', 'data-mounted': String(shown.value) },
            shown.value ? strings.mountedState : strings.unmountedState,
          ),
          h(
            'span',
            { id: 'vue-notifications', 'data-count': notifications.value.count },
            fill(strings.notifications, { count: notifications.value.count }),
          ),
          report.value ? h('span', { id: 'vue-report' }, report.value) : null,
          members.value ? h('span', { id: 'vue-handle' }, fill(strings.handleMembers, { members: members.value })) : null,
          notifications.value.last
            ? h('span', { id: 'vue-last' }, fill(strings.lastNotification, { text: notifications.value.last }))
            : null,
        ]),
        h('figure', { class: 'terminal-frame' }, [
          h('figcaption', { class: 'terminal-label' }, [
            h('span', { class: 'dot', 'aria-hidden': 'true' }),
            h('span', strings.terminalLabel),
          ]),
          shown.value
            ? h(DocsTerminal, {
                ref: terminal,
                id: 'vue-terminal',
                class: 'terminal-slot',
                backend,
                locale,
                theme: terminalThemes[theme.value],
                pageContext,
                fontFamily: TERMINAL_FONT,
                fontSize: TERMINAL_FONT_SIZE,
                onReady: () => {
                  members.value = Object.keys(terminal.value ?? {})
                    .sort()
                    .join(', ')
                  notify(strings.notifyReady)
                },
                onError: (error: unknown) =>
                  notify(fill(strings.notifyError, { message: error instanceof Error ? error.message : String(error) })),
                onEvent: (event: DocsTerminalEvent) =>
                  notify(fill(strings.notifyEvent, { event: describeEvent(event, pageStrings) })),
              })
            : h('p', { class: 'terminal-slot vue-placeholder', id: 'vue-placeholder' }, strings.placeholder),
        ]),
      ])
  },
})
