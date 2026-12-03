import { expect, test, type Page } from '@playwright/test'
import { SHELL, readScreen, runCommand, typeText, waitForPrompt, type Screen } from './helpers'

const HERO = '#terminal-mock'
const HIDDEN_MS = 2000

const settledRows = async (page: Page): Promise<string[]> => {
  await waitForPrompt(page, HERO, SHELL)
  return (await readScreen(page, HERO)).rows
}

test.describe('terminal layout', () => {
  test('a terminal mounted in a hidden container lays its banner out once it is shown', async ({ page, context }) => {
    const visible = await context.newPage()
    await visible.goto('/')
    const reference = await settledRows(visible)
    await visible.close()

    await page.addInitScript((delay) => {
      const hide = () => {
        const style = document.createElement('style')
        style.textContent = '#terminal-mock { display: none !important; }'
        document.documentElement.append(style)
        setTimeout(() => style.remove(), delay)
      }
      if (document.documentElement) {
        hide()
        return
      }
      const observer = new MutationObserver(() => {
        if (!document.documentElement) return
        observer.disconnect()
        hide()
      })
      observer.observe(document, { childList: true })
    }, HIDDEN_MS)
    await page.goto('/')
    await expect(page.locator(HERO)).toBeHidden()
    await expect(page.locator(HERO)).toBeVisible({ timeout: HIDDEN_MS * 5 })
    await expect.poll(async () => (await readScreen(page, HERO)).rows, { timeout: 15_000 }).toEqual(reference)
  })

  test('collapsing the width to zero and restoring it keeps the transcript', async ({ page }) => {
    await page.goto('/')
    for (const word of ['one', 'two', 'three']) expect(await runCommand(page, HERO, `echo ${word}`)).toEqual([word])
    await typeText(page, 'echo four')
    let before: Screen = { rows: [], cursor: -1 }
    await expect
      .poll(async () => {
        before = await readScreen(page, HERO)
        return before.rows[before.cursor]
      })
      .toBe(`${SHELL}echo four`)
    await page.evaluate(async (selector) => {
      const slot = document.querySelector<HTMLElement>(selector)
      if (!slot) throw new Error(`${selector} is missing`)
      const full = slot.getBoundingClientRect().width
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      for (let step = 9; step >= 0; step -= 1) {
        slot.style.width = `${(full * step) / 10}px`
        await frame()
      }
      for (let step = 1; step <= 10; step += 1) {
        slot.style.width = `${(full * step) / 10}px`
        await frame()
      }
      slot.style.width = ''
    }, HERO)
    await expect.poll(async () => readScreen(page, HERO), { timeout: 15_000 }).toEqual(before)
  })
})
