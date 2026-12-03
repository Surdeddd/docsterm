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

`docsterm/vue` экспортирует компонент для Vue 3: опции как пропсы, события `ready`, `error` и `event` и хэндл через template ref.

## Svelte

`docsterm/svelte` экспортирует action `docsTerminal` и компонент `DocsTerminal.svelte` поверх него.

## Solid

Выбирайте вход по мажорной версии `solid-js` в вашем проекте. Пропсы, уведомления, хэндл и атрибуты хоста у обоих одинаковые.

| Ваш проект | Импорт | Что поставить рядом с docsterm |
| --- | --- | --- |
| Solid 1 (1.8.2 и более поздние 1.x), SolidStart | `docsterm/solid-v1` | `solid-js` |
| Solid 2 | `docsterm/solid` | `solid-js` и `@solidjs/web` |

Пакет объявляет `solid-js` и `@solidjs/web` необязательными peer-пакетами с диапазоном `*`, поэтому установка docsterm никогда не отказывает из-за вашего Solid; значение имеют заявления о поддержке ниже. Неверная пара ломается при импорте входа: в проекте на Solid 1 `docsterm/solid` останавливается в Node с `Cannot find package '@solidjs/web'` (TypeScript: `Cannot find module '@solidjs/web'`; Vite: `[MISSING_EXPORT] "deep" is not exported by "node_modules/solid-js/dist/solid.js"`, первое из пяти недостающих имён), а в проекте на Solid 2 `docsterm/solid-v1` — в Node с `Package subpath './store' is not defined by "exports"` в `package.json` пакета `solid-js` (TypeScript: `Module '"solid-js"' has no exported member 'JSX'`; Vite: `"./store"` или `"./web"` (какой встретится первым, зависит от версии Vite) `is not exported under the conditions [...] from package` и дальше путь к `solid-js`).

### Solid 1 и SolidStart

`docsterm/solid-v1` — компонент для Solid 1. Ставьте его вместе с Solid:

```sh
npm install docsterm @xterm/xterm solid-js
```

```tsx
import '@xterm/xterm/css/xterm.css'
import { createSignal } from 'solid-js'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/solid-v1'
import { createShellBackend } from 'docsterm/shell'

export function ShellTutorial() {
  const backend = createShellBackend({ cwd: '/project' })
  const [dark, setDark] = createSignal(false)
  let terminal: DocsTerminalHandle | undefined
  return (
    <>
      <button type="button" onClick={() => void terminal?.run('ls -la')}>
        list files
      </button>
      <button type="button" onClick={() => setDark(!dark())}>
        switch theme
      </button>
      <DocsTerminal
        ref={(handle) => {
          terminal = handle
        }}
        backend={backend}
        theme={dark() ? 'dark' : 'light'}
        aria-label="Project shell"
        onError={(error) => console.error(error)}
        style={{ height: '320px' }}
      />
    </>
  )
}
```

