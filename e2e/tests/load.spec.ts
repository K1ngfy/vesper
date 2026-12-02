/**
 * 扩展加载级 E2E：以 persistent context 加载 .output/chrome-mv3，
 * 验证 SW 启动、Popup/工作台渲染、fixture 端到端脱敏、种子数据就绪。
 *
 * 注意事项（实测踩坑记录）：
 * - 品牌 Chrome 137+ 屏蔽 --load-extension，须用 Playwright 自带 Chromium；
 * - 扩展加载必须用 launchPersistentContext（worker 级 fixture 自管，不走默认 page fixture）；
 * - 扩展后台 SW 的 serviceworker 事件不保证触发，用轮询发现。
 */
import { test as base, expect, chromium, type BrowserContext } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../.output/chrome-mv3');

const test = base.extend<{ extensionId: string }, { extCtx: BrowserContext }>({
  extCtx: [
    async ({}, use) => {
      const ctx = await chromium.launchPersistentContext('', {
        headless: false,
        args: [`--disable-extensions-except=${EXT_PATH}`, `--load-extension=${EXT_PATH}`],
      });
      await use(ctx);
      await ctx.close();
    },
    { scope: 'worker' },
  ],
  extensionId: async ({ extCtx }, use) => {
    const deadline = Date.now() + 15000;
    let sw = extCtx.serviceWorkers()[0];
    while (!sw && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300));
      sw = extCtx.serviceWorkers()[0];
    }
    if (!sw) throw new Error('扩展后台 SW 未启动（检查扩展是否成功加载）');
    await use(sw.url().split('/')[2] ?? '');
  },
});

test('扩展加载后 SW 启动、Popup 渲染品牌页', async ({ extCtx, extensionId }) => {
  expect(extensionId).toBeTruthy();
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByText('VESPER')).toBeVisible();
  await expect(page.getByText('粘贴之前，先过一遍暮星。')).toBeVisible();
});

test('工作台页渲染双栏布局', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);
  await expect(page.getByText('原文')).toBeVisible();
  await expect(page.getByText('脱敏结果')).toBeVisible();
});

test('核心场景：工作台输入 fixture 文本得到脱敏结果', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);
  const textarea = page.locator('textarea').first();
  await textarea.fill('联系张三（zhangsan@acme-tech.com，13812345678）');

  // 防抖 150ms 后结果区出现占位符
  const output = page.getByTestId('workbench-pane-output').locator('.vesper-scroll-text');
  await expect(output.getByText('[EMAIL_1]')).toBeVisible({ timeout: 5000 });
  await expect(output.getByText('[PHONE_1]')).toBeVisible();
});

test('种子数据就绪：默认方案与预置站点已写入', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  // 方案下拉应有"默认方案"选项
  await expect(page.locator('option', { hasText: '默认方案' })).toHaveCount(1);
});

test('还原模式：脱敏产物的占位符可还原回原文', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);
  const textarea = page.locator('textarea').first();
  const result = page.locator('div.whitespace-pre-wrap').first();

  // 1) 脱敏模式：输入带邮箱文本，等待占位符出现在结果区
  await textarea.fill('联系 zhangsan@acme.com 或 zhangsan@acme.com');
  await expect(result).toContainText('[EMAIL_1]', { timeout: 5000 });
  const desens = (await result.innerText()).trim();

  // 2) 切到还原模式，把脱敏产物粘进还原框
  await page.getByRole('button', { name: '还原模式' }).click();
  await page.locator('textarea').first().fill(desens);

  // 3) 还原输出区应包含原文邮箱（同值一致 → 同一占位符还原为同一原值）
  await expect(result).toContainText('zhangsan@acme.com', { timeout: 3000 });
});

test('已打开的工作台跟随后续脱敏更新还原映射', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);
  const record = (mapping: Record<string, string>) =>
    page.evaluate(
      (mapping) =>
        chrome.runtime.sendMessage({ type: 'RECORD_MAPPING', schemeId: 'test', mapping }),
      mapping,
    );
  await page.getByRole('button', { name: '还原模式' }).click();
  await page.locator('textarea').fill('回复 [EMAIL_1]');
  const result = page.locator('div.whitespace-pre-wrap');

  await record({ '[EMAIL_1]': 'first@example.com' });
  await expect(result).toContainText('回复 first@example.com');
  await record({ '[EMAIL_1]': 'second@example.com' });
  await expect(result).toContainText('回复 second@example.com');
  await record({});
  await expect(page.getByText('暂无可还原的映射')).toBeVisible();
  await expect(result).toContainText('回复 [EMAIL_1]');
});

