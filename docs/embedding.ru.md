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

`docsterm/svelte` работает со Svelte 4 и 5. Он экспортирует компонент `DocsTerminal` и действие `docsTerminal`, на котором компонент построен.

Поддерживаются: Svelte 4.0.0 и новее, а также Svelte 5.0.0 и новее. 2026-12-03 упакованный пакет монтировался, обновлялся, отправлял уведомления и размонтировался на 4.0.0, 4.1.2, 4.2.20, 5.0.0, 5.20.0 и 5.60.0, а тесты этого репозитория идут на 4.2.20 и 5.59.2. Peer-зависимость `svelte` необязательная и без диапазона версий, поэтому сайт на любой другой версии Svelte всё равно может установить docsterm, например чтобы пользоваться только [элементом `<docs-terminal>`](#элемент-docs-terminal). Svelte 3.59.2 тот же прогон тоже прошёл, но Svelte 3 не поддерживается.

```sh
npm install docsterm @xterm/xterm
```

Svelte 5:

```svelte
<script lang="ts">
  import '@xterm/xterm/css/xterm.css'
  import { DocsTerminal } from 'docsterm/svelte'
  import { createShellBackend } from 'docsterm/shell'

  const backend = createShellBackend({ cwd: '/project', files: { project: { 'README.md': '# orbit\n' } } })
  let terminal = $state.raw<DocsTerminal>()
  let dark = $state(false)
</script>

<button type="button" onclick={() => void terminal?.run('ls -la')}>list files</button>
<button type="button" onclick={() => (dark = !dark)}>switch theme</button>
<DocsTerminal
  bind:this={terminal}
  {backend}
  theme={dark ? 'dark' : 'light'}
  aria-label="Project shell"
  onReady={(widget) => widget.focus()}
  onError={(error) => console.error(error)}
  style="height: 320px"
/>
```

Svelte 4 слушает события вместо колбэк-пропсов:

```svelte
<script>
  import '@xterm/xterm/css/xterm.css'
  import { DocsTerminal } from 'docsterm/svelte'
  import { createShellBackend } from 'docsterm/shell'

  const backend = createShellBackend({ cwd: '/project' })
  let terminal
</script>

<button type="button" on:click={() => terminal.run('ls -la')}>list files</button>
<DocsTerminal
  bind:this={terminal}
  {backend}
  theme="auto"
  on:ready={(event) => event.detail.focus()}
  on:error={(event) => console.error(event.detail)}
  style="height: 320px"
/>
```

Действие ставит такой же терминал на любой готовый элемент, в обеих мажорных версиях:

```svelte
<script>
  import '@xterm/xterm/css/xterm.css'
  import { docsTerminal } from 'docsterm/svelte'
  import { createShellBackend } from 'docsterm/shell'

  const backend = createShellBackend()
  let handle = null
</script>

<div style="height: 320px" use:docsTerminal={{ backend, theme: 'auto', handle: (value) => (handle = value) }}></div>
<button type="button" on:click={() => handle?.run('ls')}>list files</button>
```

- **Постоянный бэкенд.** Создайте его один раз: `const` в скрипте или уровень модуля. Другой объект `backend` перемонтирует терминал и стирает сеанс. `backend` может быть `undefined` вначале, например пока он загружается через `import()`: до его появления ничего не монтируется.
- **Бэкенд в `$state` оборачивается в прокси.** Svelte 5 проксирует простые объекты, лежащие в `$state`, а любой бэкенд именно такой. Терминал при этом работает, но получает прокси, а не созданный вами объект (`this` в методах бэкенда — прокси), Svelte читает объект целиком вглубь, чтобы следить за ним, а повторное присваивание того же объекта переменной `$state` создаёт новый прокси, то есть новый бэкенд, и терминал перемонтируется. Бэкенд, который вы заменяете, держите в `$state.raw`, а тот, который не заменяете, — в обычной `const`.
- **Пропсы на лету.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` и `screenReaderMode` меняют работающий терминал; `welcome` читается только при монтировании. `theme` и `pageContext` сравниваются по значению, так что встроенные объекты допустимы, а объект в `$state`, изменённый на месте (`theme.background = '#000'`), тоже замечается.
- **Два способа слушать.** Колбэк-пропсы `onReady(terminal)`, `onError(error)` и `onEvent(event)` — основной способ в Svelte 5. Те же три уведомления отправляются и как события `ready`, `error` и `event` с данными в `event.detail`: это основной способ в Svelte 4, и в 5 он продолжает работать как `on:ready={...}`. Если использовать оба, каждый сработает по одному разу. Без пропса `onError` неудачное монтирование пишется в `console.error`, если только слушатель события `error` не вызовет `event.preventDefault()` (событие отменяемое).
- **Экземпляр.** У `DocsTerminal` есть `run`, `insert`, `focus`, `clear` и только для чтения `element` (`div`-контейнер), доступные через `bind:this`; держите его в `$state.raw` или в обычной `let`, как в примерах, потому что объект в `$state` оборачивается в прокси. Вызовы до появления терминала, например пока `backend` равен `undefined`, ждут его; после уничтожения компонента `run()` отклоняется с `AbortError`. Это относится и к вызовам сразу после `mount()` из Svelte 5, до того как отработали эффекты компонента; навсегда ожидающим такой вызов остаётся, только если компонент уничтожен до первого запуска его эффектов. Svelte 4 убирает методы с экземпляра при `$destroy()`.
- **Атрибуты контейнера.** `id`, `title`, `role`, `class`, `style`, `aria-*` и `data-*` достаются `div`-контейнер. `aria-label` подписывает сам терминал, если не задан `ariaLabel`. `style` — строка. `class` принимает то, что принимает элемент в вашей версии: строку в Svelte 4 и в Svelte 5 до 5.16, строки, массивы и объекты начиная с Svelte 5.16. Тип допускает массивы и объекты в любой версии; в более старой массив попадёт в атрибут как текст (`a,[object Object]`).
- **Действие.** `use:docsTerminal={{ backend, theme, onReady, onError, onEvent, handle }}` принимает опции компонента без атрибутов контейнера. `handle` — колбэк, который получает хэндл (`run`, `insert`, `focus`, `clear`, `element`) при запуске действия, ещё раз, если передать другой колбэк, и `null`, когда узел уходит. Действие не может вернуть значение в шаблон ни в одной из версий, а колбэку не нужны ни стор, ни привязанная переменная. Полученный хэндл держите в обычной `let` или в `$state.raw`: хэндл в `$state` оборачивается в прокси, как бэкенд.
- **Прикрепления.** Svelte 5.32 и новее могут использовать то же действие как прикрепление через собственный `fromAction` из Svelte, так что второй реализации нет: `<div {@attach fromAction(docsTerminal, () => ({ backend, theme }))}></div>`, где `import { fromAction } from 'svelte/attachments'`. Прикрепление не заглядывает внутрь объекта, который возвращает функция, поэтому тема в `$state`, изменённая на месте, не будет замечена: передайте `$state.snapshot(theme)` или присвойте новый объект. Собственного прикрепления `docsterm/svelte` не экспортирует: `svelte/attachments` нет в Svelte 4, и импорт сломал бы вход там.
- **Серверный рендеринг.** Импорт `docsterm/svelte` не трогает DOM. Компонент рисует только пустой `div`-контейнер с его атрибутами, а действие на сервере не запускается, поэтому терминал появляется в браузере после гидратации. Компонент поставляется исходником под условием экспорта `svelte`, так что сборщик должен компилировать `.svelte`-файлы из `node_modules` (проверены Vite с `@sveltejs/vite-plugin-svelte` и SvelteKit); одно действие — обычный JavaScript и импортируется где угодно. Без этого условия `import { DocsTerminal } from 'docsterm/svelte'` всё равно разрешается, а при использовании компонент отвечает одной фразой, в которой названо недостающее условие.
- **Настройки компилятора.** Компонент написан в синтаксисе, который компилируют обе версии, без TypeScript, так что препроцессор не нужен. Если конфиг Svelte 5 принудительно включает `runes: true`, исключите `node_modules`, как это делает `sv create`; принудительный режим отверг бы его `export let`.
- **Типы.** Пропсы, события, методы и доступный только для чтения `element` компонента типизированы одинаково в Svelte 4 и 5 (проверено `svelte-check` в обеих), и компонент не типизирован как `any`. Неизвестные пропсы и неверные значения отмечаются. В Svelte 5 компонент присваивается собственному типу `Component<DocsTerminalProps, DocsTerminalExports>` из Svelte, и `mount(DocsTerminal, { target, props })` проходит проверку типов. В Svelte 4 проходят проверку `new DocsTerminal(...)`, `$set`, `$on`, `$destroy` и `<svelte:component this={DocsTerminal}>`, но `ComponentType<SvelteComponent<DocsTerminalProps>>` и `ComponentProps<DocsTerminal>` из Svelte 4 компонент не принимают (у типа его экземпляра нет `$$`, `$$set`, `$capture_state` и `$inject_state`): для пропсов используйте `DocsTerminalProps`.

### SvelteKit

`docsterm/svelte` не требует ни `browser`-проверки, ни `ssr = false`. Предотрисованная страница и страница, отрисованная на сервере, отдают пустой `div`-контейнер, а терминал монтируется после гидратации:

```svelte
<script>
  import '@xterm/xterm/css/xterm.css'
  import { onMount } from 'svelte'
  import { DocsTerminal } from 'docsterm/svelte'

  let backend = $state.raw()

  onMount(async () => {
    const { createShellBackend } = await import('docsterm/shell')
    backend = createShellBackend({ cwd: '/project', files: { project: { 'README.md': '# orbit\n' } } })
  })
</script>

<DocsTerminal {backend} theme="auto" style="height: 320px" />
```

- Любой вход `docsterm` импортируется в Node, поэтому обычный `import { createShellBackend } from 'docsterm/shell'` на верхнем уровне тоже работает на сервере. Создание бэкенда в `onMount` (или за динамическим `import()` там же) оставляет сеанс вне сервера: ничего не строится на каждый запрос, а тяжёлый бэкенд (Python, WASI) загружается только в браузере читателя. Пока бэкенд не появился, компонент получает `backend` равным `undefined`.
- Добавьте `export const prerender = true` в `+page.js` для статической страницы и опустите его для страницы, рендерящейся на сервере; компонент ведёт себя одинаково.
- Конфигурация `sv create` по умолчанию включает `runes: true` для ваших файлов и не трогает `node_modules`, а именно это нужно компоненту.

Для страниц на mdsvex импортируйте компонент в блоке `<script>` в начале `.svx`-файла и пишите его как HTML между пустыми строками в Markdown. Там это обычный компонент Svelte с теми же пропсами.

## Solid

`docsterm/solid` экспортирует компонент для Solid: опции как пропсы, колбэк-пропсы для уведомлений и хэндл через ref.

## Preact

`docsterm/preact` экспортирует компонент для Preact с теми же пропсами и хэндлом, что у React-компонента.

## Angular

`docsterm/angular` экспортирует standalone-компонент `DocsTerminalComponent` (селектор `docsterm-terminal`): опции — это входы (inputs), три уведомления — выходы (outputs), а хэндл — публичные методы. Поддерживаются Angular 18.0 и новее (с 18 по 22), с zone.js и без него, и серверный рендеринг Angular; что и когда запускали, сказано в [справочнике](./reference.ru.md#angular). Peer-зависимость `@angular/core` необязательна, с диапазоном `*`, так что приложение на более старом Angular всё равно может установить docsterm, например ради элемента `<docs-terminal>`.

```sh
npm install docsterm
```

Подключите таблицу стилей xterm один раз на всё приложение: в массиве `styles` файла `angular.json` (`"node_modules/@xterm/xterm/css/xterm.css"`) или в начале `src/styles.css`:

```css
@import '@xterm/xterm/css/xterm.css';
```

```ts
import { Component, viewChild } from '@angular/core'
import { DocsTerminalComponent } from 'docsterm/angular'
import { createShellBackend } from 'docsterm/shell'

@Component({
  selector: 'app-shell',
  imports: [DocsTerminalComponent],
  template: `
    <button type="button" (click)="listFiles()">list files</button>
    <docsterm-terminal
      [backend]="backend"
      theme="auto"
      aria-label="Project shell"
      style="height: 320px"
      (terminalReady)="status = 'ready'"
      (terminalError)="failure = $event"
    />
  `,
})
export class ShellComponent {
  readonly backend = createShellBackend({ cwd: '/project' })
  readonly terminal = viewChild.required(DocsTerminalComponent)
  status = 'starting'
  failure: unknown = null

  listFiles() {
    void this.terminal().run('ls -la')
  }
}
```

- **Постоянный бэкенд.** Поле класса создаёт его один раз на экземпляр компонента. Компонент перемонтирует терминал, как только `[backend]` становится другим объектом, так что `[backend]="createShellBackend()"` прямо в шаблоне перезапускал бы сеанс при каждом проходе change detection.
- **Хэндл.** `run`, `insert`, `focus`, `clear` и только для чтения `element` — публичные методы компонента. Достаньте их через `viewChild(DocsTerminalComponent)` или переменную шаблона: `<docsterm-terminal #shell />` и `<button (click)="shell.run('ls')">`. Вызовы до появления терминала, например пока `[backend]` равен `undefined`, ждут его; после уничтожения компонента `run()` отклоняется с `AbortError`.
- **Уведомления.** `(terminalReady)` получает `DocsTerminal`, когда показано первое приглашение, `(terminalError)` получает ошибки монтирования (без подписчика они уходят в `console.error`), `(terminalEvent)` получает каждое [событие](./reference.ru.md#управляющий-api). Префикс в названиях сделан намеренно: `error` — ещё и имя DOM-события, а `(event)="log($event)"` читается плохо. Входа `onEvent` нет: его заменяет `(terminalEvent)`.
- **Входы на лету.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` и `screenReaderMode` меняют работающий терминал. Объекты `theme` и `pageContext` сравниваются по значению, так что встроенный объект допустим, а изменённый на месте уходит в терминал, когда родительский вид проверяется в следующий раз (после события, изменения сигнала или `markForCheck()`, как и для любого изменения на месте); `welcome` читается только при монтировании.
- **Хост-элемент.** Терминал монтируется внутрь самого `<docsterm-terminal>`, поэтому `id`, `class`, `style`, `title`, `role`, `aria-*` и `data-*` остаются там, где вы их написали. Элемент имеет `display: block`, пока ваш CSS не скажет иначе; задайте ему высоту. Атрибут `aria-label` или привязка `[aria-label]` подписывает сам терминал, а не хост-элемент, если не задан `ariaLabel` (как в React-компоненте); `[attr.aria-label]` не читается: он лишь задаёт атрибут хост-элемента.
- **Зона и бесзональный режим.** Терминал создаётся и вызывается вне зоны Angular, поэтому нажатия клавиш, изменение размера и вывод команд не запускают change detection; три выхода вызываются внутри зоны, так что слушатель в шаблоне обновляет вид и с `provideZoneChangeDetection()` (с zone.js), и с `provideZonelessChangeDetection()`. Angular 21 и новее по умолчанию работают без zone.js; в Angular 18 и 19 бесзональный провайдер называется `provideExperimentalZonelessChangeDetection`.
- **Серверный рендеринг.** При SSR Angular (`ng add @angular/ssr`) сервер рисует пустой элемент `<docsterm-terminal>` с его атрибутами и больше ничего: компонент не трогает DOM на сервере и монтирует терминал в браузере после первого рендера. Проверка `isPlatformBrowser` в вашем коде не нужна.
- **Линковка.** Модуль собран в частичном режиме (partial) Angular, и ваша сборка (Angular CLI или любой сборщик с линкером Angular) линкует его как любую другую библиотеку. Скрипт, который импортирует `docsterm/angular` в чистом Node без сборки, должен сначала загрузить `@angular/compiler` (`import '@angular/compiler'`); приложению это не нужно.

Если вам удобнее пользовательский элемент, `<docs-terminal>` работает в Angular с `CUSTOM_ELEMENTS_SCHEMA`. Определите его один раз в браузере, передайте бэкенд как свойство и читайте события через `(docsterm-ready)` и `(docsterm-error)`:

```ts
import { Component, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core'
import { defineDocsTerminal } from 'docsterm/element'
import { createShellBackend } from 'docsterm/shell'

defineDocsTerminal()

@Component({
  selector: 'app-shell',
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: '<docs-terminal [backend]="backend" theme="auto" style="height: 320px"></docs-terminal>',
})
export class ShellComponent {
  readonly backend = createShellBackend({ cwd: '/project' })
}
```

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