- **Поддерживаются Solid 1.8.2 и более поздние 1.x.** 2026-12-03 из упакованного пакета каждая из версий 1.8.2, 1.8.10, 1.8.23, 1.9.0 и 1.9.20 прошла: монтирование терминала, реактивный атрибут хоста, тему в store, изменённую на месте, хэндл, размонтирование и проверку типов файла с примером использования в режимах разрешения `nodenext`, `bundler` и `node10`. Ниже 1.8.2 компонент всё ещё работал (монтирование, смена опции, хэндл и размонтирование прошли на 1.0.7, 1.1.7, 1.2.6, 1.3.17, 1.4.0, 1.4.8, 1.5.0, 1.5.9, 1.6.0, 1.6.16, 1.7.0, 1.7.9, 1.7.12, 1.8.0 и 1.8.1), но TypeScript не везде мог проверить типы, и причины лежат в самих пакетах Solid: на 1.7.9, 1.7.12, 1.8.0 и 1.8.1 режим `nodenext` останавливается с `error TS2834` в `solid-js/types/render/hydration.d.ts` (относительный импорт без расширения файла); на 1.4.8 `nodenext` и `bundler` сообщают `error TS7016: Could not find a declaration file for module 'solid-js'`, а на 1.0.7, 1.1.7, 1.2.6 и 1.3.17 так же отвечают все три режима. Версии 1.5.0, 1.5.9, 1.6.0, 1.6.16 и 1.7.0 проверку типов прошли чисто.
- **Тело компонента выполняется один раз.** Создавайте бэкенд в нём или на уровне модуля. Новый объект `backend` перемонтирует терминал и стирает сеанс. Сигнал, который равен `undefined`, пока не завершится динамический `import()`, годится как `backend={backend()}`: пока значения нет, ничего не монтируется, а значение, вернувшееся к `undefined`, уничтожает терминал.
- **Бэкенд в сторе** попадает в терминал как прокси стора и выполняет команды как обычно. `setState('backend', next)` не заменяет сохранённый объект: Solid 1 вливает поля `next` в него, поэтому ничего не перемонтируется, а созданный вами бэкенд меняется на месте. Бэкенд, который вы собираетесь заменять, храните в сигнале.
- **Пропсы читаются при изменении.** Пишите `theme={dark() ? 'dark' : 'light'}` и не деструктурируйте `props` в обёртке. `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` и `screenReaderMode` обновляют работающий терминал; `welcome` читается при монтировании. `theme` и `pageContext` сравниваются по значению, поэтому подойдёт store: после `theme={state.theme}` вызов `setState('theme', 'background', '#ffffff')` доходит до терминала, а тот всегда получает простой объект из store и никогда — его прокси.
- **В Solid 1 сигналы обновляются сразу.** Группировки по микрозадачам, как в Solid 2, нет, поэтому две записи подряд — это два обновления: меняя бэкенд и другую опцию вместе, оберните их в `batch()`, иначе терминал сначала перемонтируется, а другую опцию получит уже после.
- **Условные классы — через `classList`.** `class` принимает строку, а условные — `classList={{ active: isActive() }}`; оба попадают на хост-`<div>`.
- **Колбэки.** `onReady(terminal)`, `onError(error)` (без него неудачное монтирование уходит в `console.error`) и `onEvent(event)` читаются в момент вызова, поэтому запускается самая новая функция, а замена любой из них терминалу ничего не стоит.
- **Ref-хэндл.** `ref={(handle) => …}` получает хэндл сразу, как только компонент создан. У `DocsTerminalHandle` есть `run`, `insert`, `focus`, `clear` и только для чтения `element` (элемент терминала, а без него — хост-`div`, когда он уже на странице; до этого и после — `null`). Вызовы до появления терминала ждут его по порядку; после уничтожения компонента `run()` отклоняется с `AbortError`.
- **Атрибуты хоста.** `id`, `title`, `class`, `classList`, `style`, `role`, `aria-*` и `data-*` попадают на хост-`<div>`. `aria-label` подписывает сам терминал, если не задан `ariaLabel`.

#### Серверный рендеринг и SolidStart

Импорт `docsterm/solid-v1` на сервере не трогает DOM, а рендер даёт только пустой хост-`<div>`; терминал монтируется в браузере после гидрации. Бэкенд, который нельзя грузить на сервере, импортируйте из `onMount`: на сервере он не выполняется:

```tsx
import '@xterm/xterm/css/xterm.css'
import { createSignal, onMount } from 'solid-js'
import type { Backend } from 'docsterm'
import { DocsTerminal } from 'docsterm/solid-v1'

export default function Playground() {
  const [backend, setBackend] = createSignal<Backend>()
  onMount(async () => {
    const { createJavaScriptBackend } = await import('docsterm/javascript')
    setBackend(createJavaScriptBackend())
  })
  return <DocsTerminal backend={backend()} theme="auto" style={{ height: '320px' }} />
}
```