test('侧边栏采用上下布局，工作台采用左右布局，且脱敏/还原高亮分别为淡蓝色与淡红色', async ({
  extCtx,
  extensionId,
}) => {
  // 1) 工作台：左右布局 + 淡蓝（脱敏）/ 淡红（还原）高亮
  const wbPage = await extCtx.newPage();
  await wbPage.setViewportSize({ width: 1000, height: 700 });
  await wbPage.goto(`chrome-extension://${extensionId}/workbench.html`);

  const wbInBox = (await wbPage.getByTestId('workbench-pane-input').boundingBox())!;
  const wbOutBox = (await wbPage.getByTestId('workbench-pane-output').boundingBox())!;
  expect(wbOutBox.x).toBeGreaterThan(wbInBox.x + wbInBox.width - 4);
  expect(Math.abs(wbInBox.y - wbOutBox.y)).toBeLessThan(4);
  const wbSwitch = (await wbPage.getByTestId('workbench-mode-switch').boundingBox())!;
  expect(wbSwitch.x).toBeGreaterThanOrEqual(wbInBox.x + wbInBox.width - 1);
  expect(wbSwitch.x + wbSwitch.width).toBeLessThanOrEqual(wbOutBox.x + 1);

  await wbPage.locator('textarea').first().fill('邮箱 zhangsan@acme.com 测试');
  const safeMark = wbPage.locator('mark.vesper-mark-safe').first();
  await expect(safeMark).toBeVisible({ timeout: 5000 });
  const safeBg = await safeMark.evaluate((el) => getComputedStyle(el).backgroundColor);
  // #eff6ff -> rgb(239, 246, 255)（蓝通道显著高于红通道）
  expect(safeBg).toBe('rgb(239, 246, 255)');

  // 2) 侧边栏：上下布局 + 还原模式淡红色高亮
  const spPage = await extCtx.newPage();
  await spPage.setViewportSize({ width: 380, height: 760 });
  await spPage.goto(`chrome-extension://${extensionId}/sidepanel.html`);

  const spInBox = (await spPage.getByTestId('workbench-pane-input').boundingBox())!;
  const spOutBox = (await spPage.getByTestId('workbench-pane-output').boundingBox())!;
  expect(Math.abs(spInBox.x - spOutBox.x)).toBeLessThan(4);
  expect(spOutBox.y).toBeGreaterThan(spInBox.y + spInBox.height - 4);
  const spSwitch = (await spPage.getByTestId('workbench-mode-switch').boundingBox())!;
  expect(spSwitch.y).toBeGreaterThanOrEqual(spInBox.y + spInBox.height - 1);
  expect(spSwitch.y + spSwitch.height).toBeLessThanOrEqual(spOutBox.y + 1);

  // 切到还原模式验证仍为上下布局且高亮为淡红色
  await spPage.getByRole('button', { name: '还原模式' }).click();
  const spResInBox = (await spPage.getByTestId('workbench-pane-input').boundingBox())!;
  const spResOutBox = (await spPage.getByTestId('workbench-pane-output').boundingBox())!;
  expect(Math.abs(spResInBox.x - spResOutBox.x)).toBeLessThan(4);
  expect(spResOutBox.y).toBeGreaterThan(spResInBox.y + spResInBox.height - 4);

  await spPage.locator('textarea').first().fill('回复 [EMAIL_1]');
  const restoreMark = spPage.locator('mark.vesper-mark-restore').first();
  await expect(restoreMark).toBeVisible({ timeout: 3000 });
  await expect(restoreMark).toHaveText('zhangsan@acme.com');
  const restoreBg = await restoreMark.evaluate((el) => getComputedStyle(el).backgroundColor);
  // #fef2f2 -> rgb(254, 242, 242)（红通道显著高于蓝通道）
  expect(restoreBg).toBe('rgb(254, 242, 242)');
  await wbPage.close();
  await spPage.close();
});

