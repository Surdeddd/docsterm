import { expect, test } from '@playwright/test'
import { SHELL, collectConsole, readScreen, runCommand, waitForOutput, waitForPrompt } from './helpers'

const MAIN = '#svelte-terminal'
const SMALL = '#svelte-small'
const BANNER = 'orbit 1.4.2 - fictional deploys for tiny apps. Try: ls, cat README.md, orbit help'

const problems = (messages: string[]) =>
  messages.filter((message) => message.startsWith('pageerror') || message.startsWith('error'))

test.describe('svelte page', () => {
  test('mounts the component and the action, and runs what the reader types in each', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/svelte.html')
    const screen = await waitForPrompt(page, MAIN, SHELL)
    await waitForPrompt(page, SMALL, SHELL)
    await expect(page.locator(`${MAIN} .xterm`)).toHaveCount(1)
    await expect(page.locator(`${SMALL} .xterm`)).toHaveCount(1)
    expect(screen.rows.filter((row) => row === BANNER)).toHaveLength(1)
    await expect(page.locator(MAIN)).toHaveAttribute('class', 'terminal-slot')
    await expect(page.locator('#svelte-notices')).toHaveAttribute('data-count', '2')
    await expect(page.locator('#svelte-last')).toHaveText('last notification: ready')

    expect(await runCommand(page, MAIN, 'export FOO=bar')).toEqual([])
    expect(await runCommand(page, MAIN, 'echo $FOO')).toEqual(['bar'])
    expect(await runCommand(page, SMALL, 'echo typed in the small one')).toEqual(['typed in the small one'])
    await expect(page.locator('#svelte-notices')).toHaveAttribute('data-count', '4')
    await expect(page.locator('#svelte-last')).toHaveText(/^last notification: echo \$FOO · typed · exit 0 · \d+ ms$/)
    expect(problems(messages)).toEqual([])
  })

  test('the handle runs a command and its report is shown, for the component and for the action', async ({ page }) => {
    await page.goto('/svelte.html')
    await waitForPrompt(page, MAIN, SHELL)
    await waitForPrompt(page, SMALL, SHELL)
    await expect(page.locator('#svelte-report')).toHaveText('no report yet')

    await page.locator('#svelte-run').click()
    expect(await waitForOutput(page, MAIN, `${SHELL}orbit status`, SHELL)).toEqual([
      'status: RUNNING',
      'region: eu-central',
      'version: 14',
    ])
    await expect(page.locator('#svelte-report')).toHaveText('report: exit 0 · status: RUNNING / region: eu-central / version: 14')
    await expect(page.locator('#svelte-last')).toHaveText(/^last notification: orbit status · api · exit 0 · \d+ ms$/)

    await page.locator('#svelte-small-run').click()
    expect(await waitForOutput(page, SMALL, `${SHELL}echo from-action`, SHELL)).toEqual(['from-action'])
    await expect(page.locator('#svelte-small-report')).toHaveText('action report: exit 0 · from-action')
  })

  test('a theme changed through the prop is applied without a remount', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/svelte.html')
    await waitForPrompt(page, MAIN, SHELL)
    await waitForPrompt(page, SMALL, SHELL)
    expect(await runCommand(page, MAIN, 'export FOO=bar')).toEqual([])
    await expect(page.locator('#svelte-notices')).toHaveAttribute('data-count', '3')

    const color = (slot: string) => page.locator(`${slot} .xterm-rows`).evaluate((element) => getComputedStyle(element).color)
    expect(await color(MAIN)).toBe('rgb(15, 17, 20)')
    expect(await color(SMALL)).toBe('rgb(15, 17, 20)')
    const terminal = await page.locator(`${MAIN} .xterm`).elementHandle()
    await page.locator('#svelte-theme').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect.poll(() => color(MAIN)).toBe('rgb(233, 234, 236)')
    await expect.poll(() => color(SMALL)).toBe('rgb(233, 234, 236)')

    expect(await terminal?.evaluate((element) => element.isConnected)).toBe(true)
    await expect(page.locator(`${MAIN} .xterm`)).toHaveCount(1)
    expect((await readScreen(page, MAIN)).rows.filter((row) => row === BANNER)).toHaveLength(1)
    expect(await runCommand(page, MAIN, 'echo "$FOO again"')).toEqual(['bar again'])
    await expect(page.locator('#svelte-notices')).toHaveAttribute('data-count', '4')
    expect(problems(messages)).toEqual([])
  })

  test('unmounting leaves nothing behind and mounting again gives a working terminal', async ({ page }) => {
    const messages = collectConsole(page)
    await page.goto('/svelte.html')
    await waitForPrompt(page, MAIN, SHELL)
    await waitForPrompt(page, SMALL, SHELL)
    await expect(page.locator('#svelte-toggle')).toHaveText('unmount the terminal')

    await page.locator('#svelte-toggle').click()
    await expect(page.locator('#svelte-gone')).toHaveText('the terminal is unmounted')
    await expect(page.locator(MAIN)).toHaveCount(0)
    await expect(page.locator('#svelte-toggle')).toHaveText('mount the terminal')
    await expect(page.locator(`${SMALL} .xterm`)).toHaveCount(1)
    expect(await runCommand(page, SMALL, 'echo still here')).toEqual(['still here'])

    await page.locator('#svelte-toggle').click()
    await expect(page.locator('#svelte-gone')).toHaveCount(0)
    await waitForPrompt(page, MAIN, SHELL)
    await expect(page.locator(`${MAIN} .xterm`)).toHaveCount(1)
    expect(await runCommand(page, MAIN, 'echo mounted again')).toEqual(['mounted again'])
    await page.locator('#svelte-run').click()
    expect(await waitForOutput(page, MAIN, `${SHELL}orbit status`, SHELL)).toEqual([
      'status: RUNNING',
      'region: eu-central',
      'version: 14',
    ])
    expect(problems(messages)).toEqual([])
  })

  test('speaks russian with the page', async ({ page }) => {
    await page.goto('/svelte.html?locale=ru')
    await expect(page).toHaveTitle('docsterm - компонент и action для Svelte')
    await expect(page.locator('#svelte-run')).toHaveText('запустить orbit status через handle')
    const screen = await waitForPrompt(page, MAIN, SHELL)
    expect(screen.rows.join(' ')).toContain('docsterm готов')
    await expect(page.locator('#svelte-last')).toHaveText(/^последнее уведомление: /)
  })
})
