import {
  afterNextRender,
  Component,
  ElementRef,
  EventEmitter,
  inject,
  Input,
  NgZone,
  Output,
  ViewEncapsulation,
  type DoCheck,
  type OnDestroy,
} from '@angular/core'
import { createTerminalBinding, OPTION_NAMES, type TerminalBindingOptions } from '../binding.js'
import type { DocsTerminal } from '../index.js'
import type {
  AIProvider,
  Backend,
  DocsTerminalEvent,
  Locale,
  PageContext,
  RunReport,
  ThemePreference,
} from '../types.js'

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

type InputName = Exclude<(typeof OPTION_NAMES)[number], 'onEvent'>

const INPUT_NAMES = OPTION_NAMES.filter((name): name is InputName => name !== 'onEvent')

@Component({
  selector: 'docsterm-terminal',
  template: '',
  styles: 'docsterm-terminal { display: block; }',
  encapsulation: ViewEncapsulation.None,
})
export class DocsTerminalComponent implements DocsTerminalHandle, DoCheck, OnDestroy {
  @Input() backend?: Backend
  @Input() ai?: AIProvider
  @Input() locale?: Locale
  @Input() theme?: ThemePreference
  @Input() fontFamily?: string
  @Input() fontSize?: number
  @Input() pageContext?: Partial<PageContext>
  @Input() welcome?: string
  @Input() ariaLabel?: string
  @Input() screenReaderMode?: boolean

  @Output() readonly terminalReady = new EventEmitter<DocsTerminal>()
  @Output() readonly terminalError = new EventEmitter<unknown>()
  @Output() readonly terminalEvent = new EventEmitter<DocsTerminalEvent>()

  private readonly zone = inject(NgZone)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement
  private readonly binding = createTerminalBinding(
    {},
    {
      onReady: (terminal) => this.zone.run(() => this.terminalReady.emit(terminal)),
      onEvent: (event) => this.zone.run(() => this.terminalEvent.emit(event)),
      onError: (error) => {
        if (this.terminalError.observed) this.zone.run(() => this.terminalError.emit(error))
        else console.error(error)
      },
    },
  )
  private labels: MutationObserver | null = null

  constructor() {
    afterNextRender(() => {
      this.sync()
      this.zone.runOutsideAngular(() => {
        this.binding.attach(this.host)
        this.labels = new MutationObserver(() => this.sync())
        this.labels.observe(this.host, { attributes: true, attributeFilter: ['aria-label'] })
      })
    })
  }

  get element(): HTMLElement | null {
    return this.binding.element ?? this.host
  }

  run(text: string): Promise<RunReport> {
    return this.zone.runOutsideAngular(() => this.binding.run(text))
  }

  insert(text: string): void {
    this.zone.runOutsideAngular(() => this.binding.insert(text))
  }

  focus(): void {
    this.zone.runOutsideAngular(() => this.binding.focus())
  }

  clear(): void {
    this.zone.runOutsideAngular(() => this.binding.clear())
  }

  ngDoCheck(): void {
    if (this.labels) this.sync()
  }

  ngOnDestroy(): void {
    this.labels?.disconnect()
    this.labels = null
    this.zone.runOutsideAngular(() => this.binding.detach())
  }

  private sync(): void {
    this.zone.runOutsideAngular(() => this.binding.update(this.options()))
  }

  private options(): TerminalBindingOptions {
    const options: Record<string, unknown> = {}
    for (const name of INPUT_NAMES) {
      if (this[name] !== undefined) options[name] = this[name]
    }
    const label = this.host.getAttribute('aria-label')
    if (options.ariaLabel === undefined && label !== null) options.ariaLabel = label
    return options as TerminalBindingOptions
  }
}
