import { Component, input } from '@angular/core'

@Component({
  selector: 'docsterm-terminal',
  template: '<span>{{ label() }}</span>',
})
export class DocsTerminalComponent {
  readonly label = input('probe')
}
