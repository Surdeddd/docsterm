<script lang="ts">
  import { untrack } from 'svelte'
  import { DocsTerminal } from '../../../src/svelte/index.js'
  import type { Backend } from '../../../src/types.js'

  let { create }: { create: () => Backend } = $props()
  let backend = $state.raw(untrack(() => create()))
  let theme = $state({ background: '#000000' })

  export function replace(next: Backend = create()) {
    backend = next
  }

  export function paint(color: string) {
    theme.background = color
  }

  export function current() {
    return backend
  }
</script>

<DocsTerminal {backend} {theme} />
