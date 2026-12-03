import { expect, test, type Page } from '@playwright/test'
import { SHELL, collectConsole, readScreen, runCommand, waitForOutput, waitForPrompt } from './helpers'

const SLOT = '#angular-terminal'
const BANNER = 'orbit 1.4.2 - fictional deploys for tiny apps. Try: ls, cat README.md, orbit help'

const VARIANTS = [
  ['without zone.js', '/angular.html'],
  ['with zone.js', '/angular.html?zone'],
] as const

const count = (page: Page, id: string) => page.locator(id).getAttribute('data-count').then(Number)

for (const [variant, url] of VARIANTS) {
  test.describe(`angular page, ${variant}`, () => {
    test('mounts one working terminal and applies a theme from its input without a remount', async ({ page }) => {
      const messages = collectConsole(page)
      await page.goto(url)
      const screen = await waitForPrompt(page, SLOT, SHELL)
      expect(await page.evaluate(() => 'Zone' in window)).toBe(variant === 'with zone.js')
      await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
      expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
      await expect(page.locator(`${SLOT} [role="region"]`)).toHaveAttribute('aria-label', 'Orbit shell')
      await expect(page.locator(`${SLOT} textarea.xterm-helper-textarea`)).toHaveAttribute('aria-label', 'Orbit shell')
      await expect(page.locator(SLOT)).not.toHaveAttribute('aria-label')

      expect(await runCommand(page, SLOT, 'export FOO=bar')).toEqual([])
      expect(await runCommand(page, SLOT, 'echo $FOO')).toEqual(['bar'])

      await page.locator(`${SLOT} .xterm`).evaluate((element) => element.setAttribute('data-same-terminal', ''))
      const color = () => page.locator(`${SLOT} .xterm-rows`).evaluate((element) => getComputedStyle(element).color)
      expect(await color()).toBe('rgb(15, 17, 20)')
      await page.locator('#angular-theme').click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await expect.poll(color).toBe('rgb(233, 234, 236)')
      await expect(page.locator(`${SLOT} .xterm[data-same-terminal]`)).toHaveCount(1)
      expect(await runCommand(page, SLOT, 'echo "$FOO again"')).toEqual(['bar again'])
      expect((await readScreen(page, SLOT)).rows.filter((row) => row === BANNER)).toHaveLength(1)
      expect(await count(page, '#angular-mounts')).toBe(1)
      expect(messages.filter((message) => message.startsWith('pageerror') || message.startsWith('error'))).toEqual([])
    })

    test('the handle runs a command and the page shows the notification', async ({ page }) => {
      await page.goto(url)
      await waitForPrompt(page, SLOT, SHELL)
      await expect(page.locator('#angular-last-notification')).toHaveAttribute('data-kind', /^terminal(Ready|Event)$/)
      await expect.poll(() => count(page, '#angular-notifications')).toBe(2)
      await page.locator('#angular-run').click()
      expect(await waitForOutput(page, SLOT, `${SHELL}orbit status`, SHELL)).toEqual([
        'status: RUNNING',
        'region: eu-central',
        'version: 14',
      ])
      await expect(page.locator('#angular-report')).toHaveText(
        'run() report: exit 0, output: status: RUNNING / region: eu-central / version: 14',
      )
      await expect(page.locator('#angular-report')).toHaveAttribute('data-exit-code', '0')
      await expect.poll(() => count(page, '#angular-notifications')).toBe(3)
      await expect(page.locator('#angular-last-notification')).toHaveText(
        /^last notification: terminalEvent - orbit status · api · exit 0 · \d+ ms$/,
      )
    })

    test('unmounts the terminal and mounts a fresh working one', async ({ page }) => {
      const messages = collectConsole(page)
      await page.goto(url)
      await waitForPrompt(page, SLOT, SHELL)
      expect(await runCommand(page, SLOT, 'export FOO=bar')).toEqual([])

      await page.locator('#angular-mount').click()
      await expect(page.locator(SLOT)).toHaveCount(0)
      await expect(page.locator('.xterm')).toHaveCount(0)
      await expect(page.locator('#angular-unmounted')).toBeVisible()
      await expect(page.locator('#angular-run')).toBeDisabled()

      await page.locator('#angular-mount').click()
      await expect(page.locator('#angular-mounts')).toHaveAttribute('data-count', '2')
      const screen = await waitForPrompt(page, SLOT, SHELL)
      await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
      expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
      expect(await runCommand(page, SLOT, 'echo "[$FOO]"')).toEqual(['[]'])
      await page.locator('#angular-run').click()
      expect(await waitForOutput(page, SLOT, `${SHELL}orbit status`, SHELL)).toEqual([
        'status: RUNNING',
        'region: eu-central',
        'version: 14',
      ])
      expect(messages.filter((message) => message.startsWith('pageerror') || message.startsWith('error'))).toEqual([])
    })
  })
}

test.describe('angular page', () => {
  test('speaks russian with the page', async ({ page }) => {
    await page.goto('/angular.html?locale=ru')
    await expect(page).toHaveTitle('docsterm - компонент для Angular')
    await expect(page.locator('#angular-theme')).toHaveText('сменить тему')
    const screen = await waitForPrompt(page, SLOT, SHELL)
    expect(screen.rows.join(' ')).toContain('docsterm готов')
    await expect(page.locator(`${SLOT} [role="region"]`)).toHaveAttribute('aria-label', 'Оболочка Orbit')
    await expect(page.locator('#angular-last-notification')).toContainText('последнее уведомление: ')
    await page.locator('#angular-run').click()
    await expect(page.locator('#angular-report')).toHaveText(
      'отчёт run(): код 0, вывод: status: RUNNING / region: eu-central / version: 14',
    )
  })
})
