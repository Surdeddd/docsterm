<script lang="ts">
  import { docsTerminal, type DocsTerminalActionParams } from '../../../src/svelte/index.js'
  import type { Source } from './reactive.svelte.js'

  let { params }: { params: Source<DocsTerminalActionParams> } = $props()
</script>

<div id="host" use:docsTerminal={params.value}></div>
