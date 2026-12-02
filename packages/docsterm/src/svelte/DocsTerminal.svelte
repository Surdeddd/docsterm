<svelte:options accessors />

<script>
  import { createEventDispatcher } from 'svelte'
  import { boundTerminal } from './bound.js'

  export let backend = undefined
  export let ai = undefined
  export let locale = undefined
  export let theme = undefined
  export let fontFamily = undefined
  export let fontSize = undefined
  export let pageContext = undefined
  export let welcome = undefined
  export let ariaLabel = undefined
  export let screenReaderMode = undefined
  export let onReady = undefined
  export let onError = undefined
  export let onEvent = undefined
  export let element = null

  const dispatch = createEventDispatcher()
  const { handle, action: terminalAction } = boundTerminal()

  const withoutLabel = ({ 'aria-label': _label, ...rest }) => rest
  const ready = (terminal) => {
    dispatch('ready', terminal)
    if (onReady) onReady(terminal)
  }
  const failed = (error) => {
    const proceed = dispatch('error', error, { cancelable: true })
    if (onError) onError(error)
    else if (proceed) console.error(error)
  }
  const heard = (event) => {
    dispatch('event', event)
    if (onEvent) onEvent(event)
  }

  export function run(text) {
    return handle.run(text)
  }

  export function insert(text) {
    handle.insert(text)
  }

  export function focus() {
    handle.focus()
  }

  export function clear() {
    handle.clear()
  }

  $: host = withoutLabel($$restProps)
  $: label = ariaLabel ?? $$restProps['aria-label']
</script>

<div
  bind:this={element}
  use:terminalAction={{
    backend,
    ai,
    locale,
    theme,
    fontFamily,
    fontSize,
    pageContext,
    welcome,
    ariaLabel: label,
    screenReaderMode,
    onReady: ready,
    onError: failed,
    onEvent: heard,
  }}
  {...host}
></div>
