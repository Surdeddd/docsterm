import type { Locale } from 'docsterm'

export interface AngularStrings {
  documentTitle: string
  title: string
  lead: string
  themeToggle: string
  runStatus: string
  unmount: string
  mount: string
  mounts: string
  notifications: string
  lastNotification: string
  report: string
  noTerminal: string
  back: string
  terminalLabel: string
  ariaLabel: string
}

const en: AngularStrings = {
  documentTitle: 'docsterm - Angular component',
  title: 'Angular, standalone',
  lead: 'This page renders DocsTerminalComponent from docsterm/angular, compiled ahead of time. Switching the theme goes through an input and must keep the terminal and everything typed into it; unmounting and mounting again gives a fresh one.',
  themeToggle: 'switch theme',
  runStatus: 'run orbit status through the handle',
  unmount: 'unmount the terminal',
  mount: 'mount the terminal',
  mounts: 'terminals mounted: {count}',
  notifications: 'notifications received: {count}',
  lastNotification: 'last notification: {kind} - {detail}',
  report: 'run() report: exit {exitCode}, output: {output}',
  noTerminal: 'The terminal is unmounted.',
  back: 'back to the demo',
  terminalLabel: 'shell - docsterm/angular',
  ariaLabel: 'Orbit shell',
}

const ru: AngularStrings = {
  documentTitle: 'docsterm - компонент для Angular',
  title: 'Angular, standalone',
  lead: 'Эта страница рендерит DocsTerminalComponent из docsterm/angular, собранный заранее (AOT). Смена темы идёт через вход и должна оставлять терминал и всё, что в нём набрано; размонтирование и повторное монтирование дают новый терминал.',
  themeToggle: 'сменить тему',
  runStatus: 'запустить orbit status через handle',
  unmount: 'размонтировать терминал',
  mount: 'смонтировать терминал',
  mounts: 'смонтировано терминалов: {count}',
  notifications: 'получено уведомлений: {count}',
  lastNotification: 'последнее уведомление: {kind} - {detail}',
  report: 'отчёт run(): код {exitCode}, вывод: {output}',
  noTerminal: 'Терминал размонтирован.',
  back: 'назад к демо',
  terminalLabel: 'shell - docsterm/angular',
  ariaLabel: 'Оболочка Orbit',
}

export const getAngularStrings = (locale: Locale): AngularStrings => (locale === 'ru' ? ru : en)