test('Popup 点击「侧边栏」在同步用户手势内打开原生侧边栏，且兼容 Arc 挂起/幽灵视图兜底', async ({
  extCtx,
  extensionId,
}) => {
  const sw = extCtx.serviceWorkers()[0]!;

  // 1) Chrome 原生路径：同步手势栈帧内直接调用 sidePanel.open，且可见探活通过后不误弹独立窗口
  const popup1 = await extCtx.newPage();
  await popup1.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup1.getByRole('button', { name: '侧边栏' })).toBeVisible();
  await popup1.waitForTimeout(100);
  await popup1.evaluate(() => {
    const orig = chrome.sidePanel.open.bind(chrome.sidePanel);
    chrome.sidePanel.open = (opts) => {
      if (!navigator.userActivation.isActive) {
        return Promise.reject(new Error('lost user gesture'));
      }
      return orig(opts);
    };
  });
  await popup1.getByRole('button', { name: '侧边栏' }).click();
  await expect
    .poll(async () => {
      const contexts = await sw.evaluate(() =>
        chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }),
      );
      return contexts.length;
    })
    .toBeGreaterThan(0);

  // 2) Arc 识别零延迟路径：当检测到 Arc 标记（--arc-palette-* / vesper:isArc）时，直接拉起独立侧边栏窗口
  await sw.evaluate(() => chrome.storage.local.set({ 'vesper:isArc': true }));
  const popup2 = await extCtx.newPage();
  await popup2.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup2.waitForTimeout(100);
  const arcWindowPromise = extCtx.waitForEvent('page', (p) =>
    p.url().includes('/sidepanel.html?mode=window'),
  );
  await popup2.getByRole('button', { name: '侧边栏' }).click();
  const arcSideWindow = await arcWindowPromise;
  await expect(arcSideWindow.getByText('原文')).toBeVisible();
  await arcSideWindow.close();
  await sw.evaluate(() => chrome.storage.local.remove('vesper:isArc'));

  // 3) 首次未知环境 sidePanel.open 挂起不响应路径：350ms 超时解锁并由后台兜底拉起独立窗口
  // 先禁用原生 sidePanel 以模拟无原生侧边栏视图响应
  await sw.evaluate(() => chrome.sidePanel.setOptions({ enabled: false }));
  const popup3 = await extCtx.newPage();
  await popup3.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup3.waitForTimeout(100);
  await popup3.evaluate(() => {
    // 模拟 Arc 中永不 resolve 的挂起 Promise
    chrome.sidePanel.open = () => new Promise<void>(() => {});
  });
  const hungFallbackPromise = extCtx.waitForEvent('page', (p) =>
    p.url().includes('/sidepanel.html?mode=window'),
  );
  await popup3.getByRole('button', { name: '侧边栏' }).click();
  const hungFallbackPage = await hungFallbackPromise;
  await expect(hungFallbackPage.getByText('原文')).toBeVisible();
  await hungFallbackPage.close();
  await sw.evaluate(() =>
    Promise.all([
      chrome.sidePanel.setOptions({ path: 'sidepanel.html', enabled: true }),
      chrome.storage.session.remove(['vesper:nativeSidePanelBroken', 'vesper:fallbackWindowId']),
    ]),
  );
});

test('工作台按实例撤销，高亮、规则标签与剪贴板保持一致', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);
  await extCtx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const input = page.locator('textarea');
  const result = page.locator('div.vesper-scroll-text');
  await input.fill('前 a@example.com 中 a@example.com 后');
  const marks = result.locator('mark.vesper-mark-safe');
  await expect(marks).toHaveCount(2);
  await marks.first().click();
  await expect(marks).toHaveCount(1);
  await expect(result).toContainText('前 a@example.com 中 [EMAIL_1] 后');
  await page.getByRole('button', { name: '复制结果' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '前 a@example.com 中 [EMAIL_1] 后',
  );
  const tag = page.locator('.review-tag').first();
  await tag.click();
  await expect(marks).toHaveCount(0);
  await tag.click();
  await expect(marks).toHaveCount(1);
  await result.locator('mark.vesper-mark-excluded').click();
  await expect(marks).toHaveCount(2);
  await page.close();
});

