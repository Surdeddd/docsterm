import { Component, viewChild } from '@angular/core'
import type { Backend } from 'docsterm'
import { DocsTerminalComponent, type DocsTerminalHandle } from 'docsterm/angular'
import { createShellBackend } from 'docsterm/shell'

@Component({
  selector: 'app-docs-page',
  imports: [DocsTerminalComponent],
  template: '<docsterm-terminal #shell [backend]="backend" theme="auto" (terminalError)="failure = $event" />',
})
export class DocsPage {
  readonly backend = createShellBackend({ cwd: '/project' })
  readonly terminal = viewChild.required(DocsTerminalComponent)
  failure: unknown = null

  useLateBackend(late: Backend | undefined): void {
    this.terminal().backend = late
  }

  async listFiles(): Promise<number> {
    const handle: DocsTerminalHandle = this.terminal()
    const report = await handle.run('ls')
    return report.exitCode
  }
}
