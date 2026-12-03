import '../fonts'
import '@xterm/xterm/css/xterm.css'
import '../style.css'
import { h, render } from 'preact'
import { useMemo, useRef, useState } from 'preact/hooks'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/preact'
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
import { getPreactStrings } from './strings'

const locale = pageLocale()
const page = getPageStrings(locale)
const strings = getPreactStrings(locale)

function App() {
  const [theme, setTheme] = useState<PageTheme>(pageTheme)
  const [mounted, setMounted] = useState(true)
  const [mounts, setMounts] = useState(1)
  const [notification, setNotification] = useState<string | undefined>()
  const [report, setReport] = useState<string | undefined>()
  const backend = useMemo(() => createOrbitBackend(page.shellBanner), [mounts])
  const terminal = useRef<DocsTerminalHandle | null>(null)

  const toggleTheme = () => {
    const next: PageTheme = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    remember(THEME_KEY, next)
    setTheme(next)
  }

  const runStatus = () => {
    terminal.current?.focus()
    terminal.current
      ?.run('orbit status')
      .then(({ exitCode, output }) =>
        setReport(fill(strings.report, { exitCode, firstLine: output.split('\n')[0] ?? '' })),
      )
      .catch(() => undefined)
  }

  const remount = () => {
    setMounted(false)
    setTimeout(() => {
      setMounts((count) => count + 1)
      setMounted(true)
    }, 0)
  }

  const button = (id: string, label: string, onClick: () => void) =>
    h('button', { type: 'button', class: 'action ghost', id, onClick }, label)

  return h(
    'main',
    { class: 'react-page' },
    h('a', { class: 'text-link', href: `${import.meta.env.BASE_URL}${location.search}` }, strings.back),
    h('h1', { class: 'react-title' }, strings.title),
    h('p', { class: 'prose' }, strings.lead),
    h(
      'div',
      { class: 'react-controls' },
      button('preact-theme', strings.themeToggle, toggleTheme),
      button('preact-run', strings.runStatus, runStatus),
      button('preact-remount', strings.remount, remount),
    ),
    h(
      'p',
      { class: 'react-stats' },
      h('span', { id: 'preact-mounts', 'data-count': mounts }, fill(strings.mounts, { count: mounts })),
      h('span', { id: 'preact-report' }, report ?? strings.reportNone),
      h(
        'span',
        { id: 'preact-notification' },
        notification === undefined ? strings.notificationNone : fill(strings.notification, { text: notification }),
      ),
    ),
    h(
      'figure',
      { class: 'terminal-frame' },
      h(
        'figcaption',
        { class: 'terminal-label' },
        h('span', { class: 'dot', 'aria-hidden': 'true' }),
        h('span', {}, strings.terminalLabel),
      ),
      mounted
        ? h(DocsTerminal, {
            ref: terminal,
            id: 'preact-terminal',
            class: 'terminal-slot',
            backend,
            locale,
            theme: { ...terminalThemes[theme] },
            pageContext: { title: strings.title },
            fontFamily: TERMINAL_FONT,
            fontSize: TERMINAL_FONT_SIZE,
            onReady: () => setNotification(strings.notificationReady),
            onError: (error) => setNotification(fill(strings.notificationError, { message: String(error) })),
            onEvent: (event) => setNotification(describeEvent(event, page)),
          })
        : null,
    ),
  )
}

document.title = strings.documentTitle
const app = document.getElementById('app')
if (app) render(h(App, {}), app)