test('工作台移除命中清单，顶部规则标签栏横跨全宽且左侧 Gutter 红色标记精确对齐并随撤销更新', async ({
  extCtx,
  extensionId,
}) => {
  const page = await extCtx.newPage();
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);

  const input = page.locator('textarea');
  const outputPane = page.getByTestId('workbench-pane-output');
  const result = outputPane.locator('div.vesper-scroll-text');
  const gutter = page.getByTestId('workbench-redaction-gutter');
  const markers = gutter.getByTestId('gutter-marker');

  // 第 1 行无脱敏，第 2 行双命中（邮箱 + 手机号），第 3 行无脱敏，第 4 行单命中（IPv4）
  await input.fill(
    [
      '第一行普通文本没有敏感信息',
      '第二行包含 a@example.com 以及 13812345678 两处',
      '第三行依然是普通说明文本',
      '第四行服务器地址 10.20.30.40',
    ].join('\n'),
  );

  // 1) 不存在独立「命中清单」区域，顶部规则栏横跨整个内容区
  await expect(page.getByText('命中清单')).toHaveCount(0);
  const ruleBar = page.getByTestId('workbench-rule-bar');
  await expect(ruleBar).toBeVisible({ timeout: 5000 });
  const barBox = (await ruleBar.boundingBox())!;
  const splitBox = (await page.getByTestId('workbench-split').boundingBox())!;
  expect(Math.abs(barBox.x - splitBox.x)).toBeLessThan(2);
  expect(Math.abs(barBox.width - splitBox.width)).toBeLessThan(2);
  // 单行紧凑高度，不挤占编辑空间
  expect(barBox.height).toBeLessThan(48);

  // 三个命中的规则标签均显示完整规则名称（非纯数字）
  const tags = ruleBar.locator('.review-tag');
  await expect(tags).toHaveCount(3);
  await expect(ruleBar).toContainText('邮箱');
  await expect(ruleBar).toContainText('手机号');
  await expect(ruleBar).toContainText('IPv4');

  // 2) 左侧 Gutter 仅在发生脱敏的 2 行（第 2 行和第 4 行）显示红色标记，且与对应文本行垂直精确对齐
  await expect(markers).toHaveCount(2);
  const markerBg = await markers.first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(markerBg).toBe('rgb(239, 68, 68)');

  const emailMarkBox = (await result.locator('mark', { hasText: '[EMAIL_1]' }).boundingBox())!;
  const ipMarkBox = (await result.locator('mark', { hasText: '[IP_1]' }).boundingBox())!;
  const firstMarkerBox = (await markers.nth(0).boundingBox())!;
  const secondMarkerBox = (await markers.nth(1).boundingBox())!;
  const centerY = (box: { y: number; height: number }) => box.y + box.height / 2;
  expect(Math.abs(centerY(firstMarkerBox) - centerY(emailMarkBox))).toBeLessThan(4);
  expect(Math.abs(centerY(secondMarkerBox) - centerY(ipMarkBox))).toBeLessThan(4);

  // 3) 单条撤销：第 2 行撤销邮箱后仍有手机号，因此第 2 行标记保留；再撤销手机号后第 2 行标记消失
  await result.locator('mark', { hasText: '[EMAIL_1]' }).click();
  await expect(markers).toHaveCount(2);
  await result.locator('mark', { hasText: '[PHONE_1]' }).click();
  await expect(markers).toHaveCount(1);
  const remainingBox = (await markers.first().boundingBox())!;
  expect(Math.abs(centerY(remainingBox) - centerY(ipMarkBox))).toBeLessThan(4);

  // 4) 按规则标签取消 IPv4 脱敏：全部脱敏撤销，Gutter 标记清空；再次点击标签恢复
  const ipTag = ruleBar.locator('.review-tag', { hasText: 'IPv4' });
  await ipTag.click();
  await expect(markers).toHaveCount(0);
  await ipTag.click();
  await expect(markers).toHaveCount(1);

  // 5) 长文本超 500 条命中（超过 HIGHLIGHT_LIMIT）及窄屏换行后，Gutter 标记仍实时更新并与目标行对齐
  const longLines = Array.from({ length: 1120 }, (_, i) =>
    i % 2 === 0 ? `第${i}行 ${'x'.repeat(24)} user${i}@example.com` : `第${i}行普通内容`,
  );
  await input.fill(longLines.join('\n'));
  // 560 个偶数行均有命中（超过 500 高亮上限的部分同样有 Gutter 标记）
  await expect.poll(() => markers.count(), { timeout: 5000 }).toBeGreaterThanOrEqual(560);

  // 缩窄视口触发文本折行，Gutter 标记自动重算并保持与底部内容同步滚动
  await page.setViewportSize({ width: 640, height: 700 });
  const scrollContainer = outputPane.locator('.overflow-auto').first();
  await scrollContainer.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(async () => {
      const containerBox = (await scrollContainer.boundingBox())!;
      const lastMarkerBox = (await markers.last().boundingBox())!;
      return (
        lastMarkerBox.y >= containerBox.y - 4 &&
        lastMarkerBox.y <= containerBox.y + containerBox.height
      );
    })
    .toBe(true);

  await page.close();
});

