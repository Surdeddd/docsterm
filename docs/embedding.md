# Embedding docsterm

Recipes for putting a terminal into a documentation site. The API itself is described in the [reference](./reference.md).

Русская версия: [embedding.ru.md](./embedding.ru.md)

## Contents

- [Rules for every setup](#rules-for-every-setup)
- [Vanilla JavaScript and Vite](#vanilla-javascript-and-vite)
- [React](#react)
- [Next.js App Router](#nextjs-app-router)
- [Docusaurus](#docusaurus)
- [Vue](#vue)
- [Svelte](#svelte)
- [Solid](#solid)
- [Preact](#preact)
- [Angular](#angular)
- [The `<docs-terminal>` element](#the-docs-terminal-element)
- [Vue and VitePress](#vue-and-vitepress)
- [Astro and Starlight](#astro-and-starlight)
- [Plain HTML with an import map](#plain-html-with-an-import-map)
- [An AI settings form](#an-ai-settings-form)
- [Bundlers and tests](#bundlers-and-tests)

## Rules for every setup

- **Stylesheet.** Import `@xterm/xterm/css/xterm.css` once, in your app. docsterm never injects it.
- **Height.** Give the container (or the `<docs-terminal>` element) a height. The terminal fills it and refits when it resizes or when web fonts finish loading.
- **One backend per terminal.** A backend object holds the session (files, variables, the Python runtime). Create it once per terminal and keep it; a new object means a new session. Backends can start again after `dispose()`, which is what React StrictMode and remounts need.
- **Server-side rendering.** Every entry imports in Node without a DOM, so Docusaurus, Next.js, VitePress and Astro builds work. The terminal itself mounts only in the browser: the React component renders an empty `<div>` on the server, and `defineDocsTerminal()` does nothing in Node.
- **Content-Security-Policy.** See the [table in the reference](./reference.md#content-security-policy); in short, xterm.js needs `style-src 'unsafe-inline'`, and the JavaScript, Python and WASI backends need workers and WebAssembly or eval.

## Vanilla JavaScript and Vite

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

`mount()` rejects when the backend cannot start (the terminal also shows the reason) and with an `AbortError` when `dispose()` runs first. Vite needs no configuration for any entry.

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

- **Keep the backend stable.** `useState(() => createXBackend())` creates it once per component; module scope also works. The component remounts the terminal whenever the `backend` prop is a different object, so `backend={createPyodideBackend()}` inline would restart Python on every re-render.
- **StrictMode** mounts, unmounts and mounts again in development. The result is one working terminal; the backend is disposed and started again when needed.
- **Live props.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel`, `screenReaderMode` and `onEvent` update the running terminal. `theme` and `pageContext` objects are compared by value, so inline objects are fine; an inline `onEvent` arrow costs one cheap update per render. `welcome` is read only at mount.
- **Ref handle.** `DocsTerminalHandle` has `run`, `insert`, `focus`, `clear` and the read-only `element` (the terminal's element, else the container `div`). Calls made before the terminal exists, for example in a parent's layout effect or while `backend` is `undefined`, wait for it; after unmount `run()` rejects with an `AbortError`.
- **Callbacks.** `onReady(terminal)` receives the `DocsTerminal` once the first prompt is shown; `onError(error)` receives mount failures (without it they go to `console.error`).
- **Container attributes.** `id`, `title`, `role`, `className`, `style`, `aria-*` and `data-*` go to the container `<div>`. `aria-label` labels the terminal itself unless `ariaLabel` is set.

## Next.js App Router

`docsterm/react` starts with `'use client'`, so a server component can render it, but it cannot pass a backend: a backend holds functions, which cannot cross from the server to the client. Create the backend in a client component:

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

Save it as `components/docs-shell.tsx` and render it from any page:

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

`docsterm/react` works in MDX pages without `<BrowserOnly>`. A component in `src/components/ShellTerminal.tsx` that follows the site's colour mode and adds Run buttons to the page:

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

In a page:

```mdx
import ShellTerminal from '@site/src/components/ShellTerminal'

# Getting started

<pre data-docsterm-run><code>{`$ orbit init
Project initialized.`}</code></pre>

<ShellTerminal />
```

- `theme={colorMode}` follows the navbar toggle; `theme="auto"` would follow only the operating system.
- The effect attaches Run buttons after the terminal is ready and returns the cleanup, so leaving the page removes them and the next page attaches its own.
- Ordinary fenced code blocks get buttons too with `selector: 'pre.prism-code code'`: their `.token-line` rows are read line by line, and `$` prompts pick out the commands. That selector matches every code block, and a block without prompts runs whole, so keep `data-docsterm-run` on pages that mix languages.
- The widget reads the page title, description and headings for the AI. Pass `pageContext` when they do not describe the content.

## Vue

`docsterm/vue` exports a Vue 3 component with the options as props, the `ready`, `error` and `event` events, and a handle through a template ref.

## Svelte

`docsterm/svelte` exports the `docsTerminal` action and a `DocsTerminal.svelte` component around it.

## Solid

Pick the entry by the major version of `solid-js` in your project. Both have the same props, notifications, handle and host attributes.

| Your project | Import | Install next to docsterm |
| --- | --- | --- |
| Solid 1 (1.8.2 and later 1.x), SolidStart | `docsterm/solid-v1` | `solid-js` |
| Solid 2 | `docsterm/solid` | `solid-js` and `@solidjs/web` |

The package declares `solid-js` and `@solidjs/web` as optional peers with the range `*`, so installing docsterm never refuses your Solid; the support statements below are what counts. The wrong pair fails when the entry is imported: in a Solid 1 project `docsterm/solid` stops with `Cannot find package '@solidjs/web'` in Node (TypeScript: `Cannot find module '@solidjs/web'`; Vite: `[MISSING_EXPORT] "deep" is not exported by "node_modules/solid-js/dist/solid.js"`, the first of five missing names), and in a Solid 2 project `docsterm/solid-v1` stops with `Package subpath './store' is not defined by "exports"` in the `package.json` of `solid-js` in Node (TypeScript: `Module '"solid-js"' has no exported member 'JSX'`; Vite: `"./store"` or `"./web"` (the first one it meets, which depends on the Vite version) `is not exported under the conditions [...] from package` followed by the path of `solid-js`).

### Solid 1 and SolidStart

`docsterm/solid-v1` is the component for Solid 1. Install it with Solid:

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

- **Supported versions: Solid 1.8.2 and later 1.x.** On 2026-12-03, from the packed package, each of 1.8.2, 1.8.10, 1.8.23, 1.9.0 and 1.9.20 passed: mounting the terminal, a reactive host attribute, a theme held in a store and changed in place, the handle, unmounting, and a type check of a usage file in the `nodenext`, `bundler` and `node10` resolution modes. Below 1.8.2 the component still ran (mount, option change, handle and unmount passed on 1.0.7, 1.1.7, 1.2.6, 1.3.17, 1.4.0, 1.4.8, 1.5.0, 1.5.9, 1.6.0, 1.6.16, 1.7.0, 1.7.9, 1.7.12, 1.8.0 and 1.8.1), but TypeScript could not type-check it everywhere, for reasons inside Solid's own packages: on 1.7.9, 1.7.12, 1.8.0 and 1.8.1 the `nodenext` mode stops with `error TS2834` in `solid-js/types/render/hydration.d.ts` (a relative import without a file extension); on 1.4.8 `nodenext` and `bundler` report `error TS7016: Could not find a declaration file for module 'solid-js'`, and so do all three modes on 1.0.7, 1.1.7, 1.2.6 and 1.3.17. Versions 1.5.0, 1.5.9, 1.6.0, 1.6.16 and 1.7.0 type-checked cleanly.
- **The component body runs once.** Create the backend there or at module level. A new `backend` object remounts the terminal and wipes the session. A signal that is `undefined` until a dynamic `import()` finishes works as `backend={backend()}`: nothing mounts until it has a value, and a value that goes back to `undefined` disposes the terminal.
- **A backend held in a store** reaches the terminal as the store's proxy and runs commands as usual. `setState('backend', next)` does not replace the stored object: Solid 1 merges the fields of `next` into it, so nothing remounts and the backend you created is changed in place. Keep a backend that you replace in a signal.
- **Props are read when they change.** Write `theme={dark() ? 'dark' : 'light'}` and do not destructure `props` in a wrapper component. `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` and `screenReaderMode` update the running terminal; `welcome` is read at mount. `theme` and `pageContext` are compared by value, so a store works: after `theme={state.theme}`, `setState('theme', 'background', '#ffffff')` reaches the terminal, which always receives the plain object of the store and never its proxy.
- **Signals update at once in Solid 1.** There is no per-microtask batching as in Solid 2, so two writes in a row are two updates: change the backend and another option together inside `batch()`, or the terminal remounts first and receives the other option after it.
- **Conditional classes use `classList`.** `class` takes a string and `classList={{ active: isActive() }}` the conditional ones; both go to the host `<div>`.
- **Callbacks.** `onReady(terminal)`, `onError(error)` (without it a failed mount goes to `console.error`) and `onEvent(event)` are read when they are called, so the newest function runs and replacing one costs the terminal nothing.
- **Ref handle.** `ref={(handle) => …}` receives the handle as soon as the component is created. `DocsTerminalHandle` has `run`, `insert`, `focus`, `clear` and the read-only `element` (the terminal's element, else the host `div` once it is on the page, `null` before and after). Calls made before the terminal exists wait for it in order; after the component is disposed `run()` rejects with an `AbortError`.
- **Host attributes.** `id`, `title`, `class`, `classList`, `style`, `role`, `aria-*` and `data-*` go to the host `<div>`. `aria-label` labels the terminal itself unless `ariaLabel` is set.

#### Server rendering and SolidStart

Importing `docsterm/solid-v1` on the server touches no DOM, and rendering gives only the empty host `<div>`; the terminal mounts in the browser after hydration. A backend that must not load on the server is imported from `onMount`, which does not run on the server:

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

- Checked in SolidStart: a project from the `solid-start-v2/basic` template with `@solidjs/start` 2.2.4 (the `latest` tag at the time), `solid-js` 1.9.20, Vite 8.1.4 and the packed package, with the component on a route. The route was run in a production build and in the dev server, once with the component imported directly and once behind `clientOnly` from `@solidjs/start`. In both builds the page showed `ready`, `run()` through the handle wrote its result into the terminal, and the browser console held no message and no warning.
- Imported directly, the server HTML holds the host element (`<div data-hk="…" id="terminal" style="height:300px"></div>`), the page hydrates onto it, and the terminal mounts once the `import()` finishes. `clientOnly` is not needed; behind it the server renders nothing and the terminal appears after the import.

### Solid 2

`docsterm/solid` is the component for Solid 2. Install it with its peers:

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

- **Supported versions: Solid 2.0.0 and later (`solid-js` and `@solidjs/web` 2.x).** On 2026-12-03, from the packed package, each of 2.0.0 and 2.0.4 passed: mounting the terminal, a reactive host attribute, the handle, unmounting and a theme change without a remount. Solid 1 is served by `docsterm/solid-v1`: there is no `@solidjs/web` for it, and `onSettled`, `omit`, `merge` and `deep`, which this component uses, are missing from solid-js 1.9.20. Type checking: `nodenext` and `bundler` are clean. With `moduleResolution: node10` and `skipLibCheck: false` TypeScript reports four errors inside Solid's own typings (`Cannot find module 'solid-js/internal'` in `@solidjs/web`, `Cannot find module '@solidjs/signals/attribution'` in `solid-js`) on 2.0.0, 2.0.1 and 2.0.4, also for a file that imports only `solid-js` and `@solidjs/web`; docsterm adds none, and `skipLibCheck: true` passes.
- **The component body runs once.** Create the backend there or at module level. A new `backend` object remounts the terminal and wipes the session. A signal that is `undefined` until a dynamic `import()` finishes works as `backend={backend()}`: nothing mounts until it has a value, and a value that goes back to `undefined` disposes the terminal.
- **A backend held in a store** reaches the terminal as the store's proxy and runs commands as usual. A write to another field, or assigning the same backend again, changes nothing; assigning another backend remounts the terminal, as a signal does.
- **Props are read when they change.** Write `theme={dark() ? 'dark' : 'light'}` and do not destructure `props` in a wrapper component. `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` and `screenReaderMode` update the running terminal; `welcome` is read at mount. `theme` and `pageContext` are compared by value, so a store works: after `theme={state.theme}`, `setState((draft) => { draft.theme.background = '#ffffff' })` reaches the terminal, which always receives a plain copy and never the store proxy.
- **Callbacks.** `onReady(terminal)`, `onError(error)` (without it a failed mount goes to `console.error`) and `onEvent(event)` are read when they are called, so the newest function runs and replacing one costs the terminal nothing.
- **Ref handle.** `ref={(handle) => …}` (or an array of such functions) receives the handle as soon as the component is created. `DocsTerminalHandle` has `run`, `insert`, `focus`, `clear` and the read-only `element` (the terminal's element, else the host `div` once it is on the page, `null` before and after). Calls made before the terminal exists, for example from the `ref` callback or while `backend` is `undefined`, wait for it in order; after the component is disposed `run()` rejects with an `AbortError`.
- **Host attributes.** `id`, `title`, `class`, `style`, `role`, `aria-*` and `data-*` go to the host `<div>`; `class` takes Solid's string, object and array forms and `style` a string or an object. `aria-label` labels the terminal itself unless `ariaLabel` is set.

#### Server rendering in Solid 2

Importing `docsterm/solid` on the server touches no DOM, and rendering gives only the empty host `<div>`; the terminal mounts in the browser after hydration. `clientOnly` is not needed. A backend that must not load on the server is imported in the browser from `onSettled`, which does not run on the server:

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

- The callback of `onSettled` returns nothing or a cleanup function, so it cannot be `async`; chain `.then()` as above.
- This page was checked in the Solid 2 full-stack template (`solidjs/templates/solid-v2/fullstack`, which uses `@solidjs/vite-plugin` with server rendering on), in a production build and in the dev server. The server HTML holds `<div id="terminal" style="height:300px" …></div>`, the page hydrates onto that element, the terminal mounts once the `import()` finishes, `run()` through the handle and a `theme` change both work, and the browser console stays empty.
- SolidStart: `@solidjs/start` on the `latest` tag of npm (2.2.4) runs Solid 1.9, so a SolidStart project uses `docsterm/solid-v1` ([above](#solid-1-and-solidstart)). Use this entry in a Solid 2 app such as the template above.

## Preact

`docsterm/preact` is a component for Preact 10 and 11 with the same props and handle as the React component. Install it with Preact:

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

- **Supported versions: Preact 10.7.2 and later 10.x, and Preact 11.0.0 and later.** The package declares `preact` as an optional peer with the range `*`, so installing docsterm never refuses an older Preact; this sentence is the support statement. On 2026-12-03, from the packed package, each of 10.7.2, 10.11.3, 10.19.7, 10.24.3, 10.29.8, 11.0.0 and 11.2.0 passed: mounting the terminal, an option change, the handle, unmounting, and a type check of a usage file in the `nodenext`, `bundler` and `node10` resolution modes. Below 10.7.2 the component still ran (mount, option change, handle and unmount passed on 10.0.5, 10.1.1, 10.4.8, 10.5.0, 10.5.15, 10.6.0, 10.6.6, 10.7.0 and 10.7.1), but TypeScript's `nodenext` and `bundler` modes could not find Preact's own types on 10.4.8, 10.5.0, 10.5.15, 10.6.0, 10.6.6, 10.7.0 and 10.7.1 (10.0.5 and 10.1.1 resolved, `node10` resolved on all of them): `error TS7016: Could not find a declaration file for module 'preact'`, reported on `import ... from 'preact'` in your own code too.
- **One component for both majors, no `preact/compat`.** It is a class component, and a class instance can carry the handle in both: Preact 10 binds the `ref` of a class component to its instance, and Preact 11 passes `ref` as a prop, which docsterm binds to the instance itself. So it imports only `preact`: no `forwardRef`, no `preact/compat`, no alias. If your project already aliases `react` to `preact/compat`, `docsterm/preact` and `docsterm/react` both work side by side. The export is typed as a function component (so that the type of `ref` stays `DocsTerminalHandle`) but is a class at run time: use it in JSX or with `h()`, and do not call it as a function or pass it to `forwardRef`; `memo()` works. Devtools show it as `DocsTerminal`.
- **The ref type is the same on both majors.** `useRef<DocsTerminalHandle | null>(null)` and `createRef<DocsTerminalHandle>()` both type-check against the typings of Preact 10 and 11. At run time the value is the component instance; rely only on the members of `DocsTerminalHandle`.
- **Keep the backend stable.** `useState(() => createXBackend())` creates it once per component; module scope also works. A new `backend` object remounts the terminal and wipes the session, so a backend created inline in render restarts on every re-render. `backend` may be `undefined` while it loads through `import()`: nothing mounts until it arrives.
- **Live props.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` and `screenReaderMode` update the running terminal; `welcome` is read at mount. `theme` and `pageContext` are compared by value, so inline objects are fine. `onReady`, `onError` and `onEvent` are read when they are called: the newest function runs, and an inline arrow costs the terminal nothing.
- **Ref handle.** `DocsTerminalHandle` has `run`, `insert`, `focus`, `clear` and the read-only `element` (the terminal's element, else the host `div`). Calls made before the terminal exists, for example from a parent's layout effect or while `backend` is `undefined`, wait for it; after unmount `run()` rejects with an `AbortError`. Preact 11 sets a ref object to `null` on unmount; Preact 10, and Preact 11 with `preact/compat` loaded, leave the unmounted instance in it, and its methods are safe (`run()` rejects, `element` is `null`). A callback ref gets `null` on both. `useRef` needs its initial value in Preact 11, hence `useRef<DocsTerminalHandle | null>(null)`.
- **Host attributes.** `id`, `title`, `role`, `class`, `className`, `style`, `aria-*` and `data-*` go to the host `<div>`. `aria-label` labels the terminal itself unless `ariaLabel` is set.
- **Style values are strings.** Preact 10 adds `px` to a number in a style object and Preact 11 does not (that moved to `preact/compat`), so `style={{ height: 320 }}` is 320 pixels on 10 and sets nothing on 11 in the browser, while the server renderer (`preact-render-to-string`) adds `px` on both majors. Write `style="height: 320px"` or `style={{ height: '320px' }}`, which is the same on both.

### Server rendering and Astro

Importing `docsterm/preact` on the server touches no DOM, and `preact-render-to-string` renders only the empty host `<div>`; the terminal mounts in the browser when the component hydrates. A backend that must not load on the server is imported from `useEffect`, which does not run on the server.

In Astro, add `@astrojs/preact`, put the component in a hydrated island and load the backend in the island:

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

- Checked with Astro 7.4.14, `@astrojs/preact` 6.1.6 and Preact 11.2.0 in a static build: the built page holds the empty host `<div id="terminal" style="height: 300px">` inside the island, the island hydrates onto it, the terminal mounts once the `import()` finishes, and `run()` through the handle works. The only console message is the missing `favicon.ico` of the test site.
- Any other Preact setup follows the same rule: the component is hydrated like any Preact component, and the backend is loaded where DOM and workers exist.

## Angular

`docsterm/angular` exports the standalone `DocsTerminalComponent` with inputs for the options, outputs for the notifications, and the handle as public methods.

## The `<docs-terminal>` element

`docsterm/element` defines a custom element for Vue, Svelte, Astro, VitePress, Starlight, Hugo or plain HTML. It uses light DOM, so the page's `xterm.css` and fonts apply.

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

`defineDocsTerminal(tagName = 'docs-terminal')` registers the element. Importing the module defines nothing; calling it twice is a no-op; in Node it does nothing. If another element already owns the name, it throws: pass another name.

| Attribute | Meaning |
| --- | --- |
| `backend` | A built-in backend with default options, loaded on demand: `shell`, `javascript`, `pyodide` or `websocket` |
| `url` | Server URL for `backend="websocket"` (required) |
| `locale` | `en`, `ru` or a language tag such as `ru-RU` |
| `theme` | `light`, `dark` or `auto` |
| `font-size` | Font size in pixels |
| `font-family` | Font family |
| `aria-label` | Accessible name of the terminal |
| `screen-reader-mode` | Boolean: when present, xterm's screen reader mode is on |
| `welcome` | Welcome line, read at mount |

| Property | Meaning |
| --- | --- |
| `backend` | Any `Backend`; wins over the attribute |
| `theme` | `'light'`, `'dark'`, `'auto'` or a `TerminalTheme` object; wins over the attribute |
| `ai` | An `AIProvider` |
| `pageContext` | `Partial<PageContext>` for the AI |
| `onEvent` | Called with every [event](./reference.md#control-api) |
| `terminal` | The mounted `DocsTerminal`, or `null` (read-only) |
| `error` | Why no terminal could be created (a load failure below), or `null` (read-only) |

Methods: `run(text)`, `insert(text)`, `clear()` and `focus()`, as on [`DocsTerminal`](./reference.md#control-api). `run()`, `insert()` and `clear()` called before a backend exists wait for it. Options without an attribute or property go through `element.terminal.setOptions()` once `docsterm-ready` has fired.

Events: `docsterm-event` for every event, plus `docsterm-ready` and `docsterm-error`. They are `CustomEvent`s with the event as `detail`, bubble, and cross shadow roots. `docsterm-error` fires for the `init`, `run` and `ai` phases, so check `detail.phase === 'init'` for start-up failures. A wrong `backend` name or a websocket without `url` is reported as a `docsterm-error` with phase `init`, in the language of the `locale` attribute or else the browser.

Lifecycle:

- The element mounts when it is in the document and has a backend. A new `backend` property, or a change of the `backend` or `url` attribute, remounts it once; other attribute changes apply to the running terminal.
- Removing the element disposes the terminal and rejects pending `run()` calls with an `AbortError`. Disposal waits for a microtask, so moving the element within the same task keeps the session.
- After a load failure (a wrong `backend` name, a websocket without `url`, a backend module that fails to load), `run()` rejects until the `backend` property or the `backend` or `url` attribute changes. The reason is in `element.error` and in a `div.docsterm-error` inside the element, and `docsterm-error` fires once, in a microtask, once the current script has finished, so a listener added in the same script right after `defineDocsTerminal()` still gets it; a listener added later, for example after an `await`, reads `element.error` instead. Moving the element does not report it again. If the terminal fails to start, its error stays visible inside the element and `run()` rejects with it.
- The element shows itself as `display: block` unless your CSS sets a display. Its height comes from your CSS.
- Existing children stay above the terminal; put a fallback for readers without JavaScript into `<noscript>`.
- Properties can be set at any time, also before `defineDocsTerminal()` runs: they are picked up when the element upgrades.
- TypeScript: `document.querySelector('docs-terminal')` returns a `DocsTerminalElement`, and `addEventListener` knows the three events (`DocsTerminalElementEventMap`). A custom tag name needs its own `HTMLElementTagNameMap` entry, or `querySelector<DocsTerminalElement>(…)`.

## Vue and VitePress

Tell Vue that `docs-terminal` is a custom element, define it before the app mounts, and bind the backend with `:backend`. Vue sets it as a property because the element has one.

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

VitePress renders pages on the server first, where no property can be set. Register the element in the theme, mark it as a custom element in the config, and render it inside `<ClientOnly>`.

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

A page:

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

`:theme` follows VitePress's appearance toggle; a plain `theme="auto"` follows only the operating system.

## Astro and Starlight

An Astro component, `src/components/Terminal.astro`. Astro bundles the `<script>` and runs it once per page, however many terminals the page has.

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

The theme sync follows Starlight's theme picker, which sets `data-theme` on `<html>`; on a site without it, drop the sync and write `theme="auto"`. Use the component from MDX:

```mdx
import Terminal from '../../components/Terminal.astro'

<Terminal backend="javascript" height="260px" />
```

For a backend with your own files or commands, set the property from a script:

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

With Astro's client-side router, run this code in an `astro:page-load` listener and call the Run buttons cleanup before the page changes.

## Plain HTML with an import map

No build step: an import map tells the browser where docsterm and its dependencies live. Pin exact versions.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Getting started</title>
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

- docsterm's own modules import each other by relative paths, so only the bare names need entries: `@xterm/xterm`, `@xterm/addon-fit` and `@xterm/addon-unicode11` always, `acorn` for the JavaScript backend. The built-in `backend="…"` attributes load their modules relative to `dist/element/index.js` and need no entry.
- The Python backend loads its runtime from jsDelivr by URL, so it needs no entry either.
- `docsterm/react` and `docsterm/anthropic` need `react` and `@anthropic-ai/sdk` mapped to ES module builds; prefer a bundler for those.

## An AI settings form

Readers bring their own keys. Store a key where the provider reads it, then give the terminal a new provider; no reload is needed.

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

The demo's settings panel, `demo/src/ai-settings.ts`, is a complete example. Read [Keys, errors and answers](./reference.md#keys-errors-and-answers) before you ship one: keys in `localStorage` are readable by every script on your origin.

## Bundlers and tests

- Vite, webpack 5 (Docusaurus, Next.js), Rollup and esbuild need no configuration. Since 0.8 the Python backend does not use the `pyodide` npm package, so drop any `optimizeDeps.exclude: ['pyodide']` or webpack fallbacks added for older versions.
- Vite may warn that the `'use client'` directive of `docsterm/react` was ignored; the warning is harmless.
- The JavaScript and WASI workers are built from the source text of functions. Do not run docsterm through esbuild's `keepNames` or istanbul coverage instrumentation: the helpers they inject do not exist inside the worker.
- In jsdom tests (Vitest, Jest), stub `window.matchMedia`; xterm.js needs it to open. The widget loads xterm through either its ES or its CommonJS build.
