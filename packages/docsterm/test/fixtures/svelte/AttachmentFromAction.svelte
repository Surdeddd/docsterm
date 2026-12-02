<script lang="ts">
  import { fromAction } from 'svelte/attachments'
  import { docsTerminal } from '../../../src/svelte/index.js'
  import type { Backend } from '../../../src/types.js'

  let { backend }: { backend: Backend } = $props()
  let theme = $state({ background: '#000000' })
  let locale = $state<'en' | 'ru'>('en')

  export function paint(color: string) {
    theme.background = color
  }

  export function speak(next: 'en' | 'ru') {
    locale = next
  }
</script>

<div id="host" {@attach fromAction(docsTerminal, () => ({ backend, locale, theme: $state.snapshot(theme) }))}></div>
