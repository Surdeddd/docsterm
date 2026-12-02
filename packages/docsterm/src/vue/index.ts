import {
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  toRaw,
  watch,
  type AllowedComponentProps,
  type ComponentCustomProps,
  type ComponentPublicInstance,
  type PropType,
  type VNodeProps,
} from 'vue'
import { OPTION_NAMES, createTerminalBinding, terminalHandle, type TerminalBindingOptions } from '../binding.js'
import type { DocsTerminal as DocsTerminalWidget } from '../index.js'
import type {
  AIProvider,
  Backend,
  DocsTerminalEvent,
  DocsTerminalOptions,
  Locale,
  PageContext,
  RunReport,
  ThemePreference,
} from '../index.js'

export interface DocsTerminalHandle {
  readonly element: HTMLElement | null
  run(text: string): Promise<RunReport>
  insert(text: string): void
  focus(): void
  clear(): void
}

export interface DocsTerminalProps extends Omit<DocsTerminalOptions, 'backend' | 'onEvent'> {
  backend?: Backend
}

export interface DocsTerminalComponent {
  new (): ComponentPublicInstance &
    DocsTerminalHandle & {
      $props: DocsTerminalProps & {
        onReady?: (terminal: DocsTerminalWidget) => void
        onError?: (error: unknown) => void
        onEvent?: (event: DocsTerminalEvent) => void
      } & VNodeProps &
        AllowedComponentProps &
        ComponentCustomProps
    }
}

type PropName = Exclude<(typeof OPTION_NAMES)[number], 'onEvent'>

const terminalProps = {
  backend: { type: Object as PropType<Backend> },
  ai: { type: Object as PropType<AIProvider> },
  locale: { type: String as PropType<Locale> },
  theme: { type: [String, Object] as PropType<ThemePreference> },
  fontFamily: { type: String },
  fontSize: { type: Number },
  pageContext: { type: Object as PropType<Partial<PageContext>> },
  welcome: { type: String },
  ariaLabel: { type: String },
  screenReaderMode: { type: Boolean, default: undefined },
} satisfies Record<PropName, object>

const PROP_NAMES = OPTION_NAMES.filter((name): name is PropName => name !== 'onEvent')

function optionsOf(props: Record<PropName, unknown>): TerminalBindingOptions {
  const options: Record<string, unknown> = {}
  for (const name of PROP_NAMES) {
    const value = toRaw(props[name])
    if (value !== undefined) options[name] = value
  }
  return options as TerminalBindingOptions
}

export const DocsTerminal = defineComponent({
  name: 'DocsTerminal',
  props: terminalProps,
  emits: {
    ready: (_terminal: DocsTerminalWidget) => true,
    error: (_error: unknown) => true,
    event: (_event: DocsTerminalEvent) => true,
  },
  setup(props, { emit, expose }) {
    const binding = createTerminalBinding(optionsOf(props), {
      onReady: (terminal) => emit('ready', terminal),
      onError: (error) => emit('error', error),
      onEvent: (event) => emit('event', event),
    })
    let host: HTMLElement | null = null
    const setHost = (element: unknown) => {
      host = element as HTMLElement | null
    }
    const update = () => binding.update(optionsOf(props))
    watch(() => [props.theme, props.pageContext], update, { deep: true })
    watch(() => PROP_NAMES.map((name) => props[name]), update)
    onMounted(() => binding.attach(host as HTMLElement))
    onBeforeUnmount(() => binding.detach())
    expose(
      Object.defineProperty(terminalHandle(binding), 'element', {
        get: () => binding.element ?? host,
        enumerable: true,
      }),
    )
    return () => h('div', { ref: setHost })
  },
}) as unknown as DocsTerminalComponent
