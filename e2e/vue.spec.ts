import { expect, test } from '@playwright/test'
import { SHELL, collectConsole, readScreen, runCommand, waitForOutput, waitForPrompt } from './helpers'

const SLOT = '#vue-terminal'
const BANNER = 'orbit 1.4.2 - fictional deploys for tiny apps. Try: ls, cat README.md, orbit help'

const problems = (messages: string[]) =>
  messages.filter((message) => message.startsWith('pageerror') || message.startsWith('error') || message.startsWith('warning'))

test.describe('vue page', () => {
  test('mounts a terminal that shows its prompt and runs a command typed by the reader', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/vue.html')
    const screen = await waitForPrompt(page, SLOT, SHELL)
    await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    await expect(page.locator('#vue-mounted')).toHaveAttribute('data-mounted', 'true')
    await expect(page.locator('#vue-handle')).toHaveText('handle: clear, element, focus, insert, run')
    expect(await runCommand(page, SLOT, 'echo typed by the reader')).toEqual(['typed by the reader'])
    expect(await runCommand(page, SLOT, 'orbit help')).toEqual(['commands: init, deploy, status, destroy [--force], help'])
    expect(problems(messages)).toEqual([])
  })

  test('run() through the handle runs the command and the page shows the last notification', async ({ page }) => {
    await page.goto('/vue.html')
    await waitForPrompt(page, SLOT, SHELL)
    const notifications = page.locator('#vue-notifications')
    await expect(notifications).toHaveAttribute('data-count', '2')
    await page.locator('#vue-run').click()
    expect(await waitForOutput(page, SLOT, `${SHELL}orbit status`, SHELL)).toEqual([
      'status: RUNNING',
      'region: eu-central',
      'version: 14',
    ])
    await expect(notifications).toHaveAttribute('data-count', '3')
    await expect(page.locator('#vue-last')).toHaveText(
      /^last notification: event: orbit status · api · exit 0 · \d+ ms$/,
    )
    await expect(page.locator('#vue-report')).toHaveText('run() resolved: exit 0, "status: RUNNING"')
  })

  test('applies a theme changed through the prop without a remount, scrollback included', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/vue.html')
    await waitForPrompt(page, SLOT, SHELL)
    expect(await runCommand(page, SLOT, 'export FOO=bar')).toEqual([])
    expect(await runCommand(page, SLOT, 'echo $FOO')).toEqual(['bar'])
    const color = () => page.locator(`${SLOT} .xterm-rows`).evaluate((element) => getComputedStyle(element).color)
    expect(await color()).toBe('rgb(15, 17, 20)')
    await page.locator('#vue-theme').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect.poll(color).toBe('rgb(233, 234, 236)')
    await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
    const screen = await readScreen(page, SLOT)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    expect(screen.rows).toContain(`${SHELL}export FOO=bar`)
    expect(await runCommand(page, SLOT, 'echo "$FOO again"')).toEqual(['bar again'])
    await page.locator('#vue-theme').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(color).toBe('rgb(15, 17, 20)')
    expect(await runCommand(page, SLOT, 'echo "$FOO once more"')).toEqual(['bar once more'])
    await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
    expect(problems(messages)).toEqual([])
  })

  test('gives a working terminal when the component is unmounted and mounted again', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/vue.html')
    await waitForPrompt(page, SLOT, SHELL)
    expect(await runCommand(page, SLOT, 'echo before')).toEqual(['before'])

    await page.locator('#vue-toggle').click()
    await expect(page.locator('#vue-mounted')).toHaveAttribute('data-mounted', 'false')
    await expect(page.locator(SLOT)).toHaveCount(0)
    await expect(page.locator('.xterm')).toHaveCount(0)
    await expect(page.locator('#vue-placeholder')).toBeVisible()
    await expect(page.locator('#vue-run')).toBeDisabled()

    await page.locator('#vue-toggle').click()
    await expect(page.locator('#vue-mounted')).toHaveAttribute('data-mounted', 'true')
    const screen = await waitForPrompt(page, SLOT, SHELL)
    await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    expect(screen.rows).not.toContain(`${SHELL}echo before`)
    expect(await runCommand(page, SLOT, 'echo after')).toEqual(['after'])
    await expect(page.locator('#vue-handle')).toHaveText('handle: clear, element, focus, insert, run')

    await page.locator('#vue-run').click()
    expect(await waitForOutput(page, SLOT, `${SHELL}orbit status`, SHELL)).toEqual([
      'status: RUNNING',
      'region: eu-central',
      'version: 14',
    ])
    expect(problems(messages)).toEqual([])
  })

  test('speaks russian with the page', async ({ page }) => {
    await page.goto('/vue.html?locale=ru')
    await expect(page).toHaveTitle('docsterm - компонент для Vue')
    await expect(page.locator('#vue-theme')).toHaveText('сменить тему')
    await expect(page.locator('#vue-handle')).toHaveText('хэндл: clear, element, focus, insert, run')
    const screen = await waitForPrompt(page, SLOT, SHELL)
    expect(screen.rows.join(' ')).toContain('docsterm готов')
    await page.locator('#vue-run').click()
    await expect(page.locator('#vue-report')).toHaveText('run() вернул: код 0, «status: RUNNING»')
  })
})
