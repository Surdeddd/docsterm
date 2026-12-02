<script lang="ts">
  import type { DocsTerminalEvent } from 'docsterm'
  import { DocsTerminal, docsTerminal, type DocsTerminalHandle } from 'docsterm/svelte'
  import { describeEvent } from '../event-log'
  import { fill, getPageStrings } from '../i18n'
  import { createOrbitBackend } from '../orbit'
  import {
    pageLocale,
    pageTheme,
    remember,
    TERMINAL_FONT,
    TERMINAL_FONT_SIZE,
    terminalThemes,
    THEME_KEY,
    type PageTheme,
  } from '../page'
  import { sveltePageStrings } from './strings'

  const locale = pageLocale()
  const shared = getPageStrings(locale)
  const text = sveltePageStrings(locale)
  const backend = createOrbitBackend(shared.shellBanner)
  const smallBackend = createOrbitBackend(shared.shellBanner)

  let theme = $state<PageTheme>(pageTheme())
  let shown = $state(true)
  let terminal = $state.raw<DocsTerminal>()
  let small = $state.raw<DocsTerminalHandle | null>(null)
  let notices = $state({ count: 0, last: '' })
  let report = $state('')
  let smallReport = $state('')

  const note = (message: string) => {
    notices = { count: notices.count + 1, last: message }
  }

  const summary = (exitCode: number, output: string, template: string) =>
    fill(template, { code: exitCode, output: output.trim().replaceAll('\n', ' / ') })

  const toggleTheme = () => {
    const next: PageTheme = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    remember(THEME_KEY, next)
    theme = next
  }

  const runStatus = () => {
    terminal?.focus()
    terminal
      ?.run('orbit status')
      .then((result) => (report = summary(result.exitCode, result.output, text.report)))
      .catch(() => undefined)
  }

  const runSmall = () => {
    small
      ?.run('echo from-action')
      .then((result) => (smallReport = summary(result.exitCode, result.output, text.smallReport)))
      .catch(() => undefined)
  }

  document.title = text.documentTitle
</script>

<main class="svelte-page">
  <a class="text-link" href={`${import.meta.env.BASE_URL}${location.search}`}>{text.back}</a>
  <h1 class="svelte-title">{text.title}</h1>
  <p class="prose">{text.lead}</p>
  <div class="svelte-controls">
    <button type="button" class="action ghost" id="svelte-theme" onclick={toggleTheme}>{text.themeToggle}</button>
    <button type="button" class="action ghost" id="svelte-run" onclick={runStatus} disabled={!shown}>
      {text.runStatus}
    </button>
    <button type="button" class="action ghost" id="svelte-toggle" onclick={() => (shown = !shown)}>
      {shown ? text.unmount : text.mount}
    </button>
    <button type="button" class="action ghost" id="svelte-small-run" onclick={runSmall}>{text.runSmall}</button>
  </div>
  <p class="svelte-stats">
    <span id="svelte-notices" data-count={notices.count}>{fill(text.notificationCount, { count: notices.count })}</span>
    <span id="svelte-last">{notices.last ? fill(text.notification, { text: notices.last }) : text.noNotification}</span>
    <span id="svelte-report">{report || text.noReport}</span>
    <span id="svelte-small-report">{smallReport || text.noReport}</span>
  </p>
  <figure class="terminal-frame">
    <figcaption class="terminal-label">
      <span class="dot" aria-hidden="true"></span>
      <span>{text.labelComponent}</span>
    </figcaption>
    {#if shown}
      <DocsTerminal
        bind:this={terminal}
        id="svelte-terminal"
        class="terminal-slot"
        {backend}
        {locale}
        theme={terminalThemes[theme]}
        pageContext={{ title: text.title }}
        fontFamily={TERMINAL_FONT}
        fontSize={TERMINAL_FONT_SIZE}
        onReady={() => note(text.notificationReady)}
        onError={(error) => note(fill(text.notificationError, { message: String(error) }))}
        onEvent={(event: DocsTerminalEvent) => note(describeEvent(event, shared))}
      />
    {:else}
      <p class="svelte-gone" id="svelte-gone">{text.unmounted}</p>
    {/if}
  </figure>
  <figure class="terminal-frame">
    <figcaption class="terminal-label">
      <span class="dot" aria-hidden="true"></span>
      <span>{text.labelAction}</span>
    </figcaption>
    <div
      id="svelte-small"
      class="terminal-slot small"
      use:docsTerminal={{
        backend: smallBackend,
        locale,
        theme: terminalThemes[theme],
        fontFamily: TERMINAL_FONT,
        fontSize: TERMINAL_FONT_SIZE,
        handle: (value) => (small = value),
      }}
    ></div>
  </figure>
</main>
