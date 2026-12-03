import '../fonts'
import '@xterm/xterm/css/xterm.css'
import '../style.css'
import { dynamic, render } from '@solidjs/web'
import { createComponent, createSignal, flush, merge, Show, type Component } from 'solid-js'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/solid'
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
import { getSolidStrings } from './strings'

type Tag = Component<Record<string, unknown>>

const locale = pageLocale()
const page = getPageStrings(locale)
const strings = getSolidStrings(locale)

const tags = new Map<string, Tag>()

function h(tag: string, props: Record<string, unknown> = {}, ...children: unknown[]) {
  let component = tags.get(tag)
  if (!component) {
    component = dynamic(() => tag, { static: true }) as Tag
    tags.set(tag, component)
  }
  return createComponent(component, merge(props, { children }))
}

function App() {
  const [theme, setTheme] = createSignal<PageTheme>(pageTheme())
  const [mounted, setMounted] = createSignal(true)
  const [mounts, setMounts] = createSignal(1)
  const [notification, setNotification] = createSignal<string | undefined>()
  let handle: DocsTerminalHandle | undefined

  const toggleTheme = () => {
    const next: PageTheme = theme() === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    remember(THEME_KEY, next)
    setTheme(next)
  }

  const runStatus = () => {
    handle?.focus()
    handle?.run('orbit status').catch(() => undefined)
  }

  const remount = () => {
    setMounted(false)
    flush()
    setMounts((count) => count + 1)
    setMounted(true)
  }

  const button = (id: string, label: string, onClick: () => void) =>
    h('button', { type: 'button', class: 'action ghost', id, onClick }, label)

  const terminal = () =>
    createComponent(DocsTerminal, {
      id: 'solid-terminal',
      class: 'terminal-slot',
      backend: createOrbitBackend(page.shellBanner),
      locale,
      get theme() {
        return { ...terminalThemes[theme()] }
      },
      pageContext: { title: strings.title },
      fontFamily: TERMINAL_FONT,
      fontSize: TERMINAL_FONT_SIZE,
      ref: (value) => {
        handle = value
      },
      onReady: () => setNotification(strings.notificationReady),
      onError: (error) => setNotification(fill(strings.notificationError, { message: String(error) })),
      onEvent: (event) => setNotification(describeEvent(event, page)),
    })

  return h(
    'main',
    { class: 'react-page' },
    h('a', { class: 'text-link', href: `${import.meta.env.BASE_URL}${location.search}` }, strings.back),
    h('h1', { class: 'react-title' }, strings.title),
    h('p', { class: 'prose' }, strings.lead),
    h(
      'div',
      { class: 'react-controls' },
      button('solid-theme', strings.themeToggle, toggleTheme),
      button('solid-run', strings.runStatus, runStatus),
      button('solid-remount', strings.remount, remount),
    ),
    h(
      'p',
      { class: 'react-stats' },
      h(
        'span',
        {
          id: 'solid-mounts',
          get 'data-count'() {
            return mounts()
          },
        },
        () => fill(strings.mounts, { count: mounts() }),
      ),
      h('span', { id: 'solid-notification' }, () => {
        const text = notification()
        return text === undefined ? strings.notificationNone : fill(strings.notification, { text })
      }),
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
      createComponent(Show, {
        get when() {
          return mounted()
        },
        children: terminal,
      }),
    ),
  )
}

document.title = strings.documentTitle
const app = document.getElementById('app')
if (app) render(App, app)
