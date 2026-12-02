import { JSDOM } from 'jsdom'
import { bundleApp } from './build.mjs'

const code = await bundleApp()
if (/ɵɵngDeclare/.test(code)) throw new Error('the bundle still holds partial declarations')

const dom = new JSDOM('<!doctype html><app-root></app-root>', { runScripts: 'outside-only', pretendToBeVisual: true })
dom.window.eval(code)
await new Promise((resolve) => setTimeout(resolve, 200))
const text = dom.window.document.querySelector('docsterm-terminal')?.textContent
if (text !== 'linked') throw new Error(`expected the linked component to render "linked", got ${JSON.stringify(text)}`)
console.log('linked and mounted:', text)
