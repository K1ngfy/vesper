import { test, expect, chromium } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('已打开的 Antigravity 页面在启用站点后立即拦截粘贴', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vesper-activation-'));
  try {
    await cp(resolve('.output/chrome-mv3'), dir, { recursive: true });
    const manifestPath = join(dir, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const origin = 'https://antigravity.google.com';
    // Grant the test installation its site permissions without a browser permission dialog.
    const editorOrigin = 'https://antigravity.static.usercontent.goog';
    manifest.host_permissions = ['*://*.google.com/*', editorOrigin + '/*'];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const ctx = await chromium.launchPersistentContext('', {
      headless: true,
      channel: 'chromium',
      args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    });
    try {
      const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
      const app = await ctx.newPage();
      await app.goto(new URL('/workbench.html', worker.url()).href);
      await app.evaluate(async () => {
        await chrome.runtime.sendMessage({ type: 'GET_SCHEMES' });
        await chrome.storage.local.set({ 'vesper:sites': [] });
        await chrome.runtime.sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
      });
      const page = await ctx.newPage();
      await ctx.route(origin + '/**', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<iframe src="' + editorOrigin + '/web/test/?iframe=true"></iframe>',
        }),
      );
      await ctx.route(editorOrigin + '/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<textarea></textarea>' }),
      );
      await page.goto(origin + '/r/test-instance');
      const editor = page.frameLocator('iframe');
      await app.evaluate(async () => {
        await chrome.storage.local.set({
          'vesper:sites': [
            {
              id: 'google',
              host: '*.google.com',
              enabled: true,
              schemeId: '',
              mode: 'preview',
            },
          ],
        });
        await chrome.runtime.sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
      });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await editor.locator('textarea').focus();
      await page.evaluate(() => navigator.clipboard.writeText('demo@example.com'));
      await page.keyboard.press('ControlOrMeta+V');
      await expect(editor.getByRole('dialog', { name: 'Paste Preview' })).toBeVisible();
      await expect(editor.locator('textarea')).toHaveValue('');
      // Accessibility exposes the closed shadow preview to keyboard users.
      const cdp = await ctx.newCDPSession(
        page.frames().find((f) => f.url().startsWith(editorOrigin))!,
      );
      const checked = async () => {
        const { nodes } = await cdp.send('Accessibility.getFullAXTree');
        const choices = nodes.filter((node) => node.role?.value === 'checkbox');
        return choices.map(
          (choice) => choice.properties?.find((p) => p.name === 'checked')?.value.value,
        );
      };
      await expect.poll(checked).toEqual(['true']);
      await editor.getByRole('button', { name: 'Cancel' }).focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Space');
      await expect.poll(checked).toEqual(['false']);
      await page.keyboard.press('Space');
      await expect.poll(checked).toEqual(['true']);
      await editor.getByRole('button', { name: 'Paste Redacted' }).click();
      await expect(editor.locator('textarea')).toHaveValue('[EMAIL_1]');

      await page.reload();
      await editor.locator('textarea').focus();
      await page.keyboard.press('ControlOrMeta+V');
      await expect(editor.getByRole('dialog', { name: 'Paste Preview' })).toBeVisible();

      // An unrelated parent embedding the same editor must not inherit the remote site's policy.
      await ctx.route('https://other.google.com/**', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<iframe src="' + editorOrigin + '/web/test/"></iframe>',
        }),
      );
      await page.goto('https://other.google.com/');
      await editor.locator('textarea').focus();
      await page.keyboard.press('ControlOrMeta+V');
      await expect(editor.locator('textarea')).toHaveValue('demo@example.com');
    } finally {
      await ctx.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
