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

`docsterm/vue` exports `DocsTerminal`, a Vue 3 component written with `defineComponent` and a render function. It is not a single-file component, so your project needs no extra build step for it. `vue` is an optional peer dependency with the range `*`, so installing docsterm never conflicts with the Vue version you have. The component is supported from Vue 3.3: on 2026-12-03 it was run on Vue 3.3.0, 3.4.38, 3.5.1, 3.5.2 and 3.5.46 (a server render, the real terminal in jsdom, and `vue-tsc` on a correct and on a wrong template). Vue 2 is not supported: mounting the component there throws `docsterm/vue needs Vue 3.3 or newer, but found Vue 2.7.16. In a project on an older Vue use the <docs-terminal> element from docsterm/element.`; Vue 3.0 to 3.2 are not promised.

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

Props are the [widget options](./reference.md#widget-options), written in kebab-case in a template:

| Prop | Type | A change |
| --- | --- | --- |
| `backend` | `Backend` | A different object remounts the terminal and wipes the session; `undefined` removes it until a backend comes back |
| `ai` | `AIProvider` | Applied live |
| `locale` | `'en'` or `'ru'` | Applied live |
| `theme` | `'light'`, `'dark'`, `'auto'` or a `TerminalTheme` | Applied live; compared by value, so a `reactive` theme changed in place is noticed |
| `font-family`, `font-size` | string, number | Applied live |
| `page-context` | `Partial<PageContext>` | Applied live; compared by value |
| `aria-label` | string | Applied live. The prop is `ariaLabel`, and the `aria-label` attribute is the same prop |
| `screen-reader-mode` | boolean | Applied live |
| `welcome` | string | Read at mount only |

| Notification | Payload | When |
| --- | --- | --- |
| `@ready` | the `DocsTerminal` widget | The first prompt is shown |
| `@error` | the reason (`unknown`) | A mount failed. Without a listener the reason goes to `console.error`, as in the React component; the terminal also prints it itself |
| `@event` | a [`DocsTerminalEvent`](./reference.md#control-api) | Every event. It is `onEvent` in Vue's naming: a listener written either way is called once per event |

| Handle member | What it does |
| --- | --- |
| `run(text)` | Runs `text` as if it were typed and followed by Enter; resolves with `{ exitCode, output }` |
| `insert(text)` | Types `text` at the cursor without Enter |
| `focus()` | Focuses the terminal |
| `clear()` | Clears the screen |
| `element` | The terminal's element, else the host `div`; `null` after unmount |

- **Keep the backend stable.** `<script setup>` runs once per component instance, so a `const` there is enough; module scope works too. The component remounts the terminal whenever the `backend` prop is a different object, so `:backend="createPyodideBackend()"` written in the template would restart Python on every render. `backend` may be `undefined` while it loads through `import()`: nothing mounts until it arrives.
- **Reactive values.** The component hands the widget the raw `backend`, `ai`, `theme` and `pageContext`, even when you pass a `ref()` or `reactive()` proxy, so a terminal never runs a backend through a proxy. Keep your own reference to a backend in a `shallowRef` or mark it with `markRaw` all the same: a deep `ref` returns a proxy to your code, and calling a backend that keeps `#private` state through it throws a `TypeError`. A `reactive` `theme` or `pageContext` changed in place is noticed; a `shallowRef` one is noticed when it is replaced.
- **Handle and types.** `ref="terminal"` with `ref<InstanceType<typeof DocsTerminal>>()` is typed, and so is `useTemplateRef`, the Vue 3.5 way, which Vue 3.3 and 3.4 do not have; `DocsTerminalHandle` is exported too. Calls made before the terminal exists, for example from a sibling's `onMounted` or while `backend` is `undefined`, wait for it and run in order; after unmount `run()` rejects with an `AbortError`.
- **Host attributes.** `id`, `class`, `style`, `title`, `role`, `aria-*`, `data-*` and native listeners such as `@click` go to the host `div`. `aria-label` labels the terminal, not the `div`; if you write both `aria-label` and `ariaLabel`, `ariaLabel` wins, in either order, as in the React component.
- **`<KeepAlive>`.** A deactivated terminal stays mounted and keeps its scrollback and session. Vue clears the parent's template ref while it is hidden, so keep the handle if you need it then; it still works.
- **`<Transition>`.** With `v-if` the terminal is disposed as soon as its component starts to leave, so the box fades out empty, and a new terminal mounts when it comes back. To fade the terminal itself, hide it with `v-show`: it stays mounted, fades with its text and scrollback, and shows the same session again.
- **`<Suspense>`.** With an async parent the terminal mounts when the Suspense resolves, into a host that is in the document.
- **Server rendering.** The component renders the empty host `div` with its attributes and touches no DOM; the terminal mounts after hydration, without a hydration warning. Importing `docsterm/vue` in Node has no side effects.

## Svelte

`docsterm/svelte` works with Svelte 4 and 5. It exports the `DocsTerminal` component and the `docsTerminal` action the component is built on.

Supported: Svelte 4.0.0 and later, and Svelte 5.0.0 and later. On 2026-12-03 the packed package mounted, updated, notified and unmounted on 4.0.0, 4.1.2, 4.2.20, 5.0.0, 5.20.0 and 5.60.0, and this repository's tests run on 4.2.20 and 5.59.2. The `svelte` peer dependency is optional and has no version range, so a site on any other Svelte can still install docsterm, for instance to use only the [`<docs-terminal>` element](#the-docs-terminal-element). Svelte 3.59.2 also passed the same run, but Svelte 3 is not supported.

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

Svelte 4 listens with events instead of callback props:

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

The action puts the same terminal on any element you already have, in both majors:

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

- **Keep the backend stable.** Create it once, as a `const` in the script or at module scope. A different `backend` object remounts the terminal and wipes the session. `backend` may be `undefined` at first, for example while it loads through `import()`: nothing mounts until it arrives.
- **A backend in `$state` is wrapped in a proxy.** Svelte 5 proxies plain objects held in `$state`, and every backend is one. The terminal still works, but it receives the proxy, not the object you made (the `this` of the backend's methods is the proxy), Svelte reads the whole object deeply to track it, and assigning the same object to the `$state` variable again makes a new proxy, which counts as a new backend and remounts. Hold a backend that you replace in `$state.raw`, and one you never replace in a plain `const`.
- **Live props.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` and `screenReaderMode` update the running terminal; `welcome` is read only at mount. `theme` and `pageContext` are compared by value, so inline objects are fine, and a `$state` object changed in place (`theme.background = '#000'`) is noticed too.
- **Two ways to listen.** The callback props `onReady(terminal)`, `onError(error)` and `onEvent(event)` are the way in Svelte 5. The same three notifications are also dispatched as the events `ready`, `error` and `event`, with the payload in `event.detail`: that is the way in Svelte 4, and it keeps working in 5 with `on:ready={...}`. When you use both, each fires once. Without an `onError` prop a failed mount is logged with `console.error`, unless a listener of the `error` event calls `event.preventDefault()` (the event is cancelable).
- **The instance.** `DocsTerminal` has `run`, `insert`, `focus`, `clear` and the read-only `element` (the host `div`), reached with `bind:this`; hold it in `$state.raw` or a plain `let`, as the examples do, because an object in `$state` is wrapped in a proxy. Calls made before the terminal exists, for example while `backend` is `undefined`, wait for it; once the component is destroyed `run()` rejects with an `AbortError`. That includes calls made right after Svelte 5's `mount()`, before the component's effects have run; only a component destroyed before its effects ever ran leaves such a call waiting for good. Svelte 4 takes the methods off the instance when you `$destroy()` it.
- **Host attributes.** `id`, `title`, `role`, `class`, `style`, `aria-*` and `data-*` go to the host `div`. `aria-label` labels the terminal itself unless `ariaLabel` is set. `style` is a string. `class` takes what an element takes in your version: a string in Svelte 4 and in Svelte 5 before 5.16, strings, arrays and objects from Svelte 5.16. The type accepts arrays and objects on every version; on an older one the array is written into the attribute as text (`a,[object Object]`).
- **The action.** `use:docsTerminal={{ backend, theme, onReady, onError, onEvent, handle }}` takes the options of the component without the host attributes. `handle` is a callback that receives the handle (`run`, `insert`, `focus`, `clear`, `element`) when the action starts, again if you pass a different callback, and `null` when the node goes away. An action cannot return a value to the template in either major, and a callback needs no store or bound variable. Hold the received handle in a plain `let` or in `$state.raw`: a handle in `$state` is wrapped in a proxy, like a backend.
- **Attachments.** Svelte 5.32 and later can use the same action as an attachment with Svelte's own `fromAction`, so there is no second implementation: `<div {@attach fromAction(docsTerminal, () => ({ backend, theme }))}></div>` with `import { fromAction } from 'svelte/attachments'`. An attachment does not look inside the object the function returns, so a `$state` theme changed in place is not seen; pass `$state.snapshot(theme)` or assign a new object. `docsterm/svelte` does not export an attachment of its own, because `svelte/attachments` does not exist in Svelte 4 and importing it would break the entry there.
- **Server rendering.** Importing `docsterm/svelte` touches no DOM. The component renders only the empty host `div` with its attributes, and an action never runs on the server, so the terminal appears in the browser after hydration. The component ships as source under the `svelte` export condition, so your bundler must compile `.svelte` files from `node_modules` (Vite with `@sveltejs/vite-plugin-svelte` and SvelteKit were checked); the action alone is plain JavaScript and imports anywhere. Without that condition `import { DocsTerminal } from 'docsterm/svelte'` still resolves, and using the component fails with one sentence that names the missing condition.
- **Compiler settings.** The component is written in the syntax both majors compile, with no TypeScript, so it needs no preprocessor. If your Svelte 5 config forces `runes: true`, exclude `node_modules` as `sv create` does; a forced mode would reject its `export let`.
- **Types.** The component's props, events, methods and the read-only `element` are typed the same in Svelte 4 and 5 (checked with `svelte-check` in both), and the component is not typed `any`. Unknown props and wrong values are reported. In Svelte 5 the component is assignable to Svelte's own `Component<DocsTerminalProps, DocsTerminalExports>` and `mount(DocsTerminal, { target, props })` type-checks. In Svelte 4 `new DocsTerminal(...)`, `$set`, `$on`, `$destroy` and `<svelte:component this={DocsTerminal}>` type-check, but Svelte 4's `ComponentType<SvelteComponent<DocsTerminalProps>>` and `ComponentProps<DocsTerminal>` do not accept the component (its instance type has no `$$`, `$$set`, `$capture_state` or `$inject_state`): use `DocsTerminalProps` for the props.

### SvelteKit

`docsterm/svelte` needs no `browser` guard and no `ssr = false`. A prerendered page and a server-rendered page both send the empty host `div`, and the terminal mounts after hydration:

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

- Every `docsterm` entry imports in Node, so a plain top-level `import { createShellBackend } from 'docsterm/shell'` also works on the server. Creating the backend in `onMount`, or behind a dynamic `import()` there, keeps the session out of the server: nothing is built per request, and a heavy backend (Python, WASI) is only fetched in the reader's browser. The component takes `backend` as `undefined` until it arrives.
- Add `export const prerender = true` to a `+page.js` for a static page and leave it out for a server-rendered one; the component behaves the same.
- The default configuration of `sv create` sets `runes: true` for your own files and leaves `node_modules` alone, which is what the component needs.

For pages written with mdsvex, import the component in the `<script>` block at the top of the `.svx` file and write it as HTML between blank lines in the Markdown. It is an ordinary Svelte component there, with the same props.

## Solid

`docsterm/solid` exports a Solid component with the options as props, callback props for the notifications, and a ref handle.

## Preact

`docsterm/preact` exports a Preact component with the same props and handle as the React component.

## Angular

`docsterm/angular` exports the standalone `DocsTerminalComponent` (selector `docsterm-terminal`): the options are inputs, the three notifications are outputs, and the handle is public methods. Supported: Angular 18.0 and newer (18 to 22), with and without zone.js, and with Angular's server-side rendering; the [reference](./reference.md#angular) says what was run and when. The peer dependency `@angular/core` is optional with the range `*`, so an application on an older Angular can still install docsterm, for example for its `<docs-terminal>` element.

```sh
npm install docsterm
```

Load the xterm stylesheet once for the whole application, in the `styles` array of `angular.json` (`"node_modules/@xterm/xterm/css/xterm.css"`) or at the top of `src/styles.css`:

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

- **Keep the backend stable.** A class field creates it once per component instance. The component remounts the terminal whenever `[backend]` is a different object, so `[backend]="createShellBackend()"` in a template would restart the session on every change-detection pass.
- **Handle.** `run`, `insert`, `focus`, `clear` and the read-only `element` are public methods of the component. Reach them with `viewChild(DocsTerminalComponent)` or a template reference variable: `<docsterm-terminal #shell />` and `<button (click)="shell.run('ls')">`. Calls made before the terminal exists, for example while `[backend]` is still `undefined`, wait for it; after the component is destroyed `run()` rejects with an `AbortError`.
- **Notifications.** `(terminalReady)` receives the `DocsTerminal` once the first prompt is shown, `(terminalError)` receives mount failures (without a listener they go to `console.error`), `(terminalEvent)` receives every [event](./reference.md#control-api). The names carry the prefix on purpose: `error` is also a DOM event name, and `(event)="log($event)"` reads badly. There is no `onEvent` input; `(terminalEvent)` replaces it.
- **Live inputs.** `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel` and `screenReaderMode` update the running terminal. `theme` and `pageContext` objects are compared by value, so an inline object is fine, and one changed in place is sent when the parent view is next checked (after an event, a signal change or `markForCheck()`, as for any change made in place); `welcome` is read only at mount.
- **Host element.** The terminal mounts inside `<docsterm-terminal>` itself, so `id`, `class`, `style`, `title`, `role`, `aria-*` and `data-*` go where you write them. The element is `display: block` unless your CSS says otherwise; give it a height. An `aria-label` attribute or `[aria-label]` binding labels the terminal itself, not the host element, unless `ariaLabel` is set (as in the React component); `[attr.aria-label]` is not read, it only sets the attribute of the host element.
- **Zone and zoneless.** The terminal is created and called outside the Angular zone, so keystrokes, resizes and command output start no change detection; the three outputs are emitted inside it, so a template listener refreshes the view with `provideZoneChangeDetection()` (with zone.js) and with `provideZonelessChangeDetection()` alike. Angular 21 and later run without zone.js by default; Angular 18 and 19 name the zoneless provider `provideExperimentalZonelessChangeDetection`.
- **Server-side rendering.** With Angular's SSR (`ng add @angular/ssr`) the server renders the empty `<docsterm-terminal>` element with its attributes and nothing else: the component touches no DOM there and mounts the terminal after the first render in the browser. No `isPlatformBrowser` check is needed in your code.
- **Linking.** The entry is compiled in Angular's partial mode, and your build (the Angular CLI, or any bundler with Angular's linker) links it like any other library. A script that imports `docsterm/angular` in plain Node, without a build, must load `@angular/compiler` first (`import '@angular/compiler'`); an application never needs to.

If you prefer the custom element, `<docs-terminal>` works in Angular with `CUSTOM_ELEMENTS_SCHEMA`. Define it once in the browser, bind the backend as a property, and read its events with `(docsterm-ready)` and `(docsterm-error)`:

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

The [`docsterm/vue` component](#vue) renders an empty `div` on the server and mounts the terminal in the browser after hydration, so a page needs no `<ClientOnly>`.

### VitePress

Register the component and the stylesheet once, in the theme.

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

A page:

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

- `:theme` follows VitePress's appearance toggle; a plain `theme="auto"` follows only the operating system.
- Without a global registration, write `import { DocsTerminal } from 'docsterm/vue'` in the page's `<script setup>` block and keep the stylesheet import in the theme.
- Every docsterm entry imports in Node, so a backend from the package can be created at the top of `<script setup>`: the server only renders the empty host. A backend that must load in the browser only, such as your own module that reads `window`, is imported in `onMounted` and kept in a `shallowRef`. The component renders the host and waits until the backend arrives:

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

Nuxt renders on the server and hydrates, which the component handles the same way. Load the stylesheet in `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  css: ['@xterm/xterm/css/xterm.css'],
})
```

Import the component where you use it. This works with Nuxt's auto-imports on and also with `imports.autoImport` and the `components` directories turned off:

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

To write `<DocsTerminal>` in any page without the import, let a local module register it. `modules/docsterm.ts`:

```ts
import { addComponent, defineNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  meta: { name: 'docsterm' },
  setup() {
    addComponent({ name: 'DocsTerminal', export: 'DocsTerminal', filePath: 'docsterm/vue' })
  },
})
```

A page that awaits something in its `<script setup>` is an async parent inside Nuxt's `<Suspense>`: the terminal mounts once the page has resolved.

### The element instead

[`<docs-terminal>`](#the-docs-terminal-element) remains the way to put a terminal into a page that is not a Vue app, or into a Vue app that cannot import the component. In Vue it needs `isCustomElement` in the compiler options and `defineDocsTerminal()` before the app mounts; in VitePress it has to sit inside `<ClientOnly>`, because the server cannot set its `backend` property.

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
