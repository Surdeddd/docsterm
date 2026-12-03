import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [{ find: /^solid-js(\/.*)?$/, replacement: 'solid-js-v1$1' }],
    conditions: ['browser'],
  },
  test: {
    name: 'docsterm-solid-v1',
    testTimeout: 15_000,
    include: ['test/solid-v1/client.test.ts'],
    server: { deps: { inline: [/solid-js/] } },
  },
})
