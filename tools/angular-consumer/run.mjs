import { JSDOM } from 'jsdom'
import { bundleApps } from './build.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check, label) {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(5)
  }
}

async function exercise(code) {
  const dom = new JSDOM('<!doctype html><app-root></app-root>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const { window } = dom
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })
  window.eval(code)
  await until(() => window.consumer?.app?.status() === 'ready', 'the terminal to become ready')
  const { app, destroy } = window.consumer
  const document = window.document
  const host = document.querySelector('docsterm-terminal')
  const xterm = host.querySelector('.xterm')
  const report = await app.terminal().run('hello')
  const rows = () => document.querySelector('.xterm-rows')?.textContent ?? ''
  await until(() => rows().includes('hi from mock'), 'the command output')
  app.theme.set('dark')
  await sleep(50)
  const sameTerminal = host.querySelector('.xterm') === xterm
  const keptScrollback = rows().includes('hi from mock')
  const attributed = document.querySelector('#attributed')
  await until(() => attributed.querySelector('.xterm'), 'the second terminal')
  const terminalLabel = () => attributed.querySelector('[role="region"]')?.getAttribute('aria-label') ?? null
  const attributedLabels = { first: attributed.getAttribute('aria-label'), terminal: terminalLabel() }
  app.attrLabel.set('attr two')
  await sleep(50)
  attributedLabels.second = attributed.getAttribute('aria-label')
  app.attrLabel.set(null)
  await sleep(50)
  attributedLabels.third = attributed.getAttribute('aria-label')
  attributedLabels.terminalAfter = terminalLabel()
  const bound = document.querySelector('#bound')
  await until(() => bound.querySelector('.xterm'), 'the third terminal')
  const boundLabels = {
    host: bound.getAttribute('aria-label'),
    terminal: bound.querySelector('[role="region"]')?.getAttribute('aria-label') ?? null,
  }
  const result = {
    partialDeclarations: /ɵɵngDeclare/.test(code),
    terminals: host.querySelectorAll('.xterm').length,
    attributes: { id: host.getAttribute('id'), ariaLabel: host.getAttribute('aria-label') },
    labelled: Array.from(host.querySelectorAll('[aria-label]'), (element) => element.tagName.toLowerCase()).sort(),
    report,
    events: app.events(),
    sameTerminal,
    keptScrollback,
    attributedLabels,
    boundLabels,
  }
  destroy()
  await sleep(20)
  result.terminalsAfterDestroy = host.querySelectorAll('.xterm').length
  window.close()
  return result
}

const apps = await bundleApps()
const results = {}
for (const [name, code] of Object.entries(apps)) results[name] = await exercise(code)
process.stdout.write(`${JSON.stringify(results)}\n`)
process.exit(0)
