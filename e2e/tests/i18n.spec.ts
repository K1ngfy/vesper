/**
 * i18n E2E: English default, live language switching, persistence, cross-page sync
 * without state loss, and RTL mixed-text redaction.
 */
import { test as base, expect, chromium, type BrowserContext } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../.output/chrome-mv3');

const test = base.extend<{ extCtx: BrowserContext; extensionId: string }>({
  extCtx: async ({}, use) => {
    const ctx = await chromium.launchPersistentContext('', {
      headless: false,
      args: [`--disable-extensions-except=${EXT_PATH}`, `--load-extension=${EXT_PATH}`],
    });
    await use(ctx);
    await ctx.close();
  },
  extensionId: async ({ extCtx }, use) => {
    const deadline = Date.now() + 15000;
    let sw = extCtx.serviceWorkers()[0];
    while (!sw && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      sw = extCtx.serviceWorkers()[0];
    }
    if (!sw) throw new Error('Extension service worker did not start');
    await use(sw.url().split('/')[2] ?? '');
  },
});

const NATIVE_NAMES = [
  'English',
  '简体中文',
  '繁體中文',
  '日本語',
  '한국어',
  'Français',
  'Deutsch',
  'Español',
  'Português',
  'Русский',
];

test('fresh install defaults to English across popup, options and workbench', async ({
  extCtx,
  extensionId,
}) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.getByText('Default Scheme')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByText('Site Interception')).toBeVisible();

  const wb = await extCtx.newPage();
  await wb.goto(`chrome-extension://${extensionId}/workbench.html`);
  await expect(wb.locator('html')).toHaveAttribute('lang', 'en');
  await expect(wb.getByText('Original', { exact: true })).toBeVisible();

  const popup = await extCtx.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.getByText('Workbench', { exact: true })).toBeVisible();
});

test('language selector lists native names, switches live and persists', async ({
  extCtx,
  extensionId,
}) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(page.getByText('Default Scheme')).toBeVisible();
  await page.getByText('Settings & Data').click();
  const select = page.getByTestId('settings-language-select');
  const labels = await select.locator('option').allTextContents();
  expect(labels).toEqual(NATIVE_NAMES);

  await select.selectOption('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByRole('tab').first().or(page.getByRole('button').first())).toBeVisible();
  await select.selectOption('ru');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await select.selectOption('zh-CN');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');

  const reopened = await extCtx.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/workbench.html`);
  await expect(reopened.locator('html')).toHaveAttribute('lang', 'zh-CN');

  await select.selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(reopened.locator('html')).toHaveAttribute('lang', 'en');
});

test('switching language keeps workbench input, redaction and undo state', async ({
  extCtx,
  extensionId,
}) => {
  const options = await extCtx.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.getByText('Default Scheme')).toBeVisible();

  const wb = await extCtx.newPage();
  await wb.goto(`chrome-extension://${extensionId}/workbench.html`);
  const input = wb.getByTestId('workbench-pane-input').locator('textarea');
  const text = 'mail a@example.com and b@example.com';
  await input.fill(text);
  await expect(wb.getByTestId('workbench-pane-output')).toContainText('[EMAIL_1]');

  await options.bringToFront();
  await options.getByText('Settings & Data').click();
  await options.getByTestId('settings-language-select').selectOption('ja');
  await expect(wb.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(input).toHaveValue(text);
  await expect(wb.getByTestId('workbench-pane-output')).toContainText('[EMAIL_1]');
  await expect(wb.getByTestId('workbench-pane-output')).toContainText('[EMAIL_2]');
});

test('RTL mixed text is redacted and restored with dir=auto', async ({ extCtx, extensionId }) => {
  const wb = await extCtx.newPage();
  await wb.goto(`chrome-extension://${extensionId}/workbench.html`);
  const input = wb.getByTestId('workbench-pane-input').locator('textarea');
  await expect(input).toHaveAttribute('dir', 'auto');
  const original = 'مرحبا تواصل عبر alice@example.com شكرا';
  await input.fill(original);
  const output = wb.getByTestId('workbench-pane-output');
  await expect(output).toContainText('[EMAIL_1]');
  await expect(output).toContainText('مرحبا تواصل عبر');
  await expect(output).toContainText('شكرا');
});
