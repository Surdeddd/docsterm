import type { Locale } from 'docsterm'

export interface VueStrings {
  documentTitle: string
  title: string
  lead: string
  back: string
  themeToggle: string
  runStatus: string
  unmount: string
  mount: string
  mountedState: string
  unmountedState: string
  handleMembers: string
  report: string
  notifications: string
  lastNotification: string
  notifyReady: string
  notifyError: string
  notifyEvent: string
  placeholder: string
  terminalLabel: string
}

const en: VueStrings = {
  documentTitle: 'docsterm - Vue component',
  title: 'Vue component',
  lead: 'This page renders docsterm/vue with plain render functions. The theme is a prop, the button below calls run() through a template ref, and the other one unmounts the component and mounts it again.',
  back: 'back to the demo',
  themeToggle: 'switch theme',
  runStatus: 'run orbit status through the handle',
  unmount: 'unmount the terminal',
  mount: 'mount the terminal',
  mountedState: 'terminal: mounted',
  unmountedState: 'terminal: unmounted',
  handleMembers: 'handle: {members}',
  report: 'run() resolved: exit {exitCode}, "{line}"',
  notifications: 'notifications: {count}',
  lastNotification: 'last notification: {text}',
  notifyReady: 'ready',
  notifyError: 'error: {message}',
  notifyEvent: 'event: {event}',
  placeholder: 'the terminal is unmounted',
  terminalLabel: 'shell - docsterm/vue',
}

const ru: VueStrings = {
  documentTitle: 'docsterm - компонент для Vue',
  title: 'Компонент для Vue',
  lead: 'Эта страница рендерит docsterm/vue обычными render-функциями. Тема передаётся пропом, кнопка ниже вызывает run() через template ref, а другая убирает компонент и монтирует его снова.',
  back: 'назад к демо',
  themeToggle: 'сменить тему',
  runStatus: 'запустить orbit status через handle',
  unmount: 'убрать терминал',
  mount: 'вернуть терминал',
  mountedState: 'терминал: смонтирован',
  unmountedState: 'терминал: убран',
  handleMembers: 'хэндл: {members}',
  report: 'run() вернул: код {exitCode}, «{line}»',
  notifications: 'уведомлений: {count}',
  lastNotification: 'последнее уведомление: {text}',
  notifyReady: 'ready',
  notifyError: 'error: {message}',
  notifyEvent: 'event: {event}',
  placeholder: 'терминал убран',
  terminalLabel: 'shell - docsterm/vue',
}

const catalogs: Record<Locale, VueStrings> = { en, ru }

export const getVueStrings = (locale: Locale): VueStrings => catalogs[locale]
