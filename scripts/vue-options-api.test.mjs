import assert from 'node:assert/strict'
import { test } from 'node:test'

test('the demo build compiles Vue without the Options API, because the Vue spec pins the five-member handle only in a build like that', async () => {
  const { default: config } = await import('../demo/vite.config.ts')
  assert.equal(config.define.__VUE_OPTIONS_API__, false)
})
