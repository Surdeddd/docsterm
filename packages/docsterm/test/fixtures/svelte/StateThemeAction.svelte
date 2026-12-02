<script lang="ts">
  import { docsTerminal } from '../../../src/svelte/index.js'
  import type { Backend } from '../../../src/types.js'

  let { backend }: { backend: Backend } = $props()
  let theme = $state({ background: '#000000' })

  export function paint(color: string) {
    theme.background = color
  }
</script>

<div id="host" use:docsTerminal={{ backend, theme }}></div>