- Проверено в SolidStart: проект из шаблона `solid-start-v2/basic` с `@solidjs/start` 2.2.4 (тег `latest` на тот момент), `solid-js` 1.9.20, Vite 8.1.4 и упакованным пакетом, с компонентом на маршруте. Маршрут запускали в боевой сборке и в dev-сервере, один раз с компонентом, импортированным напрямую, и один раз за `clientOnly` из `@solidjs/start`. В обоих случаях страница показала `ready`, `run()` через хэндл записал свой результат в терминал, а консоль браузера осталась без сообщений и без предупреждений.
- При прямом импорте в серверном HTML лежит хост-элемент (`<div data-hk="…" id="terminal" style="height:300px"></div>`), страница гидрируется на него, а терминал монтируется, когда `import()` завершился. `clientOnly` не нужен; за ним сервер не рисует ничего, и терминал появляется после импорта.

### Solid 2

`docsterm/solid` — компонент для Solid 2. Ставьте его вместе с peer-пакетами:

```sh
npm install docsterm @xterm/xterm solid-js @solidjs/web
```

```tsx
import '@xterm/xterm/css/xterm.css'
import { createSignal } from 'solid-js'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/solid'
import { createShellBackend } from 'docsterm/shell'

export function ShellTutorial() {
  const backend = createShellBackend({ cwd: '/project' })
  const [dark, setDark] = createSignal(false)
  let terminal: DocsTerminalHandle | undefined
  return (
    <>
      <button type="button" onClick={() => void terminal?.run('ls -la')}>
        list files
      </button>
      <button type="button" onClick={() => setDark(!dark())}>
        switch theme
      </button>
      <DocsTerminal
        ref={(handle) => {
          terminal = handle
        }}
        backend={backend}
        theme={dark() ? 'dark' : 'light'}
        aria-label="Project shell"
        onError={(error) => console.error(error)}
        style={{ height: '320px' }}
      />
    </>
  )
}
```

- **Поддерживаются Solid 2.0.0 и новее (`solid-js` и `@solidjs/web` 2.x).** 2026-12-03 из упакованного пакета каждая из версий 2.0.0 и 2.0.4 прошла: монтирование терминала, реактивный атрибут хоста, хэндл, размонтирование и смену темы без перемонтирования. Для Solid 1 есть `docsterm/solid-v1`: `@solidjs/web` для него не существует, а `onSettled`, `omit`, `merge` и `deep`, которые использует этот компонент, в solid-js 1.9.20 отсутствуют. Проверка типов: `nodenext` и `bundler` чистые. С `moduleResolution: node10` и `skipLibCheck: false` TypeScript выдаёт четыре ошибки внутри собственных типов Solid (`Cannot find module 'solid-js/internal'` в `@solidjs/web`, `Cannot find module '@solidjs/signals/attribution'` в `solid-js`) на 2.0.0, 2.0.1 и 2.0.4, в том числе для файла, который импортирует только `solid-js` и `@solidjs/web`; docsterm своих ошибок не добавляет, а с `skipLibCheck: true` проверка проходит.
- **Тело компонента выполняется один раз.** Создавайте бэкенд в нём или на уровне модуля. Новый объект `backend` перемонтирует терминал и стирает сеанс. Сигнал, который равен `undefined`, пока не завершится динамический `import()`, годится как `backend={backend()}`: пока значения нет, ничего не монтируется, а значение, вернувшееся к `undefined`, уничтожает терминал.
- **Бэкенд в сторе** попадает в терминал как прокси стора и выполняет команды как обычно. Запись в другое поле или повторное присваивание того же бэкенда ничего не меняет; присваивание другого бэкенда перемонтирует терминал, как и сигнал.
- **Пропсы читаются при изменении.** Пишите `theme={dark() ? 'dark' : 'light'}` и не деструктурируйте `props` в обёртке. `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` и `screenReaderMode` обновляют работающий терминал; `welcome` читается при монтировании. `theme` и `pageContext` сравниваются по значению, поэтому подойдёт store: после `theme={state.theme}` вызов `setState((draft) => { draft.theme.background = '#ffffff' })` доходит до терминала, а тот всегда получает простую копию и никогда — прокси store.
- **Колбэки.** `onReady(terminal)`, `onError(error)` (без него неудачное монтирование уходит в `console.error`) и `onEvent(event)` читаются в момент вызова, поэтому запускается самая новая функция, а замена любой из них терминалу ничего не стоит.
- **Ref-хэндл.** `ref={(handle) => …}` (или массив таких функций) получает хэндл сразу, как только компонент создан. У `DocsTerminalHandle` есть `run`, `insert`, `focus`, `clear` и только для чтения `element` (элемент терминала, а без него — хост-`div`, когда он уже на странице; до этого и после — `null`). Вызовы до появления терминала, например из колбэка `ref` или пока `backend` равен `undefined`, ждут его по порядку; после уничтожения компонента `run()` отклоняется с `AbortError`.
- **Атрибуты хоста.** `id`, `title`, `class`, `style`, `role`, `aria-*` и `data-*` попадают на хост-`<div>`; `class` принимает строку, объект и массив Solid, а `style` — строку или объект. `aria-label` подписывает сам терминал, если не задан `ariaLabel`.

