<script lang="ts">
  import { DocsTerminal } from '../../../src/svelte/index.js'
  import type { Backend } from '../../../src/types.js'

  let { backend }: { backend: Backend } = $props()
  let theme = $state({ background: '#000000' })
  let pageContext = $state({ title: 'Install' })

  export function paint(color: string) {
    theme.background = color
  }

  export function retitle(title: string) {
    pageContext.title = title
  }
</script>

<DocsTerminal {backend} {theme} {pageContext} />
