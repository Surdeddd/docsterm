import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [svelte({ configFile: false })],
  resolve: { conditions: ['browser'] },
  test: {
    name: 'docsterm-browser',
    testTimeout: 15_000,
    include: ['test/**/*.browser.test.{ts,tsx}'],
    passWithNoTests: true,
    server: { deps: { inline: ['solid-js', '@solidjs/web'] } },
  },
})
