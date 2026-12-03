<script lang="ts">
  import { DocsTerminal } from '../../../src/svelte/index.js'
  import type { Source } from './reactive.svelte.js'

  let { props }: { props: Source<Record<string, unknown>> } = $props()
  let terminal = $state.raw<DocsTerminal | undefined>()

  export function instance() {
    return terminal
  }
</script>

<DocsTerminal bind:this={terminal} {...props.value} />
