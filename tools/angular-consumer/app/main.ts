import { Component, provideZonelessChangeDetection } from '@angular/core'
import { bootstrapApplication } from '@angular/platform-browser'
import { DocsTerminalComponent } from 'docsterm/angular'

@Component({
  selector: 'app-root',
  imports: [DocsTerminalComponent],
  template: '<docsterm-terminal label="linked" />',
})
class App {}

bootstrapApplication(App, { providers: [provideZonelessChangeDetection()] })
