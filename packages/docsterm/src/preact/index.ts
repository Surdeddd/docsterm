import { Component, h, type FunctionComponent, type JSX, type Ref } from 'preact'
import {
  CONTROL_NAMES,
  createTerminalBinding,
  OPTION_NAMES,
  terminalHandle,
  type TerminalBinding,
  type TerminalBindingCallbacks,
  type TerminalBindingOptions,
} from '../binding.js'
import type { DocsTerminal as DocsTerminalWidget } from '../index.js'
import type { Backend, DocsTerminalEvent, DocsTerminalOptions, RunReport } from '../index.js'

type DataAttributes = { [attribute: `data-${string}`]: string | number | boolean | undefined }

type AriaAttributes = { [attribute: `aria-${string}`]: string | number | boolean | undefined }

type HostAttributes = Pick<JSX.IntrinsicElements['div'], 'id' | 'title' | 'role' | 'class' | 'className' | 'style'>

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

export interface DocsTerminalProps
  extends Omit<DocsTerminalOptions, 'backend' | 'onEvent'>, HostAttributes, AriaAttributes, DataAttributes {
  backend?: Backend
  ref?: Ref<DocsTerminalHandle>
  onReady?: (terminal: DocsTerminalWidget) => void
  onError?: (error: unknown) => void
  onEvent?: (event: DocsTerminalEvent) => void
}

const OPTIONS_IN_PROPS = OPTION_NAMES.filter((name) => name !== 'onEvent')

const HOST_ATTRIBUTES = new Set(['id', 'title', 'role', 'class', 'className', 'style'])

const isHostAttribute = (name: string): boolean =>
  HOST_ATTRIBUTES.has(name) || name.startsWith('aria-') || name.startsWith('data-')

function splitProps(props: DocsTerminalProps) {
  const source = props as Record<string, unknown>
  const host: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(source)) {
    if (name !== 'aria-label' && isHostAttribute(name)) host[name] = value
  }
  const options: Record<string, unknown> = {}
  for (const name of OPTIONS_IN_PROPS) options[name] = source[name]
  options.ariaLabel ??= props['aria-label']
  return { host, options: options as TerminalBindingOptions }
}

const callbacksOf = ({ onReady, onError, onEvent }: DocsTerminalProps): TerminalBindingCallbacks => ({
  onReady,
  onError,
  onEvent,
})

type Release = (() => void) | null

function lend(ref: DocsTerminalProps['ref'], handle: DocsTerminalHandle): Release {
  if (typeof ref === 'function') {
    const cleanup: unknown = ref(handle)
    return typeof cleanup === 'function' ? (cleanup as () => void) : () => void ref(null)
  }
  if (ref) {
    ref.current = handle
    return () => {
      ref.current = null
    }
  }
  return null
}

class Terminal extends Component<DocsTerminalProps> implements DocsTerminalHandle {
  static displayName = 'DocsTerminal'

  declare run: DocsTerminalHandle['run']
  declare insert: DocsTerminalHandle['insert']
  declare focus: DocsTerminalHandle['focus']
  declare clear: DocsTerminalHandle['clear']
  private readonly binding: TerminalBinding
  private container: HTMLDivElement | null = null
  private lent: DocsTerminalProps['ref']
  private release: Release = null
  private destroyed = false

  constructor(props: DocsTerminalProps) {
    super(props)
    this.binding = createTerminalBinding(splitProps(props).options, callbacksOf(props))
    const handle = terminalHandle(this.binding)
    for (const name of CONTROL_NAMES) Object.defineProperty(this, name, { value: handle[name] })
  }

  get element(): HTMLElement | null {
    return this.binding.element ?? this.container
  }

  componentDidMount(): void {
    if (!this.destroyed) this.binding.attach(this.container as HTMLDivElement)
  }

  componentDidUpdate(): void {
    this.binding.update(splitProps(this.props).options, callbacksOf(this.props))
    this.lendHandle()
  }

  componentWillUnmount(): void {
    this.destroyed = true
    this.binding.detach()
    this.release?.()
    this.release = null
  }

  private lendHandle(): void {
    const ref = Object.prototype.propertyIsEnumerable.call(this.props, 'ref') ? this.props.ref : undefined
    if (ref === this.lent) return
    this.release?.()
    this.lent = ref
    this.release = lend(ref, this)
  }

  private readonly hold = (element: HTMLDivElement | null): void => {
    this.container = element
    if (element) this.lendHandle()
  }

  render(props: DocsTerminalProps) {
    return h('div', { ref: this.hold, ...splitProps(props).host })
  }
}

export const DocsTerminal = Terminal as unknown as FunctionComponent<DocsTerminalProps>