test('侧边栏按文本位置双向滚动，布局变窄后仍对齐', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.setViewportSize({ width: 380, height: 660 });
  await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  const input = page.locator('textarea');
  const output = page.locator('div.vesper-scroll-text');
  const text = Array.from(
    { length: 170 },
    (_, i) => `${String(i).padStart(3, '0')} ${'a'.repeat(32)}@${'b'.repeat(30)}.com`,
  ).join('\n');
  await input.fill(text);
  const mark = output.locator('mark').nth(77);
  await expect(mark).toHaveText('[EMAIL_1]');
  const markerTop = () =>
    mark.evaluate(
      (el) =>
        el.getBoundingClientRect().top - el.closest('.overflow-auto')!.getBoundingClientRect().top,
    );
  const lineHeight = () =>
    input.evaluate((el, lines) => {
      const style = getComputedStyle(el);
      return (
        (el.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / lines
      );
    }, 170);
  const wideLineHeight = await lineHeight();
  expect(wideLineHeight).toBeGreaterThan(20);
  await input.evaluate((el, top) => {
    el.scrollTop = top;
  }, 77 * wideLineHeight);
  await expect.poll(markerTop).toBeLessThan(60);
  await expect.poll(markerTop).toBeGreaterThan(-30);

  await page.setViewportSize({ width: 270, height: 660 });
  const narrowLineHeight = await lineHeight();
  expect(narrowLineHeight).toBeGreaterThanOrEqual(wideLineHeight);
  const target = output.locator('mark').nth(115);
  await target.evaluate((el) => {
    const pane = el.closest<HTMLElement>('.overflow-auto')!;
    pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
  });
  await expect
    .poll(() => input.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(115 * narrowLineHeight - 80);
  await expect
    .poll(() => input.evaluate((el) => el.scrollTop))
    .toBeLessThan(115 * narrowLineHeight + 80);
  await page.close();
});

test('扩展引擎通过多段消息回传全部长命中', async ({ extCtx, extensionId }) => {
  const page = await extCtx.newPage();
  await page.goto(`chrome-extension://${extensionId}/workbench.html`);
  const sample = '秘密'.repeat(200);
  const input = (sample + '\n').repeat(1500);
  const result = await page.evaluate(
    async ({ sample, input }) => {
      await chrome.runtime.sendMessage({ type: 'ENSURE_ENGINE' });
      const port = chrome.runtime.connect({ name: 'vesper-engine' });
      return await new Promise<{ chunks: number; count: number; last: string; tail: string }>(
        (resolve, reject) => {
          const chunks: string[] = [];
          port.onDisconnect.addListener(() => reject(new Error('engine disconnected')));
          port.onMessage.addListener(({ chunk, done }) => {
            chunks.push(chunk);
            if (!done) return;
            const { output, hits } = JSON.parse(chunks.join(''));
            resolve({
              chunks: chunks.length,
              count: hits.length,
              last: hits.at(-1).original,
              tail: output.slice(-8),
            });
            port.disconnect();
          });
          port.postMessage({
            text: input,
            mode: 'preview',
            scheme: {
              enabled: true,
              rules: [
                {
                  id: 'long',
                  name: 'long',
                  enabled: true,
                  type: 'keyword',
                  pattern: sample,
                  mode: 'fixed',
                  replacement: '[X]',
                },
              ],
            },
          });
        },
      );
    },
    { sample, input },
  );
  expect(result).toEqual({
    chunks: expect.any(Number),
    count: 1500,
    last: sample,
    tail: '[X]\n[X]\n',
  });
  expect(result.chunks).toBeGreaterThan(1);
  await page.close();
});

test('真实页面的稳定令牌在同一文档复用，按范围手动还原并可轮换清除', async () => {
  const { cp, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(resolve(tmpdir(), 'vesper-tokenization-'));
  const origin = 'https://token.test';
  try {
    await cp(EXT_PATH, dir, { recursive: true });
    const manifestPath = resolve(dir, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.host_permissions = ['*://*.token.test/*'];
    await writeFile(manifestPath, JSON.stringify(manifest));
    const ctx = await chromium.launchPersistentContext('', {
      headless: false,
      args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
    });
    try {
      const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
      const app = await ctx.newPage();
      await app.goto(new URL('/workbench.html', worker.url()).href);
      await app.evaluate(async () => {
        const scheme = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_SCHEME' });
        const stored = await chrome.storage.local.get('vesper:settings');
        await chrome.storage.local.set({
          'vesper:schemes': [
            {
              ...scheme,
              rules: scheme.rules
                .filter((rule: { pattern: string }) => rule.pattern === 'email')
                .map((rule: object) => ({ ...rule, enabled: true, mode: 'stable' })),
            },
          ],
          'vesper:sites': [
            {
              id: 'token-test',
              host: 'token.test',
              enabled: true,
              mode: 'auto',
              schemeId: scheme.id,
            },
          ],
          'vesper:settings': {
            ...(stored['vesper:settings'] as object),
            autoCheckUpdate: false,
            persistMappings: true,
          },
        });
        await chrome.runtime.sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
      });
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      await ctx.route(origin + '/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<textarea></textarea>' }),
      );
      const page = await ctx.newPage();
      await page.goto(origin + '/');
      const original = 'sample@example.com';
      const pattern = /\{\{VSP_EMAIL_[0-9a-f]{32}\}\}/;
      const paste = async (text: string) => {
        const field = page.locator('textarea');
        await field.fill('');
        await page.evaluate((value) => navigator.clipboard.writeText(value), text);
        await page.keyboard.press('ControlOrMeta+V');
        await expect(field).toHaveValue(pattern);
        return (await field.inputValue()).match(pattern)![0];
      };
      const initial = await paste(original);
      // Large paste goes through the actual extension offscreen Worker.
      expect(await paste('x'.repeat(16_000) + '\n' + original)).toBe(initial);
      await page.reload();
      await page.bringToFront();
      const current = await paste(original);
      expect(current).not.toBe(initial);

      await app.evaluate(() => chrome.runtime.sendMessage({ type: 'OPEN_WORKBENCH' }));
      await app.getByRole('button', { name: '还原模式' }).click();
      const selection = app.getByLabel('还原范围');
      await selection.selectOption('current');
      await app.locator('textarea').fill(initial + ' ' + current);
      const restore = app.getByRole('button', { name: '按范围还原' });
      const output = app.getByTestId('workbench-pane-output').locator('.vesper-scroll-text');
      await restore.click();
      await expect(output).toContainText(initial + ' ' + original);
      await expect(app.getByText('1 个令牌未匹配', { exact: false })).toBeVisible();
      const local = await app.evaluate(() => chrome.storage.local.get());
      expect(JSON.stringify(local)).not.toContain(original);
      expect(JSON.stringify(local)).not.toContain(current);
      await expect(page.locator('textarea')).toHaveValue(current);

      await app.getByRole('button', { name: '新建还原范围' }).click();
      await expect(selection.locator('optgroup option')).toHaveCount(3);
      await restore.click();
      await expect(output).toContainText(initial + ' ' + current);
      await app.getByRole('button', { name: '清除选中范围' }).click();
      await expect(app.getByText('此范围已过期、被清除或被回收。').last()).toBeVisible();

      const historicalIds = await selection
        .locator('optgroup option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
      await selection.selectOption(historicalIds.at(-1)!);
      await restore.click();
      await expect(output).toContainText(original + ' ' + current);

      await app.getByRole('button', { name: '新建还原范围' }).click();
      await expect(selection).toHaveValue('own');
      await app.getByRole('button', { name: '脱敏模式' }).click();
      await app.locator('textarea').fill(original);
      await expect(output).toContainText(pattern);
      const ownToken = (await output.innerText()).match(pattern)![0];
      expect(ownToken).not.toBe(current);

      await app.getByRole('button', { name: '还原模式' }).click();
      await app.locator('textarea').fill(ownToken);
      await restore.click();
      await expect(output).toContainText(ownToken);

      await app.getByRole('button', { name: '脱敏模式' }).click();
      await expect(output).toContainText(pattern);
      const copiedToken = (await output.innerText()).match(pattern)![0];
      await app.getByRole('button', { name: '复制结果' }).click();
      await expect(app.getByText('已复制', { exact: true })).toBeVisible();
      await app.getByRole('button', { name: '还原模式' }).click();
      await app.locator('textarea').fill(copiedToken);
      await restore.click();
      await expect(output).toContainText(original);

      const sidebar = await ctx.newPage();
      await sidebar.goto(new URL('/sidepanel.html', worker.url()).href);
      await sidebar.locator('textarea').fill(original);
      const sidebarOutput = sidebar.getByTestId('workbench-pane-output');
      await expect(sidebarOutput).toContainText(pattern);
      expect((await sidebarOutput.innerText()).match(pattern)![0]).not.toBe(copiedToken);
    } finally {
      await ctx.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