#### Серверный рендеринг в Solid 2

Импорт `docsterm/solid` на сервере не трогает DOM, а рендер даёт только пустой хост-`<div>`; терминал монтируется в браузере после гидрации. `clientOnly` не нужен. Бэкенд, который нельзя грузить на сервере, импортируйте в браузере из `onSettled`: на сервере он не выполняется:

```tsx
import '@xterm/xterm/css/xterm.css'
import { createSignal, onSettled } from 'solid-js'
import type { Backend } from 'docsterm'
import { DocsTerminal } from 'docsterm/solid'

export default function Playground() {
  const [backend, setBackend] = createSignal<Backend>()
  onSettled(() => {
    void import('docsterm/javascript').then((module) => setBackend(module.createJavaScriptBackend()))
  })
  return <DocsTerminal backend={backend()} theme="auto" style={{ height: '320px' }} />
}
```

- Колбэк `onSettled` возвращает ничего или функцию очистки, поэтому `async` он быть не может; цепляйте `.then()`, как выше.
- Эту страницу проверили в полнофункциональном шаблоне Solid 2 (`solidjs/templates/solid-v2/fullstack`, он использует `@solidjs/vite-plugin` с включённым серверным рендерингом) в боевой сборке и в dev-сервере. В серверном HTML лежит `<div id="terminal" style="height:300px" …></div>`, страница гидрируется на этот элемент, терминал монтируется, когда `import()` завершился, `run()` через хэндл и смена `theme` работают, а консоль браузера остаётся пустой.
- SolidStart: `@solidjs/start` с тегом `latest` в npm (2.2.4) работает на Solid 1.9, поэтому проект на SolidStart использует `docsterm/solid-v1` ([выше](#solid-1-и-solidstart)). Этот вход берите в приложении на Solid 2, например в шаблоне выше.

## Preact

`docsterm/preact` — компонент для Preact 10 и 11 с теми же пропсами и хэндлом, что у React-компонента. Ставьте его вместе с Preact:

```sh
npm install docsterm @xterm/xterm preact
```

```tsx
import '@xterm/xterm/css/xterm.css'
import { useRef, useState } from 'preact/hooks'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/preact'
import { createShellBackend } from 'docsterm/shell'

export function ShellTutorial({ dark }: { dark: boolean }) {
  const [backend] = useState(() => createShellBackend({ cwd: '/project' }))
  const terminal = useRef<DocsTerminalHandle | null>(null)
  return (
    <>
      <button type="button" onClick={() => void terminal.current?.run('ls -la')}>
        list files
      </button>
      <DocsTerminal
        ref={terminal}
        backend={backend}
        theme={dark ? 'dark' : 'light'}
        aria-label="Project shell"
        onError={(error) => console.error(error)}
        style="height: 320px"
      />
    </>
  )
}
```

- **Поддерживаются Preact 10.7.2 и более поздние 10.x, а также Preact 11.0.0 и новее.** Пакет объявляет `preact` необязательным peer-пакетом с диапазоном `*`, поэтому установка docsterm никогда не отказывает из-за старого Preact; это предложение и есть заявление о поддержке. 2026-12-03 из упакованного пакета каждая из версий 10.7.2, 10.11.3, 10.19.7, 10.24.3, 10.29.8, 11.0.0 и 11.2.0 прошла: монтирование терминала, смену опции, хэндл, размонтирование и проверку типов файла с примером использования в режимах разрешения `nodenext`, `bundler` и `node10`. Ниже 10.7.2 компонент всё ещё работал (монтирование, смена опции, хэндл и размонтирование прошли на 10.0.5, 10.1.1, 10.4.8, 10.5.0, 10.5.15, 10.6.0, 10.6.6, 10.7.0 и 10.7.1), но режимы `nodenext` и `bundler` в TypeScript не нашли собственные типы Preact на 10.4.8, 10.5.0, 10.5.15, 10.6.0, 10.6.6, 10.7.0 и 10.7.1 (10.0.5 и 10.1.1 находились, `node10` находил на всех): `error TS7016: Could not find a declaration file for module 'preact'`, и она появляется на `import ... from 'preact'` в вашем коде тоже.
- **Один компонент для обеих версий и без `preact/compat`.** Это классовый компонент, и экземпляр класса может нести хэндл в обеих версиях: Preact 10 сам привязывает `ref` классового компонента к его экземпляру, а Preact 11 передаёт `ref` как проп, и docsterm привязывает к нему экземпляр сам. Поэтому он импортирует только `preact`: без `forwardRef`, без `preact/compat`, без alias. Если в проекте уже стоит alias `react` → `preact/compat`, `docsterm/preact` и `docsterm/react` работают рядом. Экспорт типизирован как функциональный компонент (чтобы тип `ref` остался `DocsTerminalHandle`), но во время работы это класс: используйте его в JSX или через `h()`, не вызывайте как функцию и не передавайте в `forwardRef`; `memo()` работает. В devtools он называется `DocsTerminal`.
- **Тип ref одинаков на обеих версиях.** `useRef<DocsTerminalHandle | null>(null)` и `createRef<DocsTerminalHandle>()` проходят проверку типов и с типами Preact 10, и с типами Preact 11. Во время работы значение — это экземпляр компонента; опирайтесь только на члены `DocsTerminalHandle`.
- **Держите бэкенд стабильным.** `useState(() => createXBackend())` создаёт его один раз на компонент; подойдёт и уровень модуля. Новый объект `backend` перемонтирует терминал и стирает сеанс, поэтому бэкенд, созданный прямо в рендере, перезапускается при каждой перерисовке. `backend` может быть `undefined`, пока он грузится через `import()`: до его появления ничего не монтируется.
- **Живые пропсы.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` и `screenReaderMode` обновляют работающий терминал; `welcome` читается при монтировании. `theme` и `pageContext` сравниваются по значению, поэтому встроенные объекты подходят. `onReady`, `onError` и `onEvent` читаются в момент вызова: запускается самая новая функция, а встроенная стрелка терминалу ничего не стоит.
- **Ref-хэндл.** У `DocsTerminalHandle` есть `run`, `insert`, `focus`, `clear` и только для чтения `element` (элемент терминала, а без него — хост-`div`). Вызовы до появления терминала, например из layout-эффекта родителя или пока `backend` равен `undefined`, ждут его; после размонтирования `run()` отклоняется с `AbortError`. Preact 11 ставит ref-объекту `null` при размонтировании; Preact 10 и Preact 11 с загруженным `preact/compat` оставляют в нём размонтированный экземпляр, и его методы безопасны (`run()` отклоняется, `element` равен `null`). Колбэк-ref получает `null` на обеих. В Preact 11 `useRef` требует начальное значение, поэтому `useRef<DocsTerminalHandle | null>(null)`.
- **Атрибуты хоста.** `id`, `title`, `role`, `class`, `className`, `style`, `aria-*` и `data-*` попадают на хост-`<div>`. `aria-label` подписывает сам терминал, если не задан `ariaLabel`.
- **Значения style — строки.** Preact 10 добавляет `px` к числу в объекте style, а Preact 11 нет (это переехало в `preact/compat`), поэтому `style={{ height: 320 }}` — это 320 пикселей на 10 и ничего на 11 в браузере, а серверный рендерер (`preact-render-to-string`) добавляет `px` на обеих версиях. Пишите `style="height: 320px"` или `style={{ height: '320px' }}`: на обеих версиях это одно и то же.

### Серверный рендеринг и Astro

Импорт `docsterm/preact` на сервере не трогает DOM, а `preact-render-to-string` рисует только пустой хост-`<div>`; терминал монтируется в браузере, когда компонент гидрируется. Бэкенд, который нельзя грузить на сервере, импортируйте из `useEffect`: на сервере он не выполняется.

В Astro добавьте `@astrojs/preact`, положите компонент в гидрируемый остров и грузите бэкенд внутри острова:

```tsx
import '@xterm/xterm/css/xterm.css'
import { useEffect, useState } from 'preact/hooks'
import type { Backend } from 'docsterm'
import { DocsTerminal } from 'docsterm/preact'

export default function Shell() {
  const [backend, setBackend] = useState<Backend | undefined>()
  useEffect(() => {
    void import('docsterm/shell').then((module) => setBackend(module.createShellBackend()))
  }, [])
  return <DocsTerminal backend={backend} theme="auto" style="height: 300px" />
}
```

```astro
---
import Shell from '../components/Shell.tsx'
---

<h1>Getting started</h1>
<Shell client:load />
```

- Проверено на Astro 7.4.14, `@astrojs/preact` 6.1.6 и Preact 11.2.0 в статической сборке: в собранной странице внутри острова лежит пустой хост `<div id="terminal" style="height: 300px">`, остров гидрируется на него, терминал монтируется, когда `import()` завершился, а `run()` через хэндл работает. Единственное сообщение в консоли — отсутствующий `favicon.ico` тестового сайта.
- Любая другая сборка на Preact подчиняется тому же правилу: компонент гидрируется как обычный компонент Preact, а бэкенд грузится там, где есть DOM и воркеры.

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

Сообщите Vue, что `docs-terminal` — пользовательский элемент, зарегистрируйте его до монтирования приложения и передайте бэкенд через `:backend`. Vue запишет его как свойство, потому что такое свойство у элемента есть.

```ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue({ template: { compilerOptions: { isCustomElement: (tag) => tag === 'docs-terminal' } } })],
})
```

```ts
import '@xterm/xterm/css/xterm.css'
import { createApp } from 'vue'
import { defineDocsTerminal } from 'docsterm/element'
import App from './App.vue'

