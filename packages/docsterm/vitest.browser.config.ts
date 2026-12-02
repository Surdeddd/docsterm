import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [svelte()],
  resolve: { conditions: ['browser'] },
  test: {
    name: 'docsterm-browser',
    include: ['test/**/*.browser.test.{ts,tsx}'],
    passWithNoTests: true,
  },
})
