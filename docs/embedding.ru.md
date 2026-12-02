# Встраивание docsterm

Рецепты, как поставить терминал на сайт документации. Сам API описан в [справочнике](./reference.ru.md).

English version: [embedding.md](./embedding.md)

## Содержание

- [Общие правила](#общие-правила)
- [Чистый JavaScript и Vite](#чистый-javascript-и-vite)
- [React](#react)
- [Next.js App Router](#nextjs-app-router)
- [Docusaurus](#docusaurus)
- [Vue](#vue)
- [Svelte](#svelte)
- [Solid](#solid)
- [Preact](#preact)
- [Angular](#angular)
- [Элемент `<docs-terminal>`](#элемент-docs-terminal)
- [Vue и VitePress](#vue-и-vitepress)
- [Astro и Starlight](#astro-и-starlight)
- [Обычный HTML с import map](#обычный-html-с-import-map)
- [Форма настроек AI](#форма-настроек-ai)
- [Сборщики и тесты](#сборщики-и-тесты)

## Общие правила

- **Таблица стилей.** Импортируйте `@xterm/xterm/css/xterm.css` один раз, в своём приложении. docsterm сам её не подключает.
- **Высота.** Задайте высоту контейнеру (или элементу `<docs-terminal>`). Терминал заполняет его и подстраивается при изменении размера и после загрузки веб-шрифтов.
- **Один бэкенд на терминал.** Объект бэкенда хранит сеанс (файлы, переменные, среду Python). Создайте его один раз на терминал и не пересоздавайте: новый объект — новый сеанс. После `dispose()` бэкенд можно запустить снова, это и нужно StrictMode в React и перемонтированию.
- **Серверный рендеринг.** Любой вход импортируется в Node без DOM, поэтому сборки Docusaurus, Next.js, VitePress и Astro работают. Сам терминал монтируется только в браузере: React-компонент рисует на сервере пустой `<div>`, а `defineDocsTerminal()` в Node ничего не делает.
- **Content-Security-Policy.** См. [таблицу в справочнике](./reference.ru.md#content-security-policy); коротко: xterm.js нужен `style-src 'unsafe-inline'`, а бэкендам JavaScript, Python и WASI — воркеры и WebAssembly или eval.

## Чистый JavaScript и Vite

```ts
import '@xterm/xterm/css/xterm.css'
import { DocsTerminal } from 'docsterm'
import { createJavaScriptBackend } from 'docsterm/javascript'

const terminal = new DocsTerminal({
  backend: createJavaScriptBackend({ globals: { apiBase: 'https://api.example.com' } }),
  theme: 'auto',
  welcome: 'Try: await fetch(apiBase).then((r) => r.status)',
})

const container = document.querySelector<HTMLElement>('#terminal')
if (container) {
  terminal.mount(container).catch((error: unknown) => console.error(error))
  window.addEventListener('pagehide', () => terminal.dispose(), { once: true })
}
```

`mount()` отклоняется, если бэкенд не запустился (причину терминал тоже покажет), и с `AbortError`, если раньше вызван `dispose()`. Vite ни для одного входа настраивать не нужно.

## React

```tsx
import '@xterm/xterm/css/xterm.css'
import { useRef, useState } from 'react'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/react'
import { createPyodideBackend } from 'docsterm/pyodide'

export function PythonPlayground({ locale }: { locale: 'en' | 'ru' }) {
  const [backend] = useState(() => createPyodideBackend({ packages: ['micropip', 'numpy'] }))
  const terminal = useRef<DocsTerminalHandle>(null)
  return (
    <section>
      <button type="button" onClick={() => terminal.current?.insert('import numpy as np')}>
        prefill an import
      </button>
      <DocsTerminal
        ref={terminal}
        backend={backend}
        locale={locale}
        theme="auto"
        aria-label="Python playground"
        onReady={(widget) => widget.focus()}
        onError={(error) => console.error(error)}
        style={{ height: 320 }}
      />
    </section>
  )
}
```

- **Постоянный бэкенд.** `useState(() => createXBackend())` создаёт его один раз на компонент; подойдёт и уровень модуля. Компонент перемонтирует терминал, как только проп `backend` становится другим объектом, так что `backend={createPyodideBackend()}` прямо в разметке перезапускал бы Python при каждой перерисовке.
- **StrictMode** в режиме разработки монтирует, размонтирует и монтирует снова. В итоге остаётся один рабочий терминал; бэкенд при необходимости освобождается и запускается заново.
- **Пропсы на лету.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel`, `screenReaderMode` и `onEvent` меняют работающий терминал. Объекты `theme` и `pageContext` сравниваются по значению, так что встроенные объекты допустимы; встроенная стрелочная функция в `onEvent` стоит одного дешёвого обновления на каждую перерисовку. `welcome` читается только при монтировании.
- **Ref-хэндл.** У `DocsTerminalHandle` есть `run`, `insert`, `focus`, `clear` и только для чтения `element` (элемент терминала, а без него — `div`-контейнер). Вызовы до появления терминала, например из layout-эффекта родителя или пока `backend` равен `undefined`, ждут его; после размонтирования `run()` отклоняется с `AbortError`.
- **Колбэки.** `onReady(terminal)` получает `DocsTerminal`, когда показано первое приглашение; `onError(error)` получает ошибки монтирования (без него они уходят в `console.error`).
- **Атрибуты контейнера.** `id`, `title`, `role`, `className`, `style`, `aria-*` и `data-*` достаются `<div>`-контейнеру. `aria-label` подписывает сам терминал, если не задан `ariaLabel`.

## Next.js App Router

`docsterm/react` начинается с `'use client'`, так что серверный компонент может его отрисовать, но не может передать бэкенд: бэкенд содержит функции, а они не переходят с сервера на клиент. Создавайте бэкенд в клиентском компоненте:

```tsx
'use client'

import '@xterm/xterm/css/xterm.css'
import { useState } from 'react'
import { DocsTerminal } from 'docsterm/react'
import { createShellBackend } from 'docsterm/shell'

export function DocsShell() {
  const [backend] = useState(() =>
    createShellBackend({ cwd: '/app', files: { app: { 'package.json': '{ "name": "demo" }\n' } } }),
  )
  return <DocsTerminal backend={backend} theme="auto" style={{ height: 300 }} />
}
```

Сохраните его как `components/docs-shell.tsx` и рисуйте с любой страницы:

```tsx
import { DocsShell } from '@/components/docs-shell'

export default function Page() {
  return (
    <main>
      <h1>Getting started</h1>
      <DocsShell />
    </main>
  )
}
```

## Docusaurus

`docsterm/react` работает в MDX-страницах без `<BrowserOnly>`. Компонент `src/components/ShellTerminal.tsx`, который следует цветовому режиму сайта и добавляет на страницу кнопки запуска:

```tsx
import '@xterm/xterm/css/xterm.css'
import { useEffect, useState } from 'react'
import { useColorMode } from '@docusaurus/theme-common'
import { attachRunButtons, type DocsTerminal as Widget } from 'docsterm'
import { DocsTerminal } from 'docsterm/react'
import { createShellBackend } from 'docsterm/shell'

export default function ShellTerminal() {
  const { colorMode } = useColorMode()
  const [backend] = useState(() =>
    createShellBackend({
      cwd: '/project',
      files: { project: { 'README.md': '# orbit\n' } },
      commands: { orbit: (ctx) => (ctx.argv[1] === 'init' ? 'Project initialized.\n' : 'usage: orbit init\n') },
    }),
  )
  const [terminal, setTerminal] = useState<Widget | null>(null)

  useEffect(() => {
    if (!terminal) return
    return attachRunButtons(document.querySelector('article') ?? document.body, terminal)
  }, [terminal])

  return <DocsTerminal backend={backend} theme={colorMode} onReady={setTerminal} style={{ height: 320 }} />
}
```

На странице:

```mdx
import ShellTerminal from '@site/src/components/ShellTerminal'

# Getting started

<pre data-docsterm-run><code>{`$ orbit init
Project initialized.`}</code></pre>

<ShellTerminal />
```

- `theme={colorMode}` следует за переключателем в шапке; `theme="auto"` следил бы только за операционной системой.
- Эффект подключает кнопки, когда терминал готов, и возвращает функцию очистки: при уходе со страницы кнопки исчезают, а следующая страница подключает свои.
- Обычные блоки кода в тройных обратных кавычках тоже получат кнопки с `selector: 'pre.prism-code code'`: их строки `.token-line` читаются по одной, а приглашения `$` выделяют команды. Этот селектор находит все блоки кода, а блок без приглашений выполняется целиком, так что на страницах с несколькими языками оставайтесь на `data-docsterm-run`.
- Виджет берёт для AI заголовок, описание и подзаголовки страницы. Передайте `pageContext`, если они не описывают содержимое.

## Vue

`docsterm/vue` экспортирует `DocsTerminal` — компонент для Vue 3, написанный через `defineComponent` и render-функцию. Это не однофайловый компонент, поэтому дополнительная сборка проекту не нужна. `vue` — необязательная peer-зависимость с диапазоном `*`, так что установка docsterm никогда не конфликтует с вашей версией Vue. Компонент поддерживается начиная с Vue 3.3: 2026-12-03 его запускали на Vue 3.3.0, 3.4.38, 3.5.1, 3.5.2 и 3.5.46 (серверный рендеринг, настоящий терминал в jsdom и `vue-tsc` на верном и на неверном шаблоне). Vue 2 не поддерживается: при монтировании компонента там бросается `docsterm/vue needs Vue 3.3 or newer, but found Vue 2.7.16. In a project on an older Vue use the <docs-terminal> element from docsterm/element.` (текст ошибки английский); Vue 3.0–3.2 не обещаны.

```sh
npm install docsterm @xterm/xterm vue
```

```vue
<script setup lang="ts">
import '@xterm/xterm/css/xterm.css'
import { ref } from 'vue'
import { createPyodideBackend } from 'docsterm/pyodide'
import { DocsTerminal } from 'docsterm/vue'

const backend = createPyodideBackend({ packages: ['micropip', 'numpy'] })
const terminal = ref<InstanceType<typeof DocsTerminal>>()
const report = (error: unknown) => console.error(error)
</script>

<template>
  <button type="button" @click="terminal?.insert('import numpy as np')">prefill an import</button>
  <DocsTerminal
    ref="terminal"
    :backend="backend"
    theme="auto"
    aria-label="Python playground"
    style="height: 320px"
    @ready="(widget) => widget.focus()"
    @error="report"
  />
</template>
```

Пропсы — это [опции виджета](./reference.ru.md#опции-виджета); в шаблоне они пишутся в kebab-case:

| Проп | Тип | Изменение |
| --- | --- | --- |
| `backend` | `Backend` | Другой объект перемонтирует терминал и стирает сеанс; `undefined` убирает его, пока бэкенд не вернётся |
| `ai` | `AIProvider` | Применяется на лету |
| `locale` | `'en'` или `'ru'` | Применяется на лету |
| `theme` | `'light'`, `'dark'`, `'auto'` или `TerminalTheme` | Применяется на лету; сравнивается по значению, поэтому `reactive`-тема, изменённая на месте, замечается |
| `font-family`, `font-size` | строка, число | Применяются на лету |
| `page-context` | `Partial<PageContext>` | Применяется на лету; сравнивается по значению |
| `aria-label` | строка | Применяется на лету. Проп называется `ariaLabel`, а атрибут `aria-label` — тот же проп |
| `screen-reader-mode` | логический | Применяется на лету |
| `welcome` | строка | Читается только при монтировании |

| Уведомление | Данные | Когда |
| --- | --- | --- |
| `@ready` | виджет `DocsTerminal` | Показано первое приглашение |
| `@error` | причина (`unknown`) | Монтирование не удалось. Без слушателя причина пишется в `console.error`, как у React-компонента; её печатает и сам терминал |
| `@event` | [`DocsTerminalEvent`](./reference.ru.md#управляющий-api) | Каждое событие. Во Vue это `onEvent`: слушатель, записанный любым из двух способов, вызывается один раз на событие |

| Член хэндла | Что делает |
| --- | --- |
| `run(text)` | Выполняет `text`, как будто его набрали и нажали Enter; завершается значением `{ exitCode, output }` |
| `insert(text)` | Набирает `text` у курсора без Enter |
| `focus()` | Фокусирует терминал |
| `clear()` | Очищает экран |
| `element` | Элемент терминала, а без него — `div`-контейнер; `null` после размонтирования |

- **Постоянный бэкенд.** `<script setup>` выполняется один раз на экземпляр компонента, так что `const` там достаточно; подойдёт и уровень модуля. Компонент перемонтирует терминал, как только проп `backend` становится другим объектом, так что `:backend="createPyodideBackend()"` прямо в шаблоне перезапускал бы Python при каждой перерисовке. `backend` может быть `undefined`, пока он загружается через `import()`: до его появления ничего не монтируется.
- **Реактивные значения.** Компонент отдаёт виджету «сырые» `backend`, `ai`, `theme` и `pageContext`, даже если вы передали прокси из `ref()` или `reactive()`, так что бэкенд никогда не работает через прокси. Свою ссылку на бэкенд всё же держите в `shallowRef` или помечайте `markRaw`: глубокий `ref` отдаёт вашему коду прокси, и вызов через него бэкенда с `#private`-состоянием бросает `TypeError`. `reactive`-объекты `theme` и `pageContext`, изменённые на месте, замечаются; объект в `shallowRef` замечается, когда его заменяют.
- **Хэндл и типы.** `ref="terminal"` вместе с `ref<InstanceType<typeof DocsTerminal>>()` типизирован, как и `useTemplateRef` — способ Vue 3.5, которого нет во Vue 3.3 и 3.4; `DocsTerminalHandle` тоже экспортируется. Вызовы до появления терминала, например из `onMounted` соседнего компонента или пока `backend` равен `undefined`, ждут его и выполняются по порядку; после размонтирования `run()` отклоняется с `AbortError`.
- **Атрибуты хоста.** `id`, `class`, `style`, `title`, `role`, `aria-*`, `data-*` и нативные слушатели вроде `@click` достаются `div`-хосту. `aria-label` подписывает сам терминал, а не `div`; если записаны и `aria-label`, и `ariaLabel`, побеждает `ariaLabel` в любом порядке, как у React-компонента.
- **`<KeepAlive>`.** Деактивированный терминал остаётся смонтированным и сохраняет историю экрана и сеанс. Пока он скрыт, Vue очищает template ref родителя, так что держите хэндл, если он нужен в это время: он продолжает работать.
- **`<Transition>`.** С `v-if` терминал освобождается, как только его компонент начинает уходить, так что рамка гаснет пустой, а при возвращении монтируется новый терминал. Чтобы гас сам терминал, скрывайте его через `v-show`: он остаётся смонтированным, гаснет вместе с текстом и историей экрана и показывает тот же сеанс снова.
- **`<Suspense>`.** С асинхронным родителем терминал монтируется, когда Suspense разрешится, в хост, который уже находится в документе.
- **Серверный рендеринг.** Компонент рисует пустой `div`-хост с его атрибутами и не трогает DOM; терминал монтируется после гидратации, без предупреждения о гидратации. Импорт `docsterm/vue` в Node не имеет побочных эффектов.

## Svelte

`docsterm/svelte` экспортирует action `docsTerminal` и компонент `DocsTerminal.svelte` поверх него.

## Solid

`docsterm/solid` экспортирует компонент для Solid: опции как пропсы, колбэк-пропсы для уведомлений и хэндл через ref.

## Preact

`docsterm/preact` экспортирует компонент для Preact с теми же пропсами и хэндлом, что у React-компонента.

## Angular

`docsterm/angular` экспортирует standalone-компонент `DocsTerminalComponent`: входы для опций, выходы для уведомлений и хэндл в виде публичных методов.

## Элемент `<docs-terminal>`

`docsterm/element` регистрирует пользовательский элемент для Vue, Svelte, Astro, VitePress, Starlight, Hugo или обычного HTML. Он живёт в light DOM, поэтому `xterm.css` и шрифты страницы к нему применяются.

```ts
import '@xterm/xterm/css/xterm.css'
import { defineDocsTerminal, type DocsTerminalElement } from 'docsterm/element'
import { createShellBackend } from 'docsterm/shell'

defineDocsTerminal()

const element = document.querySelector<DocsTerminalElement>('docs-terminal#cli')
if (element) {
  element.backend = createShellBackend({ cwd: '/project' })
  element.theme = { background: '#1e1e2e', foreground: '#cdd6f4' }
  element.addEventListener('docsterm-error', (event) => {
    if (event.detail.phase === 'init') console.warn(event.detail.message)
  })
  element.addEventListener('docsterm-ready', () => element.terminal?.setOptions({ screenReaderMode: true }))
  void element.run('ls').then((report) => console.info(report.exitCode))
}
```

`defineDocsTerminal(tagName = 'docs-terminal')` регистрирует элемент. Сам импорт модуля ничего не регистрирует; повторный вызов ничего не делает; в Node функция ничего не делает. Если имя уже занято другим элементом, она бросает ошибку — передайте другое имя.

| Атрибут | Значение |
| --- | --- |
| `backend` | Встроенный бэкенд с настройками по умолчанию, загружается по требованию: `shell`, `javascript`, `pyodide` или `websocket` |
| `url` | Адрес сервера для `backend="websocket"` (обязателен) |
| `locale` | `en`, `ru` или тег языка вроде `ru-RU` |
| `theme` | `light`, `dark` или `auto` |
| `font-size` | Размер шрифта в пикселях |
| `font-family` | Семейство шрифтов |
| `aria-label` | Доступное имя терминала |
| `screen-reader-mode` | Логический: если он есть, режим экранного диктора xterm включён |
| `welcome` | Приветствие, читается при монтировании |

| Свойство | Значение |
| --- | --- |
| `backend` | Любой `Backend`; важнее атрибута |
| `theme` | `'light'`, `'dark'`, `'auto'` или объект `TerminalTheme`; важнее атрибута |
| `ai` | `AIProvider` |
| `pageContext` | `Partial<PageContext>` для AI |
| `onEvent` | Вызывается для каждого [события](./reference.ru.md#управляющий-api) |
| `terminal` | Смонтированный `DocsTerminal` или `null` (только чтение) |
| `error` | Почему терминал создать не удалось (сбой загрузки, см. ниже), или `null` (только чтение) |

Методы: `run(text)`, `insert(text)`, `clear()` и `focus()`, как у [`DocsTerminal`](./reference.ru.md#управляющий-api). `run()`, `insert()` и `clear()`, вызванные до появления бэкенда, ждут его. Опции без атрибута и свойства задаются через `element.terminal.setOptions()` после события `docsterm-ready`.

События: `docsterm-event` для каждого события, а также `docsterm-ready` и `docsterm-error`. Это `CustomEvent` с событием в `detail`; они всплывают и проходят сквозь теневые корни. `docsterm-error` приходит для фаз `init`, `run` и `ai`, так что сбои запуска отбирайте по `detail.phase === 'init'`. Неверное имя в `backend` или websocket без `url` приходят как `docsterm-error` с фазой `init` на языке атрибута `locale`, а без него — на языке браузера.

Жизненный цикл:

- Элемент монтируется, когда он в документе и у него есть бэкенд. Новое свойство `backend` или смена атрибута `backend` или `url` перемонтирует его один раз; остальные атрибуты применяются к работающему терминалу.
- Удаление элемента освобождает терминал и отклоняет ждущие вызовы `run()` с `AbortError`. Освобождение ждёт микрозадачу, поэтому перенос элемента в пределах одной задачи сохраняет сеанс.
- После сбоя загрузки (неверное имя в `backend`, websocket без `url`, модуль бэкенда не загрузился) `run()` отклоняется, пока не изменится свойство `backend` или атрибут `backend` либо `url`. Причина лежит в `element.error` и в `div.docsterm-error` внутри элемента, а `docsterm-error` приходит один раз — в микрозадаче, когда текущий скрипт закончится, так что его получит и слушатель, добавленный в том же скрипте сразу после `defineDocsTerminal()`; слушатель, добавленный позже, например после `await`, читает вместо этого `element.error`. Перенос элемента по странице не сообщает об ошибке заново. Если не запустился сам терминал, его ошибка остаётся видна внутри элемента, и `run()` отклоняется с ней.
- Элемент получает `display: block`, если ваш CSS не задал другое значение. Высота берётся из вашего CSS.
- Уже вложенные дочерние элементы остаются над терминалом; запасной текст для читателей без JavaScript кладите в `<noscript>`.
- Свойства можно задавать когда угодно, в том числе до вызова `defineDocsTerminal()`: они подхватятся при обновлении элемента.
- TypeScript: `document.querySelector('docs-terminal')` возвращает `DocsTerminalElement`, а `addEventListener` знает три события (`DocsTerminalElementEventMap`). Для своего имени тега нужна своя запись в `HTMLElementTagNameMap` или `querySelector<DocsTerminalElement>(…)`.

## Vue и VitePress

[Компонент `docsterm/vue`](#vue) рисует на сервере пустой `div` и монтирует терминал в браузере после гидратации, так что странице не нужен `<ClientOnly>`.

### VitePress

Зарегистрируйте компонент и подключите стили один раз, в теме.

`.vitepress/theme/index.ts`:

```ts
import '@xterm/xterm/css/xterm.css'
import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import { DocsTerminal } from 'docsterm/vue'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('DocsTerminal', DocsTerminal)
  },
} satisfies Theme
```

Страница:

```md
<script setup lang="ts">
import { useData } from 'vitepress'
import { createShellBackend } from 'docsterm/shell'

const { isDark } = useData()
const backend = createShellBackend({ cwd: '/project' })
</script>

# Getting started

<DocsTerminal :backend="backend" :theme="isDark ? 'dark' : 'light'" style="height: 300px" />
```

- `:theme` следует за переключателем оформления VitePress; простой `theme="auto"` следит только за операционной системой.
- Без глобальной регистрации напишите `import { DocsTerminal } from 'docsterm/vue'` в блоке `<script setup>` страницы, а импорт стилей оставьте в теме.
- Каждая точка входа docsterm импортируется в Node, так что бэкенд из пакета можно создавать прямо в начале `<script setup>`: сервер лишь рисует пустой хост. Бэкенд, который должен загружаться только в браузере, например ваш модуль, читающий `window`, импортируйте в `onMounted` и держите в `shallowRef`. Компонент рисует хост и ждёт, пока бэкенд появится:

```md
<script setup lang="ts">
import { onMounted, shallowRef } from 'vue'
import type { Backend } from 'docsterm'
import { DocsTerminal } from 'docsterm/vue'

const backend = shallowRef<Backend>()
onMounted(async () => {
  const { createShellBackend } = await import('docsterm/shell')
  backend.value = createShellBackend({ cwd: '/project' })
})
</script>

<DocsTerminal :backend="backend" style="height: 300px" />
```

### Nuxt

Nuxt рисует страницу на сервере и гидратирует её; компонент ведёт себя так же. Подключите стили в `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  css: ['@xterm/xterm/css/xterm.css'],
})
```

Импортируйте компонент там, где он нужен. Это работает при включённых автоимпортах Nuxt, а также когда `imports.autoImport` и каталоги `components` отключены:

```vue
<script setup lang="ts">
import { DocsTerminal } from 'docsterm/vue'
import { createShellBackend } from 'docsterm/shell'

const backend = createShellBackend({ cwd: '/project' })
</script>

<template>
  <DocsTerminal :backend="backend" theme="auto" style="height: 300px" />
</template>
```

Чтобы писать `<DocsTerminal>` на любой странице без импорта, пусть его зарегистрирует локальный модуль. `modules/docsterm.ts`:

```ts
import { addComponent, defineNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  meta: { name: 'docsterm' },
  setup() {
    addComponent({ name: 'DocsTerminal', export: 'DocsTerminal', filePath: 'docsterm/vue' })
  },
})
```

Страница, которая чего-то ждёт в своём `<script setup>`, — асинхронный родитель внутри `<Suspense>` Nuxt: терминал монтируется, когда страница разрешится.

### Элемент вместо компонента

[`<docs-terminal>`](#элемент-docs-terminal) остаётся способом поставить терминал на страницу, которая не является приложением Vue, или в приложение Vue, которое не может импортировать компонент. Во Vue ему нужен `isCustomElement` в опциях компилятора и вызов `defineDocsTerminal()` до монтирования приложения; в VitePress его нужно ставить внутрь `<ClientOnly>`, потому что сервер не может задать его свойство `backend`.

## Astro и Starlight

Компонент Astro `src/components/Terminal.astro`. Astro собирает `<script>` и выполняет его один раз на страницу, сколько бы терминалов на ней ни было.

```astro
---
interface Props {
  backend?: 'shell' | 'javascript' | 'pyodide'
  height?: string
}
const { backend = 'shell', height = '300px' } = Astro.props
---

<docs-terminal backend={backend} style={`height: ${height}`}></docs-terminal>

<script>
  import '@xterm/xterm/css/xterm.css'
  import { defineDocsTerminal } from 'docsterm/element'

  defineDocsTerminal()

  const syncTheme = () => {
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
    for (const element of document.querySelectorAll('docs-terminal')) element.setAttribute('theme', theme)
  }
  new MutationObserver(syncTheme).observe(document.documentElement, { attributeFilter: ['data-theme'] })
  syncTheme()
</script>
```

Синхронизация темы следует за переключателем темы Starlight, который ставит `data-theme` на `<html>`; на сайте без него уберите синхронизацию и напишите `theme="auto"`. Компонент используется из MDX:

```mdx
import Terminal from '../../components/Terminal.astro'

<Terminal backend="javascript" height="260px" />
```

Для бэкенда со своими файлами или командами задайте свойство из скрипта:

```astro
<docs-terminal id="orbit-terminal" theme="auto" style="height: 320px"></docs-terminal>

<script>
  import '@xterm/xterm/css/xterm.css'
  import { attachRunButtons } from 'docsterm'
  import { defineDocsTerminal, type DocsTerminalElement } from 'docsterm/element'
  import { createShellBackend } from 'docsterm/shell'

  defineDocsTerminal()
  const element = document.querySelector<DocsTerminalElement>('#orbit-terminal')
  if (element) {
    element.backend = createShellBackend({ cwd: '/project', files: { project: { 'README.md': '# orbit\n' } } })
    attachRunButtons(document.querySelector('main') ?? document.body, element)
  }
</script>
```

С клиентским роутером Astro выполняйте этот код в обработчике `astro:page-load` и вызывайте очистку кнопок запуска перед сменой страницы.

## Обычный HTML с import map

Без сборки: import map сообщает браузеру, где лежат docsterm и его зависимости. Фиксируйте точные версии.

```html
<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <title>Начало работы</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@6.0.0/css/xterm.css" />
    <script type="importmap">
      {
        "imports": {
          "docsterm": "https://cdn.jsdelivr.net/npm/docsterm@0.8.0/dist/index.js",
          "docsterm/element": "https://cdn.jsdelivr.net/npm/docsterm@0.8.0/dist/element/index.js",
          "docsterm/shell": "https://cdn.jsdelivr.net/npm/docsterm@0.8.0/dist/shell/index.js",
          "@xterm/xterm": "https://cdn.jsdelivr.net/npm/@xterm/xterm@6.0.0/lib/xterm.mjs",
          "@xterm/addon-fit": "https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.11.0/lib/addon-fit.mjs",
          "@xterm/addon-unicode11": "https://cdn.jsdelivr.net/npm/@xterm/addon-unicode11@0.9.0/lib/addon-unicode11.mjs",
          "acorn": "https://cdn.jsdelivr.net/npm/acorn@8.18.0/dist/acorn.mjs"
        }
      }
    </script>
  </head>
  <body>
    <pre data-docsterm-run><code>$ ls /project</code></pre>
    <docs-terminal id="cli" theme="auto" style="height: 320px"></docs-terminal>
    <script type="module">
      import { attachRunButtons } from 'docsterm'
      import { defineDocsTerminal } from 'docsterm/element'
      import { createShellBackend } from 'docsterm/shell'

      defineDocsTerminal()
      /** @type {import('docsterm/element').DocsTerminalElement | null} */
      const element = document.querySelector('#cli')
      if (element) {
        element.backend = createShellBackend({ cwd: '/project', files: { project: { 'notes.txt': 'hello\n' } } })
        attachRunButtons(document.body, element)
      }
    </script>
  </body>
</html>
```

- Собственные модули docsterm импортируют друг друга по относительным путям, поэтому записи нужны только «голым» именам: всегда `@xterm/xterm`, `@xterm/addon-fit` и `@xterm/addon-unicode11`, а для бэкенда JavaScript ещё `acorn`. Встроенные бэкенды из атрибута `backend="…"` загружают свои модули относительно `dist/element/index.js` и записей не требуют.
- Бэкенд Python загружает среду с jsDelivr по URL, ему запись тоже не нужна.
- Для `docsterm/react` и `docsterm/anthropic` нужно сопоставить `react` и `@anthropic-ai/sdk` с их сборками в виде ES-модулей; для них лучше взять сборщик.

## Форма настроек AI

Ключи приносят читатели. Сохраните ключ туда, откуда его читает провайдер, и дайте терминалу новый провайдер — перезагружать страницу не нужно.

```ts
import { keyStore, type DocsTerminal } from 'docsterm'
import { ANTHROPIC_KEY_NAME, createAnthropicProvider } from 'docsterm/anthropic'
import { createOpenAIProvider, defaultKeyName } from 'docsterm/openai'

export function useAnthropic(terminal: DocsTerminal, key: string) {
  keyStore.set(ANTHROPIC_KEY_NAME, key)
  terminal.setAI(createAnthropicProvider())
}

export function useOpenRouter(terminal: DocsTerminal, key: string, model: string) {
  keyStore.set(defaultKeyName({ preset: 'openrouter' }), key)
  terminal.setAI(createOpenAIProvider({ preset: 'openrouter', model }))
}

export function forgetKeys() {
  keyStore.clear(ANTHROPIC_KEY_NAME)
  keyStore.clear(defaultKeyName({ preset: 'openrouter' }))
}
```

Панель настроек демо, `demo/src/ai-settings.ts`, — полный пример. Прежде чем выпускать свою, прочтите раздел [Ключи, ошибки и ответы](./reference.ru.md#ключи-ошибки-и-ответы): ключи в `localStorage` доступны любому скрипту с вашего источника.

## Сборщики и тесты

- Vite, webpack 5 (Docusaurus, Next.js), Rollup и esbuild не требуют настройки. С версии 0.8 бэкенд Python не использует npm-пакет `pyodide`, так что уберите `optimizeDeps.exclude: ['pyodide']` и обходные настройки webpack, добавленные для старых версий.
- Vite может предупредить, что директива `'use client'` в `docsterm/react` проигнорирована; предупреждение безвредно.
- Воркеры JavaScript и WASI собираются из исходного текста функций. Не пропускайте docsterm через `keepNames` в esbuild или инструментирование покрытия istanbul: вставленные ими вспомогательные функции внутри воркера не существуют.
- В тестах с jsdom (Vitest, Jest) подставьте заглушку `window.matchMedia`: без неё xterm.js не открывается. Виджет загружает xterm и через ES-сборку, и через CommonJS.
