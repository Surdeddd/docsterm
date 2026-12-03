import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'test/**/*.browser.test.{ts,tsx}', 'test/solid-v1/**'],
    testTimeout: 15_000,
  },
})