defineDocsTerminal()
createApp(App).mount('#app')
```

```vue
<script setup lang="ts">
import { createShellBackend } from 'docsterm/shell'

const backend = createShellBackend({ cwd: '/project', files: { project: { 'README.md': '# demo\n' } } })
</script>

<template>
  <docs-terminal :backend="backend" theme="auto" style="height: 300px" />
</template>
```

VitePress сначала рисует страницы на сервере, где свойство задать нельзя. Зарегистрируйте элемент в теме, отметьте его как пользовательский в конфигурации и рисуйте внутри `<ClientOnly>`.

`.vitepress/config.ts`:

```ts
import { defineConfig } from 'vitepress'

export default defineConfig({
  vue: { template: { compilerOptions: { isCustomElement: (tag) => tag === 'docs-terminal' } } },
})
```

`.vitepress/theme/index.ts`:

```ts
import '@xterm/xterm/css/xterm.css'
import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import { defineDocsTerminal } from 'docsterm/element'

export default {
  extends: DefaultTheme,
  enhanceApp() {
    defineDocsTerminal()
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

<ClientOnly>
  <docs-terminal :backend="backend" :theme="isDark ? 'dark' : 'light'" style="height: 300px" />
</ClientOnly>
```

`:theme` следует за переключателем оформления VitePress; простой `theme="auto"` следит только за операционной системой.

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
