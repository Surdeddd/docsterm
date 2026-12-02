import { Component, signal, viewChild, type EnvironmentProviders } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminalComponent } from 'docsterm/angular'
import { createMockBackend } from 'docsterm/mock'

@Component({
  selector: 'app-root',
  imports: [DocsTerminalComponent],
  template: `
    <docsterm-terminal
      id="linked"
      aria-label="Linked terminal"
      [backend]="backend"
      [theme]="theme()"
      welcome="welcome"
      locale="en"
      fontFamily="monospace"
      [fontSize]="13"
      (terminalReady)="status.set('ready')"
      (terminalError)="status.set('failed')"
      (terminalEvent)="record($event)"
    />
    <docsterm-terminal id="attributed" [attr.aria-label]="attrLabel()" [backend]="other" />
    <docsterm-terminal id="bound" [aria-label]="'bound label'" [backend]="third" />
    <p id="status">{{ status() }}</p>
  `,
})
export class App {
  readonly terminal = viewChild.required(DocsTerminalComponent)
  readonly backend = createMockBackend({ script: { hello: { output: 'hi from mock' } } })
  readonly other = createMockBackend({ script: {} })
  readonly third = createMockBackend({ script: {} })
  readonly attrLabel = signal<string | null>('attr one')
  readonly theme = signal<'light' | 'dark'>('light')
  readonly status = signal('mounting')
  readonly events = signal<string[]>([])

  record(event: DocsTerminalEvent): void {
    this.events.update((all) => [...all, event.type])
  }
}

export async function start(providers: EnvironmentProviders[]): Promise<App> {
  const application = await bootstrapApplication(App, { providers })
  const root = application.components[0]
  if (!root) throw new Error('the application has no root component')
  Object.assign(window, { consumer: { app: root.instance, destroy: () => application.destroy() } })
  return root.instance
}
