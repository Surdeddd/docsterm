import type { Locale } from 'docsterm'

export interface PreactStrings {
  documentTitle: string
  title: string
  lead: string
  themeToggle: string
  runStatus: string
  remount: string
  mounts: string
  reportNone: string
  report: string
  notificationNone: string
  notification: string
  notificationReady: string
  notificationError: string
  back: string
  terminalLabel: string
}

const en: PreactStrings = {
  documentTitle: 'docsterm - Preact component',
  title: 'Preact, through a ref handle',
  lead: 'This page renders docsterm/preact. The theme is a prop, a button calls run() through the ref handle, and another unmounts the component and mounts it again.',
  themeToggle: 'switch theme',
  runStatus: 'run orbit status through the handle',
  remount: 'unmount and mount again',
  mounts: 'mounts: {count}',
  reportNone: 'last report: none yet',
  report: 'last report: exit {exitCode} · {firstLine}',
  notificationNone: 'last notification: none yet',
  notification: 'last notification: {text}',
  notificationReady: 'ready',
  notificationError: 'error: {message}',
  back: 'back to the demo',
  terminalLabel: 'shell - docsterm/preact',
}

const ru: PreactStrings = {
  documentTitle: 'docsterm - компонент для Preact',
  title: 'Preact и ref-метки',
  lead: 'Эта страница рендерит docsterm/preact. Тема приходит через проп, одна кнопка вызывает run() через ref-метку, другая убирает компонент и монтирует его снова.',
  themeToggle: 'сменить тему',
  runStatus: 'запустить orbit status через ref',
  remount: 'убрать и смонтировать снова',
  mounts: 'монтирований: {count}',
  reportNone: 'последний отчёт: пока нет',
  report: 'последний отчёт: код {exitCode} · {firstLine}',
  notificationNone: 'последнее уведомление: пока нет',
  notification: 'последнее уведомление: {text}',
  notificationReady: 'готов',
  notificationError: 'ошибка: {message}',
  back: 'назад к демо',
  terminalLabel: 'shell - docsterm/preact',
}

export function getPreactStrings(locale: Locale): PreactStrings {
  return locale === 'ru' ? ru : en
}
