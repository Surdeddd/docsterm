import {
  defineComponent,
  getCurrentInstance,
  h,
  onBeforeUnmount,
  onBeforeUpdate,
  onMounted,
  toRaw,
  version,
  watch,
  type AllowedComponentProps,
  type ComponentCustomProps,
  type ComponentInternalInstance,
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

type RawProps = Record<string, unknown>

function optionsOf(props: Record<PropName, unknown>, written: RawProps): TerminalBindingOptions {
  const options: Record<string, unknown> = {}
  for (const name of PROP_NAMES) {
    const value = toRaw(name === 'ariaLabel' ? (written.ariaLabel ?? written['aria-label']) : props[name])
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
    if (Number.parseInt(version, 10) < 3) {
      throw new Error(
        `docsterm/vue needs Vue 3.3 or newer, but found Vue ${version}. In a project on an older Vue use the <docs-terminal> element from docsterm/element.`,
      )
    }
    const instance = getCurrentInstance() as ComponentInternalInstance
    const written = (): RawProps => instance.vnode.props ?? {}
    const binding = createTerminalBinding(optionsOf(props, written()), {
      onReady: (terminal) => emit('ready', terminal),
      onError: (error) => {
        if (!written().onError && !written().onErrorOnce) console.error(error)
        emit('error', error)
      },
      onEvent: (event) => emit('event', event),
    })
    let host: HTMLElement | null = null
    const setHost = (element: unknown) => {
      host = element as HTMLElement | null
    }
    const update = () => binding.update(optionsOf(props, written()))
    watch(() => [props.theme, props.pageContext], update, { deep: true })
    onBeforeUpdate(update)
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
