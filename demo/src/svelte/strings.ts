import type { Locale } from 'docsterm'

export interface SveltePageStrings {
  documentTitle: string
  title: string
  lead: string
  back: string
  themeToggle: string
  runStatus: string
  unmount: string
  mount: string
  unmounted: string
  noNotification: string
  notification: string
  notificationReady: string
  notificationError: string
  notificationCount: string
  noReport: string
  report: string
  labelComponent: string
  labelAction: string
  runSmall: string
  smallReport: string
}

const en: SveltePageStrings = {
  documentTitle: 'docsterm - Svelte component and action',
  title: 'Svelte, the component and the action',
  lead: 'The large terminal is the DocsTerminal component, the small one is the docsTerminal action on a plain div. Switching the theme must keep what was typed, and unmounting must leave nothing behind.',
  back: 'back to the demo',
  themeToggle: 'switch theme',
  runStatus: 'run orbit status through the handle',
  unmount: 'unmount the terminal',
  mount: 'mount the terminal',
  unmounted: 'the terminal is unmounted',
  noNotification: 'no notification yet',
  notification: 'last notification: {text}',
  notificationReady: 'ready',
  notificationError: 'error: {message}',
  notificationCount: 'notifications: {count}',
  noReport: 'no report yet',
  report: 'report: exit {code} · {output}',
  labelComponent: 'shell - docsterm/svelte component',
  labelAction: 'shell - docsterm/svelte action',
  runSmall: 'run echo through the action handle',
  smallReport: 'action report: exit {code} · {output}',
}

const ru: SveltePageStrings = {
  documentTitle: 'docsterm - компонент и action для Svelte',
  title: 'Svelte: компонент и action',
  lead: 'Большой терминал - компонент DocsTerminal, маленький - action docsTerminal на обычном div. Смена темы должна сохранять набранное, а размонтирование - ничего не оставлять после себя.',
  back: 'назад к демо',
  themeToggle: 'сменить тему',
  runStatus: 'запустить orbit status через handle',
  unmount: 'убрать терминал',
  mount: 'вернуть терминал',
  unmounted: 'терминал убран',
  noNotification: 'уведомлений пока нет',
  notification: 'последнее уведомление: {text}',
  notificationReady: 'готов',
  notificationError: 'ошибка: {message}',
  notificationCount: 'уведомлений: {count}',
  noReport: 'отчёта пока нет',
  report: 'отчёт: код {code} · {output}',
  labelComponent: 'shell - компонент docsterm/svelte',
  labelAction: 'shell - action docsterm/svelte',
  runSmall: 'выполнить echo через handle у action',
  smallReport: 'отчёт action: код {code} · {output}',
}

export const sveltePageStrings = (locale: Locale): SveltePageStrings => (locale === 'ru' ? ru : en)
