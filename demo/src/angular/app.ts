import { Component, computed, signal, viewChild } from '@angular/core'
import type { Backend, DocsTerminalEvent, RunReport } from 'docsterm'
import { DocsTerminalComponent } from 'docsterm/angular'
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
import { getAngularStrings } from './strings'

const locale = pageLocale()
const strings = getPageStrings(locale)
const text = getAngularStrings(locale)

interface Notification {
  kind: 'terminalReady' | 'terminalError' | 'terminalEvent'
  detail: string
}

@Component({
  selector: 'app-root',
  imports: [DocsTerminalComponent],
  template: `
    <main class="angular-page">
      <a class="text-link" [href]="home">{{ text.back }}</a>
      <h1 class="angular-title">{{ text.title }}</h1>
      <p class="prose">{{ text.lead }}</p>
      <div class="angular-controls">
        <button type="button" class="action ghost" id="angular-theme" (click)="toggleTheme()">
          {{ text.themeToggle }}
        </button>
        <button type="button" class="action ghost" id="angular-run" [disabled]="!mounted()" (click)="runStatus()">
          {{ text.runStatus }}
        </button>
        <button type="button" class="action ghost" id="angular-mount" (click)="toggleMounted()">
          {{ mounted() ? text.unmount : text.mount }}
        </button>
      </div>
      <p class="angular-stats">
        <span id="angular-mounts" [attr.data-count]="mounts()">{{ fill(text.mounts, { count: mounts() }) }}</span>
        <span id="angular-notifications" [attr.data-count]="notifications()">{{
          fill(text.notifications, { count: notifications() })
        }}</span>
        @if (report(); as result) {
          <span id="angular-report" [attr.data-exit-code]="result.exitCode">{{
            fill(text.report, { exitCode: result.exitCode, output: oneLine(result.output) })
          }}</span>
        }
        @if (last(); as notification) {
          <span id="angular-last-notification" [attr.data-kind]="notification.kind">{{
            fill(text.lastNotification, { kind: notification.kind, detail: notification.detail })
          }}</span>
        }
      </p>
      <figure class="terminal-frame">
        <figcaption class="terminal-label">
          <span class="dot" aria-hidden="true"></span>
          <span>{{ text.terminalLabel }}</span>
        </figcaption>
        @if (mounted()) {
          <docsterm-terminal
            id="angular-terminal"
            class="terminal-slot"
            [aria-label]="text.ariaLabel"
            [backend]="backend()"
            [locale]="locale"
            [theme]="terminalTheme()"
            [pageContext]="pageContext"
            [fontFamily]="fontFamily"
            [fontSize]="fontSize"
            (terminalReady)="onReady()"
            (terminalError)="onError($event)"
            (terminalEvent)="onEvent($event)"
          />
        } @else {
          <p class="angular-unmounted" id="angular-unmounted">{{ text.noTerminal }}</p>
        }
      </figure>
    </main>
  `,
})
export class App {
  protected readonly text = text
  protected readonly locale = locale
  protected readonly pageContext = { title: text.title }
  protected readonly fontFamily = TERMINAL_FONT
  protected readonly fontSize = TERMINAL_FONT_SIZE
  protected readonly home = `./${location.search}`
  protected readonly fill = fill
  protected readonly oneLine = (output: string) => output.trim().split('\n').join(' / ')

  protected readonly theme = signal<PageTheme>(pageTheme())
  protected readonly terminalTheme = computed(() => ({ ...terminalThemes[this.theme()] }))
  protected readonly backend = signal<Backend>(createOrbitBackend(strings.shellBanner))
  protected readonly mounted = signal(true)
  protected readonly mounts = signal(1)
  protected readonly notifications = signal(0)
  protected readonly last = signal<Notification | null>(null)
  protected readonly report = signal<RunReport | null>(null)

  private readonly terminal = viewChild(DocsTerminalComponent)

  constructor() {
    document.title = text.documentTitle
  }

  protected toggleTheme(): void {
    const next: PageTheme = this.theme() === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset['theme'] = next
    remember(THEME_KEY, next)
    this.theme.set(next)
  }

  protected runStatus(): void {
    const terminal = this.terminal()
    terminal?.focus()
    terminal?.run('orbit status').then((report) => this.report.set(report), () => undefined)
  }

  protected toggleMounted(): void {
    if (this.mounted()) {
      this.mounted.set(false)
      return
    }
    this.backend.set(createOrbitBackend(strings.shellBanner))
    this.mounts.update((count) => count + 1)
    this.mounted.set(true)
  }

  protected onReady(): void {
    this.notify({ kind: 'terminalReady', detail: strings.eventReady })
  }

  protected onError(error: unknown): void {
    this.notify({ kind: 'terminalError', detail: error instanceof Error ? error.message : String(error) })
  }

  protected onEvent(event: DocsTerminalEvent): void {
    this.notify({ kind: 'terminalEvent', detail: describeEvent(event, strings) })
  }

  private notify(notification: Notification): void {
    this.notifications.update((count) => count + 1)
    this.last.set(notification)
  }
}
