import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { getPageStrings } from '../demo/src/i18n.ts'

const manifest = JSON.parse(readFileSync(new URL('../packages/docsterm/package.json', import.meta.url), 'utf8'))

const exported = Object.keys(manifest.exports)
  .filter((key) => key !== './package.json')
  .map((key) => (key === '.' ? manifest.name : `${manifest.name}/${key.slice(2)}`))

const expected = [...new Set([...exported, 'docsterm/angular'])].sort()

for (const locale of ['en', 'ru']) {
  test(`demo bodies: ${locale} describes every export of the package and the Angular entry that is still to come`, () => {
    const bodies = getPageStrings(locale).packageBodies
    assert.deepEqual(Object.keys(bodies).sort(), expected)
    assert.deepEqual(
      expected.filter((name) => typeof bodies[name] !== 'string' || bodies[name].trim() === ''),
      [],
    )
  })
}

test('demo bodies: the Russian body of docsterm/angular is Russian and the English one is not', () => {
  assert.match(getPageStrings('ru').packageBodies['docsterm/angular'], /[а-яё]/i)
  assert.doesNotMatch(getPageStrings('en').packageBodies['docsterm/angular'], /[а-яё]/i)
})
