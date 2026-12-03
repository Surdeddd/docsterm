import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: [{ find: /^solid-js(\/.*)?$/, replacement: 'solid-js-v1$1' }] },
  test: {
    name: 'docsterm-solid-v1-server',
    testTimeout: 15_000,
    include: ['test/solid-v1/server.test.ts'],
    server: { deps: { inline: [/solid-js/] } },
  },
})
