import { expect, test } from '@playwright/test'
import { SHELL, collectConsole, readScreen, runCommand, waitForOutput, waitForPrompt } from './helpers'

const SLOT = '#preact-terminal'
const BANNER = 'orbit 1.4.2 - fictional deploys for tiny apps. Try: ls, cat README.md, orbit help'

const errorsOf = (messages: string[]) =>
  messages.filter((message) => message.startsWith('pageerror') || message.startsWith('error'))

test.describe('preact page', () => {
  test('mounts a terminal that shows its prompt and runs what the reader types', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/preact.html')
    const screen = await waitForPrompt(page, SLOT, SHELL)
    await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    expect(await runCommand(page, SLOT, 'echo hello from preact')).toEqual(['hello from preact'])
    expect(errorsOf(messages)).toEqual([])
  })

  test('run() through the ref handle runs a command and the notification line reports it', async ({ page }) => {
    await page.goto('/preact.html')
    await waitForPrompt(page, SLOT, SHELL)
    await expect(page.locator('#preact-notification')).toHaveText(/^last notification: ready$/)
    await expect(page.locator('#preact-report')).toHaveText('last report: none yet')
    await page.locator('#preact-run').click()
    expect(await waitForOutput(page, SLOT, `${SHELL}orbit status`, SHELL)).toEqual([
      'status: RUNNING',
      'region: eu-central',
      'version: 14',
    ])
    await expect(page.locator('#preact-notification')).toHaveText(
      /^last notification: orbit status · api · exit 0 · \d+ ms$/,
    )
    await expect(page.locator('#preact-report')).toHaveText('last report: exit 0 · status: RUNNING')
  })

  test('a theme changed through the prop is applied without a remount', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/preact.html')
    await waitForPrompt(page, SLOT, SHELL)
    expect(await runCommand(page, SLOT, 'export FOO=bar')).toEqual([])
    await page.locator(`${SLOT} .xterm`).evaluate((element) => {
      element.setAttribute('data-first-mount', 'yes')
    })
    const color = () => page.locator(`${SLOT} .xterm-rows`).evaluate((element) => getComputedStyle(element).color)
    expect(await color()).toBe('rgb(15, 17, 20)')
    await page.locator('#preact-theme').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect.poll(color).toBe('rgb(233, 234, 236)')
    await expect(page.locator(`${SLOT} .xterm`)).toHaveAttribute('data-first-mount', 'yes')
    await expect(page.locator('#preact-mounts')).toHaveAttribute('data-count', '1')
    expect(await runCommand(page, SLOT, 'echo "$FOO again"')).toEqual(['bar again'])
    const screen = await readScreen(page, SLOT)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    expect(errorsOf(messages)).toEqual([])
  })

  test('unmounting the component and mounting it again gives a working terminal', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/preact.html')
    await waitForPrompt(page, SLOT, SHELL)
    expect(await runCommand(page, SLOT, 'export FOO=bar')).toEqual([])
    await page.locator('#preact-remount').click()
    await expect(page.locator('#preact-mounts')).toHaveAttribute('data-count', '2')
    await expect(page.locator(`${SLOT} .xterm`)).toHaveCount(1)
    const screen = await waitForPrompt(page, SLOT, SHELL)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    expect(await runCommand(page, SLOT, 'echo "[$FOO]"')).toEqual(['[]'])
    await page.locator('#preact-run').click()
    expect(await waitForOutput(page, SLOT, `${SHELL}orbit status`, SHELL)).toEqual([
      'status: RUNNING',
      'region: eu-central',
      'version: 14',
    ])
    expect(errorsOf(messages)).toEqual([])
  })

  test('speaks russian with the page', async ({ page }) => {
    await page.goto('/preact.html?locale=ru')
    await expect(page).toHaveTitle('docsterm - компонент для Preact')
    await expect(page.locator('#preact-remount')).toHaveText('убрать и смонтировать снова')
    const screen = await waitForPrompt(page, SLOT, SHELL)
    expect(screen.rows.join(' ')).toContain('docsterm готов')
    await expect(page.locator('#preact-report')).toHaveText('последний отчёт: пока нет')
    await page.locator('#preact-run').click()
    await expect(page.locator('#preact-report')).toHaveText('последний отчёт: код 0 · status: RUNNING')
  })
})
