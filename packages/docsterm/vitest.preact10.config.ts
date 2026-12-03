import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: [{ find: /^preact(\/.*)?$/, replacement: 'preact-10$1' }] },
  test: {
    name: 'docsterm-preact10',
    testTimeout: 15_000,
    include: ['test/preact*.test.ts'],
    env: { DOCSTERM_PREACT_MAJOR: '10' },
    server: { deps: { inline: ['preact-render-to-string', 'preact-10'] } },
  },
})
