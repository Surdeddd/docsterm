import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: ['packages/*/vitest.config.ts', 'packages/*/vitest.browser.config.ts'],
    coverage: {
      include: ['packages/docsterm/src/**/*.{ts,tsx}'],
      exclude: ['packages/docsterm/src/javascript/runtime.ts'],
      thresholds: { statements: 96, branches: 91, functions: 97, lines: 97 },
    },
  },
})
