import type { Locale } from 'docsterm'

export interface SolidStrings {
  documentTitle: string
  title: string
  lead: string
  themeToggle: string
  runStatus: string
  remount: string
  mounts: string
  notificationNone: string
  notification: string
  notificationReady: string
  notificationError: string
  back: string
  terminalLabel: string
}

const en: SolidStrings = {
  documentTitle: 'docsterm - Solid component',
  title: 'Solid, through a ref handle',
  lead: 'This page renders docsterm/solid. The theme is a prop, a button calls run() through the ref handle, and another unmounts the component and mounts it again.',
  themeToggle: 'switch theme',
  runStatus: 'run orbit status through the handle',
  remount: 'unmount and mount again',
  mounts: 'mounts: {count}',
  notificationNone: 'last notification: none yet',
  notification: 'last notification: {text}',
  notificationReady: 'ready',
  notificationError: 'error: {message}',
  back: 'back to the demo',
  terminalLabel: 'shell - docsterm/solid',
}

const ru: SolidStrings = {
  documentTitle: 'docsterm - компонент для Solid',
  title: 'Solid и ref-метки',
  lead: 'Эта страница рендерит docsterm/solid. Тема приходит через проп, одна кнопка вызывает run() через ref-метку, другая убирает компонент и монтирует его снова.',
  themeToggle: 'сменить тему',
  runStatus: 'запустить orbit status через ref',
  remount: 'убрать и смонтировать снова',
  mounts: 'монтирований: {count}',
  notificationNone: 'последнее уведомление: пока нет',
  notification: 'последнее уведомление: {text}',
  notificationReady: 'готов',
  notificationError: 'ошибка: {message}',
  back: 'назад к демо',
  terminalLabel: 'shell - docsterm/solid',
}

export function getSolidStrings(locale: Locale): SolidStrings {
  return locale === 'ru' ? ru : en
}
