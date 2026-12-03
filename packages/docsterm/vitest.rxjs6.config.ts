import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { defineConfig } from 'vitest/config'

const rxjs6 = dirname(createRequire(import.meta.url).resolve('rxjs6/package.json'))

export default defineConfig({
  resolve: {
    alias: [
      { find: /^rxjs$/, replacement: `${rxjs6}/_esm2015/index.js` },
      { find: /^rxjs\/operators$/, replacement: `${rxjs6}/_esm2015/operators/index.js` },
    ],
  },
  test: {
    name: 'docsterm-rxjs6',
    testTimeout: 15_000,
    include: ['test/angular.test.ts', 'test/angular-zone.test.ts'],
    env: { DOCSTERM_RXJS_MAJOR: '6' },
    server: { deps: { inline: [/@angular/, /rxjs/] } },
  },
})
