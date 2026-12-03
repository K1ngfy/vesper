/**
 * Background Service Worker（VESPEER.md 第 6/7 节）。
 *
 * 职责：种子数据、快捷键、右键菜单、消息路由、站点 content script 动态注册。
 * MV3 注意：SW 随时被回收，禁止在全局变量里存状态；一切状态落 chrome.storage。
 *
 * 动态注册说明（文档 D5 最小权限）：content script 不进 manifest 的静态
 * content_scripts，而是按"已启用且已授权"的站点用 chrome.scripting 运行时注册。
 * 站点停用或权限被收回时同步注销。
 */
import {
  ANTIGRAVITY_ORIGIN,
  ANTIGRAVITY_EDITOR,
  ANTIGRAVITY_EDITOR_MATCH,
  ANTIGRAVITY_EDITOR_PERMISSION,
} from '@/src/core/antigravity';
import {
  ensureSeeded,
  findSiteByUrl,
  getActiveScheme,
  getDailyCount,
  getLatestMapping,
  getSchemes,
  getSettings,
  getSites,
  getUpdateState,
  hostMatches,
  hostToOrigins,
  incrementDailyCount,
  pushMapping,
  recordStats,
  saveUpdateState,
  SETTINGS_KEY,
  stableVault,
  UPDATE_STATE_KEY,
  updateSettings,
  urlToHost,
} from '@/src/storage';
import { getTranslator, resolveLocale, type LocaleCode } from '@/src/i18n';
import type { PendingRestore, SiteStateResponse, VaultMessage } from '@/src/messages';
import type { ScopeOwner } from '@/src/storage/stable-vault';
import { hasStableRules, stableMarkerCandidates, tokenKind } from '@/src/core/tokenization';
import { genId } from '@/src/core/presets';
import { resolveRuleStatsKey } from '@/src/core/stats';
import { restore } from '@/src/core/restore';
import {
  buildUpdateReadyState,
  hasAvailableUpdate,
  isUpdateReadyToReload,
  resolveStoreUpdateCheck,
  type UpdateCheckStatus,
  type UpdateState,
} from '@/src/core/update';
import { VESPER_LOGO_PATHS, VESPER_LOGO_VIEWBOX } from '@/src/brand';

const LEGACY_UPDATE_ALARM_NAME = 'vesper-check-update';
let checkingUpdate: Promise<UpdateState> | undefined;

async function clearLegacyUpdateAlarm(): Promise<void> {
  await chrome.alarms?.clear(LEGACY_UPDATE_ALARM_NAME).catch(() => {});
}

async function getStoredLocale(): Promise<LocaleCode> {
  const settings = await getSettings();
  return resolveLocale(settings?.locale);
}

async function syncUpdateBadge(state?: UpdateState): Promise<void> {
  const currentVersion = chrome.runtime.getManifest().version;
  const [storedState, locale] = await Promise.all([
    state ? Promise.resolve(state) : getUpdateState(),
    getStoredLocale(),
  ]);
  let resolved = storedState;
  const available =
    hasAvailableUpdate(currentVersion, resolved) && Boolean(resolved?.latestVersion);
  if (!available && resolved?.latestVersion) {
    resolved = { checkedAt: resolved.checkedAt || Date.now(), status: 'no_update' };
    await saveUpdateState(resolved).catch(() => {});
  }
  if (!chrome.action) return;
  const { m, text } = getTranslator(locale);
  try {
    await chrome.action.setBadgeText({ text: available ? '1' : '' });
    if (available) {
      const ready = isUpdateReadyToReload(currentVersion, resolved);
      await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
      await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
      await chrome.action.setTitle({
        title: ready
          ? text('background.badgeUpdateReady', { version: resolved!.latestVersion! })
          : text('background.badgeUpdateDownloading', { version: resolved!.latestVersion! }),
      });
    } else {
      await chrome.action.setTitle({ title: m.background.badgeTitleDefault });
    }
  } catch {
    // 部分测试环境或受限上下文下 action badge API 可能不可用
  }
}

async function requestStoreUpdateCheck(): Promise<{ status: UpdateCheckStatus; version?: string }> {
  if (typeof chrome.runtime.requestUpdateCheck !== 'function') {
    return { status: 'unsupported' };
  }
  try {
    const res = await new Promise<{
      status: string;
      details?: { version?: string };
    }>((resolve) => {
      chrome.runtime.requestUpdateCheck((status, details) => {
        if (chrome.runtime.lastError) {
          resolve({ status: 'no_update' });
          return;
        }
        resolve({ status, details });
      });
    });
    const status =
      res.status === 'update_available' || res.status === 'no_update' || res.status === 'throttled'
        ? res.status
        : 'unsupported';
    return { status, version: res.details?.version };
  } catch {
    return { status: 'unsupported' };
  }
}

async function doCheckForUpdates(): Promise<UpdateState> {
  const previous = await getUpdateState();
  const currentVersion = chrome.runtime.getManifest().version;
  const result = await requestStoreUpdateCheck();
  const next = resolveStoreUpdateCheck(
    currentVersion,
    result.status,
    result.version,
    previous,
    Date.now(),
  );
  await saveUpdateState(next);
  await syncUpdateBadge(next);
  return next;
}

async function checkForUpdates(): Promise<UpdateState> {
  return (checkingUpdate ??= doCheckForUpdates().finally(() => {
    checkingUpdate = undefined;
  }));
}

const ENGINE_PAGE = '/engine.html';
let openingEngine: Promise<void> | undefined;

function ensureEnginePage(): Promise<void> {
  return (openingEngine ??= (async () => {
    const url = chrome.runtime.getURL(ENGINE_PAGE);
    const open =
      typeof chrome.runtime.getContexts === 'function'
        ? (
            await chrome.runtime.getContexts({
              contextTypes: ['OFFSCREEN_DOCUMENT'],
              documentUrls: [url],
            })
          ).length > 0
        : (
            await (
              self as unknown as { clients: { matchAll(): Promise<{ url: string }[]> } }
            ).clients.matchAll()
          ).some((client) => client.url === url);
    if (!open) {
      await chrome.offscreen.createDocument({
        url: ENGINE_PAGE,
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: 'Run local redaction in a worker independent of the website CSP.',
      });
    }
  })().finally(() => {
    openingEngine = undefined;
  }));
}

/** 打开工作台页（优先复用已有工作台标签页，避免重复堆积多个标签） */
async function openWorkbench(source?: ScopeOwner | null): Promise<void> {
  const page = source === undefined ? await activePage().catch(() => undefined) : source;
  if (page) await chrome.storage.session.set({ [WORKBENCH_SOURCE]: page });
  else await chrome.storage.session.remove(WORKBENCH_SOURCE);
  const url = chrome.runtime.getURL('/workbench.html');
  try {
    const existing = await chrome.tabs.query({ url });
    const tab = existing.find((t) => t.id != null);
    if (tab?.id != null) {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId != null) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      return;
    }
  } catch {
    // 降级新建标签页
  }
  await chrome.tabs.create({ url });
}

const SIDEBAR_FALLBACK_WIDTH = 420;
const SIDEBAR_FALLBACK_HEIGHT = 760;
const FALLBACK_WINDOW_KEY = 'vesper:fallbackWindowId';
const NATIVE_SIDEPANEL_BROKEN_KEY = 'vesper:nativeSidePanelBroken';
const IS_ARC_KEY = 'vesper:isArc';
let openingFallback: Promise<void> | undefined;

async function isNativeSidePanelBypassed(): Promise<boolean> {
  const [localData, sessionData] = await Promise.all([
    chrome.storage.local.get(IS_ARC_KEY).catch(() => ({}) as Record<string, unknown>),
    chrome.storage.session
      .get(NATIVE_SIDEPANEL_BROKEN_KEY)
      .catch(() => ({}) as Record<string, unknown>),
  ]);
  return Boolean(localData[IS_ARC_KEY] || sessionData[NATIVE_SIDEPANEL_BROKEN_KEY]);
}

/**
 * 侧边栏独立窗口兜底（用于 Arc 等不支持原生 sidePanel 或创建无界面幽灵 SIDE_PANEL 的浏览器）。
 * 使用 ?mode=window 区分原生宿主，贴靠当前浏览器窗口右侧边缘打开紧凑型 popup 窗口。
 */
function openSidePanelFallbackWindow(preferredWindowId?: number): Promise<void> {
  return (openingFallback ??= (async () => {
    const url = `${chrome.runtime.getURL('/sidepanel.html')}?mode=window`;
    const sourceWindow =
      preferredWindowId ?? (await chrome.windows.getLastFocused().catch(() => null))?.id;
    if (sourceWindow != null)
      await chrome.storage.session.set({ [SIDEPANEL_SOURCE]: sourceWindow });

    // 优先聚焦已打开且真实存活的独立侧边栏窗口（不盲目用 tabs.query 以免误中幽灵视图）
    const sessionObj = await chrome.storage.session
      .get(FALLBACK_WINDOW_KEY)
      .catch(() => ({}) as Record<string, unknown>);
    const savedWinId = sessionObj[FALLBACK_WINDOW_KEY];
    if (typeof savedWinId === 'number') {
      const existingWin = await chrome.windows
        .get(savedWinId, { populate: true })
        .catch(() => null);
      if (existingWin?.id != null && (existingWin.tabs?.length ?? 0) > 0) {
        await chrome.windows
          .update(existingWin.id, {
            focused: true,
            ...(existingWin.state === 'minimized' ? { state: 'normal' } : {}),
          })
          .catch(() => {});
        return;
      }
      await chrome.storage.session.remove(FALLBACK_WINDOW_KEY).catch(() => {});
    }

    let bounds: { left?: number; top?: number; height: number } = {
      height: SIDEBAR_FALLBACK_HEIGHT,
    };
    try {
      const refWin =
        preferredWindowId != null
          ? await chrome.windows.get(preferredWindowId)
          : await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      if (refWin && refWin.state !== 'fullscreen' && refWin.state !== 'minimized') {
        const winWidth = Math.round(refWin.width ?? 1200);
        const winHeight = Math.max(480, Math.round(refWin.height ?? SIDEBAR_FALLBACK_HEIGHT));
        const winLeft = Math.round(refWin.left ?? 0);
        const winTop = Math.round(refWin.top ?? 40);
        bounds = {
          left: winLeft + Math.max(0, winWidth - SIDEBAR_FALLBACK_WIDTH),
          top: winTop,
          height: winHeight,
        };
      }
    } catch {
      // 忽略宿主窗口几何信息读取失败，使用默认尺寸
    }

    let created: chrome.windows.Window | undefined;
    try {
      created = await chrome.windows.create({
        url,
        type: 'popup',
        width: SIDEBAR_FALLBACK_WIDTH,
        ...bounds,
        focused: true,
      });
    } catch {
      try {
        created = await chrome.windows.create({
          url,
          type: 'popup',
          width: SIDEBAR_FALLBACK_WIDTH,
          height: SIDEBAR_FALLBACK_HEIGHT,
          focused: true,
        });
      } catch {
        await chrome.tabs.create({ url, active: true });
        return;
      }
    }

    if (created?.id != null) {
      await chrome.storage.session.set({ [FALLBACK_WINDOW_KEY]: created.id }).catch(() => {});
    }
  })().finally(() => {
    openingFallback = undefined;
  }));
}

async function pingNativeSidePanel(): Promise<{ visible: boolean; isArc?: boolean } | null> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'PING_NATIVE_SIDE_PANEL' })) as
      { visible?: boolean; isArc?: boolean } | undefined;
    if (!res || typeof res.visible !== 'boolean') return null;
    return { visible: res.visible, isArc: res.isArc };
  } catch {
    return null;
  }
}

/**
 * 核验原生 sidePanel 是否真实可见：
 * 在 Arc 中，chrome.sidePanel.open 可能静默挂起，或在内存中创建未挂载到任何原生视图的隐藏
 * SIDE_PANEL WebContents（此时 getContexts 仍返回非空，但页面不可见/未触发渲染帧）。
 * 通过主动向原生侧边栏视图发起可见性与渲染帧探活，未通过则自动标记并拉起独立侧边栏窗口。
 */
async function verifySidePanelOrFallback(preferredWindowId?: number): Promise<void> {
  if (await isNativeSidePanelBypassed()) {
    await openSidePanelFallbackWindow(preferredWindowId);
    return;
  }
  for (const waitMs of [80, 160, 220]) {
    await new Promise((r) => setTimeout(r, waitMs));
    const pong = await pingNativeSidePanel();
    if (pong?.visible) return;
    if (pong?.isArc) break;
  }
  await chrome.storage.session.set({ [NATIVE_SIDEPANEL_BROKEN_KEY]: true }).catch(() => {});
  await openSidePanelFallbackWindow(preferredWindowId);
}

const VAULT_ALARM = 'vesper-stable-vault';
const WORKBENCH_SOURCE = 'vesper:workbenchSource';
const SIDEPANEL_SOURCE = 'vesper:sidepanelSource';

function webOrigin(url?: string): string | undefined {
  if (!urlToHost(url ?? '')) return undefined;
  return new URL(url!).origin;
}

function scopeOwner(sender: chrome.runtime.MessageSender): ScopeOwner | undefined {
  if (sender.id !== chrome.runtime.id || !sender.documentId || !sender.url) return;
  const { documentId, tab, frameId = 0 } = sender;
  const origin = webOrigin(sender.url);
  if (origin && sender.origin === origin && tab?.id != null) {
    return { surface: 'page', documentId, origin, tabId: tab.id, frameId };
  }
  if (frameId !== 0 || !sender.url.startsWith(chrome.runtime.getURL('/'))) return;
  const path = new URL(sender.url).pathname;
  if (path === '/workbench.html' || path === '/sidepanel.html') {
    return {
      surface: path === '/workbench.html' ? 'workbench' : 'sidepanel',
      documentId,
      origin: chrome.runtime.getURL(''),
      frameId,
    };
  }
}

async function getPageOwner(
  tab: chrome.tabs.Tab | undefined,
  frameId = 0,
  url = tab?.url,
): Promise<ScopeOwner | undefined> {
  const origin = webOrigin(url);
  if (tab?.id == null || !origin) return;
  const [frame] = await chrome.scripting
    .executeScript({ target: { tabId: tab.id, frameIds: [frameId] }, func: () => location.origin })
    .catch(() => []);
  if (frame?.documentId && frame.result === origin)
    return { surface: 'page', documentId: frame.documentId, origin, tabId: tab.id, frameId };
}

async function activePage(windowId?: number): Promise<ScopeOwner | undefined> {
  const [tab] = await chrome.tabs.query({
    active: true,
    ...(windowId == null ? { currentWindow: true } : { windowId }),
  });
  if (tab?.id == null) return;
  const candidates = await stableVault.pageOwners(tab.id);
  const checkedFrames = new Map<number, ScopeOwner | undefined>();
  for (const candidate of candidates) {
    if (!checkedFrames.has(candidate.frameId)) {
      const owner = await getPageOwner(tab, candidate.frameId, candidate.origin);
      if (!owner) continue;
      checkedFrames.set(candidate.frameId, owner);
    }
    const owner = checkedFrames.get(candidate.frameId);
    if (owner?.documentId === candidate.documentId && owner.origin === candidate.origin)
      return owner;
  }
  return getPageOwner(tab);
}

async function getCurrentPage(owner: ScopeOwner, url?: string): Promise<ScopeOwner | undefined> {
  if (owner.surface === 'workbench') {
    const source = (await chrome.storage.session.get(WORKBENCH_SOURCE))[WORKBENCH_SOURCE] as
      ScopeOwner | undefined;
    if (!source || source.tabId == null) return;
    const tab = await chrome.tabs.get(source.tabId).catch(() => undefined);
    const page = await getPageOwner(tab, source.frameId, source.origin);
    return page?.documentId === source.documentId ? page : undefined;
  }
  if (url && new URL(url).searchParams.get('mode') === 'window') {
    const id = (await chrome.storage.session.get(SIDEPANEL_SOURCE))[SIDEPANEL_SOURCE];
    return typeof id === 'number' ? activePage(id) : undefined;
  }
  return activePage();
}

async function handleVaultMessage(msg: VaultMessage, sender: chrome.runtime.MessageSender) {
  const owner = scopeOwner(sender);
  if (!owner) return;
  if (msg.type === 'PREPARE_STABLE' || msg.type === 'COMMIT_STABLE') {
    const site = owner.surface === 'page' ? await getSiteState(sender.url!, sender) : undefined;
    const scheme = site
      ? site.status === 'enabled' && site.site?.mode !== 'warn-only'
        ? site.scheme
        : undefined
      : (await getSchemes()).find((item) => item.id === msg.schemeId);
    if (!scheme || scheme.id !== msg.schemeId || !hasStableRules(scheme)) return;
    if (msg.type === 'PREPARE_STABLE') return stableVault.prepare(owner, scheme.id);
    const kinds = new Map(
      scheme.rules
        .filter((rule) => rule.enabled && rule.mode === 'stable')
        .map((rule) => [rule.id, tokenKind(rule)]),
    );
    return stableVault.commit(owner, scheme.id, msg.scopeId, msg.entries, msg.blockedTokens, kinds);
  }

  // Only extension workbench and sidebar documents can access restoration or history.
  if (owner.surface === 'page') return;
  switch (msg.type) {
    case 'LIST_RESTORE_SCOPES':
      return stableVault.list(owner, await getCurrentPage(owner, sender.url), msg.schemeId);
    case 'RESTORE_SCOPE':
      return stableVault.restore(msg.scopeId, msg.text);
    case 'CLEAR_RESTORE_SCOPE':
      return stableVault.clear(msg.scopeId);
    case 'NEW_RESTORE_SCOPE': {
      if (msg.pageScopeId) {
        const page = await getCurrentPage(owner, sender.url);
        const { pageId, scopes } = await stableVault.list(owner, page);
        const schemeId = scopes.find((scope) => scope.id === pageId)?.schemeId;
        if (!page || !schemeId || pageId !== msg.pageScopeId) return;
        return (await stableVault.prepare(page, schemeId, pageId)).id;
      }
      if (!(await getSchemes()).some((scheme) => scheme.id === msg.schemeId)) return;
      return (await stableVault.prepare(owner, msg.schemeId, true)).id;
    }
  }
}

async function getSiteState(
  url: string,
  sender: chrome.runtime.MessageSender,
  installGuard = false,
): Promise<SiteStateResponse> {
  let policyUrl = url;
  const editorFrame = sender.frameId && sender.url?.startsWith(ANTIGRAVITY_EDITOR + '/web/');
  if (editorFrame) {
    if (!sender.tab?.url?.startsWith(ANTIGRAVITY_ORIGIN + '/')) return { status: 'unconfigured' };
    policyUrl = sender.tab.url;
  }
  const host = urlToHost(policyUrl);
  if (!host) return { status: 'unconfigured' } satisfies SiteStateResponse;
  const settings = await getSettings();
  const locale = resolveLocale(settings?.locale);
  // 总开关关闭：仍返回站点信息供 Popup 展示，但状态为 disabled
  if (settings?.globalEnabled === false) {
    if ((settings.siteScope ?? 'list') === 'global') {
      return { status: 'disabled', locale } satisfies SiteStateResponse;
    }
    const site = await findSiteByUrl(policyUrl);
    return (
      site ? { status: 'disabled', site, locale } : { status: 'unconfigured', locale }
    ) satisfies SiteStateResponse;
  }
  const scope = settings?.siteScope ?? 'list';

  if (scope === 'global') {
    // 全局模式：排除名单内的 host 不拦截
    const excluded = (settings?.excludeHosts ?? []).some(
      (eh) =>
        hostMatches(host, eh) || (editorFrame && hostMatches(urlToHost(ANTIGRAVITY_EDITOR), eh)),
    );
    if (excluded) {
      return { status: 'disabled', locale } satisfies SiteStateResponse;
    }
    // 需 *://*/* 已授权
    const granted = await chrome.permissions.contains({ origins: ['*://*/*'] });
    if (!granted) return { status: 'no-permission', locale } satisfies SiteStateResponse;
    const scheme = await getActiveScheme();
    if (!scheme || !scheme.enabled) {
      return {
        status: 'disabled',
        ...(scheme ? { scheme } : {}),
        locale,
      } satisfies SiteStateResponse;
    }
    // 全局模式无具体站点，构造虚拟站点（拦截模式跟随用户配置）；scheme 用当前方案
    if (installGuard && sender.tab?.id != null) {
      void chrome.scripting
        .executeScript({
          target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] },
          files: ['content-scripts/clipboard-guard.js'],
          world: 'MAIN',
        })
        .catch(() => {});
    }
    return {
      status: 'enabled',
      site: {
        id: 'vesper-global',
        host: '',
        schemeId: '',
        enabled: true,
        mode: settings?.globalMode ?? 'preview',
      },
      scheme,
      showPasteTextPreview: Boolean(settings?.showPasteTextPreview),
      locale,
    } satisfies SiteStateResponse;
  }

  // list 模式：按 URL 命中的站点规则判定
  const site = await findSiteByUrl(policyUrl);
  if (!site) return { status: 'unconfigured', locale } satisfies SiteStateResponse;
  if (!site.enabled) return { status: 'disabled', site, locale } satisfies SiteStateResponse;
  const siteOrigins = hostToOrigins(site.host);
  if (policyUrl.startsWith(ANTIGRAVITY_ORIGIN + '/')) {
    siteOrigins.push(ANTIGRAVITY_EDITOR_PERMISSION);
  }
  const granted = await chrome.permissions.contains({ origins: siteOrigins });
  if (!granted) return { status: 'no-permission', site, locale } satisfies SiteStateResponse;
  const schemes = await getSchemes();
  const scheme =
    // schemeId 为空 = 跟随当前方案（Popup 切换即生效）；
    // 非空但已失效（方案被删）时同样回退当前方案
    schemes.find((s) => s.id === site.schemeId && site.schemeId !== '') ??
    schemes.find((s) => s.id === settings?.activeSchemeId) ??
    schemes.find((s) => s.isDefault) ??
    schemes[0];
  if (!scheme || !scheme.enabled) {
    return {
      status: 'disabled',
      site,
      ...(scheme ? { scheme } : {}),
      locale,
    } satisfies SiteStateResponse;
  }
  if (installGuard && sender.tab?.id != null) {
    void chrome.scripting
      .executeScript({
        target: { tabId: sender.tab.id, frameIds: [sender.frameId ?? 0] },
        files: ['content-scripts/clipboard-guard.js'],
        world: 'MAIN',
      })
      .catch(() => {});
  }
  return {
    status: 'enabled',
    site,
    scheme,
    showPasteTextPreview: Boolean(settings?.showPasteTextPreview),
    locale,
  } satisfies SiteStateResponse;
}

/**
 * 令牌化选区由扩展工作台按来源文档还原，传统占位符仍可直接复制。
 */
async function handleRestoreSelection(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): Promise<void> {
  const text = info.selectionText ?? '';
  if (!text || tab?.id == null) return;
  if (!stableMarkerCandidates(text).next().done) {
    const page = await getPageOwner(tab, info.frameId, info.frameUrl ?? info.pageUrl);
    const pageId = page && (await stableVault.findPageScope(page, text));
    const pending: PendingRestore = { text, scopeId: pageId };
    await chrome.storage.session.set({ 'vesper:pendingRestore': pending });
    await openWorkbench(page ?? null);
    return;
  }
  const [last, locale] = await Promise.all([getLatestMapping(), getStoredLocale()]);
  const { m, dir } = getTranslator(locale);
  const restored = restore(text, last?.mapping ?? {});
  const changed = restored !== text;
  await chrome.scripting
    .executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
      func: async (payload: {
        text: string;
        changed: boolean;
        logoViewBox: string;
        logoPaths: readonly string[];
        dir: string;
        locale: string;
        tipCopied: string;
        tipCopyFailed: string;
        tipNoMatch: string;
      }) => {
        const copied =
          payload.changed &&
          (await navigator.clipboard?.writeText(payload.text).then(
            () => true,
            () => false,
          ));
        document.getElementById('vesper-restore-tip')?.remove();
        const tip = document.createElement('div');
        tip.id = 'vesper-restore-tip';
        tip.dir = payload.dir;
        tip.lang = payload.locale;
        const svgNs = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNs, 'svg');
        svg.setAttribute('viewBox', payload.logoViewBox);
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('fill', 'currentColor');
        svg.setAttribute('aria-hidden', 'true');
        svg.style.cssText = 'display:inline-block;flex:none;vertical-align:middle;';
        for (const d of payload.logoPaths) {
          const path = document.createElementNS(svgNs, 'path');
          path.setAttribute('d', d);
          svg.appendChild(path);
        }
        const msg = payload.changed
          ? copied
            ? payload.tipCopied
            : payload.tipCopyFailed
          : payload.tipNoMatch;
        tip.append(svg, document.createTextNode(msg));
        tip.style.cssText =
          'position:fixed;top:16px;right:16px;z-index:2147483647;display:inline-flex;align-items:center;gap:6px;background:#111111;color:#ffffff;padding:10px 14px;border-radius:8px;font:13px -apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.2);';
        document.documentElement.appendChild(tip);
        setTimeout(() => tip.remove(), 2500);
      },
      args: [
        {
          text: restored,
          changed,
          logoViewBox: VESPER_LOGO_VIEWBOX,
          logoPaths: [...VESPER_LOGO_PATHS],
          dir,
          locale,
          tipCopied: m.background.restoreTipCopied,
          tipCopyFailed: m.background.restoreTipCopyFailed,
          tipNoMatch: m.background.restoreTipNoMatch,
        },
      ],
    })
    .catch(() => {});
}

/**
 * 右键菜单创建（幂等）。
 *
 * 历史问题：SW 内 `removeAll(callback) → create` 是"回调式"的异步链，
 * onInstalled 在开发期/更新期可能连续触发多次，两次链交叠时就会
 * "Cannot create item with duplicate id vesper-xxx"（unchecked lastError）。
 * 这里改为：串行队列 + await removeAll + 逐条 create 并吃掉 lastError，
 * 重复 id 时退化为 update（保证文案是最新的），任何情况都不抛错。
 */
let menuQueue: Promise<void> = Promise.resolve();

function createMenusOnce(): Promise<void> {
  return (async () => {
    const { m } = getTranslator(await getStoredLocale());
    const items: chrome.contextMenus.CreateProperties[] = [
      {
        id: 'vesper-open-workbench',
        title: m.background.menuOpenWorkbench,
        contexts: ['action', 'page'],
      },
      {
        id: 'vesper-open-sidepanel',
        title: m.background.menuOpenSidepanel,
        contexts: ['action', 'page'],
      },
      {
        id: 'vesper-desensitize-selection',
        title: m.background.menuDesensitizeSelection,
        contexts: ['selection'],
      },
      {
        id: 'vesper-restore-selection',
        title: m.background.menuRestoreSelection,
        contexts: ['selection'],
      },
    ];
    try {
      await chrome.contextMenus.removeAll();
    } catch {
      /* 没有旧菜单时无需处理 */
    }
    for (const item of items) {
      await new Promise<void>((resolve) => {
        chrome.contextMenus.create(item, () => {
          const err = chrome.runtime.lastError;
          if (err) {
            // 重复 id 属可恢复状态（并发/旧实例残留）：改成更新标题即可
            if (!/duplicate/i.test(err.message ?? '')) {
              console.warn('[Vesper] Failed to create context menu item:', err.message);
            } else if (item.id) {
              void chrome.contextMenus
                .update(item.id, { title: item.title })
                .catch(() => undefined);
            }
          }
          resolve();
        });
      });
    }
  })();
}

function setupContextMenus(): Promise<void> {
  menuQueue = menuQueue.then(createMenusOnce).catch((err) => {
    console.warn('[Vesper] Failed to initialize context menus:', (err as Error)?.message ?? err);
  });
  return menuQueue;
}

let syncQueue: Promise<void> = Promise.resolve();

function syncContentScriptRegistrations(): Promise<void> {
  syncQueue = syncQueue
    .then(doSyncRegistrations)
    .catch(() => console.warn('[Vesper] Failed to sync content scripts'));
  return syncQueue;
}

async function doSyncRegistrations(): Promise<void> {
  const [sites, settings, existing] = await Promise.all([
    getSites(),
    getSettings(),
    chrome.scripting.getRegisteredContentScripts(),
  ]);
  const candidates =
    settings?.siteScope === 'global'
      ? [{ id: 'vesper-global', matches: ['*://*/*'] }]
      : sites
          .filter((site) => site.enabled && site.host)
          .map((site) => ({
            id: `vesper-site-${site.id}`,
            matches: hostToOrigins(site.host),
          }));
  const permitted = await Promise.all(
    candidates.map(async ({ id, matches }) => {
      const granted = await chrome.permissions.contains({ origins: matches }).catch(() => false);
      if (!granted) return [];
      return [
        {
          id,
          matches,
          js: ['content-scripts/content.js'],
          runAt: 'document_start' as const,
          world: 'ISOLATED' as const,
        },
        {
          id: `${id}-main`,
          matches,
          js: ['content-scripts/clipboard-guard.js'],
          runAt: 'document_start' as const,
          world: 'MAIN' as const,
        },
      ];
    }),
  );
  const desired = new Map<string, chrome.scripting.RegisteredContentScript & { matches: string[] }>(
    permitted.flat().map((script) => [script.id, script]),
  );
  const remoteSite = await findSiteByUrl(ANTIGRAVITY_ORIGIN);
  const remoteEnabled =
    settings?.siteScope === 'global'
      ? !(settings.excludeHosts ?? []).some((h) =>
          [ANTIGRAVITY_ORIGIN, ANTIGRAVITY_EDITOR].some((url) => hostMatches(urlToHost(url), h)),
        ) && desired.has('vesper-global')
      : remoteSite?.enabled && desired.has('vesper-site-' + remoteSite.id);
  if (
    remoteEnabled &&
    (await chrome.permissions.contains({ origins: [ANTIGRAVITY_EDITOR_PERMISSION] }))
  ) {
    desired.set('vesper-antigravity-editor', {
      id: 'vesper-antigravity-editor',
      matches: [ANTIGRAVITY_EDITOR_MATCH],
      js: ['content-scripts/content.js'],
      runAt: 'document_start',
      world: 'ISOLATED',
      allFrames: true,
    });
  }
  const removed: string[] = [];
  for (const script of existing) {
    if (!script.id.startsWith('vesper-')) continue;
    const next = desired.get(script.id);
    if (
      next &&
      (script.world ?? 'ISOLATED') === next.world &&
      Boolean(script.allFrames) === Boolean(next.allFrames) &&
      script.js?.[0] === next.js?.[0] &&
      next.matches.length === script.matches?.length &&
      next.matches.every((pattern) => script.matches!.includes(pattern))
    ) {
      desired.delete(script.id);
    } else {
      removed.push(script.id);
    }
  }
  if (removed.length) await chrome.scripting.unregisterContentScripts({ ids: removed });
  let activateRemote = false;
  for (const script of desired.values()) {
    try {
      await chrome.scripting.registerContentScripts([script]);
      if (script.id === 'vesper-antigravity-editor') activateRemote = true;
    } catch {
      console.warn('[Vesper] Failed to register site content scripts');
    }
  }
  // Registering at document_start only covers future navigations. Activate frames
  // already mounted in an open Remote Control tab when permission was granted.
  if (activateRemote) {
    const tabs = await chrome.tabs.query({ url: ANTIGRAVITY_ORIGIN + '/*', discarded: false });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id == null) return;
        try {
          const frames = await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            func: (origin: string) =>
              window !== window.top &&
              location.origin === origin &&
              location.pathname.startsWith('/web/'),
            args: [ANTIGRAVITY_EDITOR],
          });
          const documentIds = frames
            .filter((frame) => frame.result)
            .map((frame) => frame.documentId);
          if (documentIds.length)
            await chrome.scripting.executeScript({
              target: { tabId: tab.id, documentIds },
              files: ['content-scripts/content.js'],
            });
        } catch {
          // A tab or editor document can close while permissions are being updated.
        }
      }),
    );
  }
}

export default defineBackground(() => {
  void chrome.sidePanel?.setOptions?.({ path: 'sidepanel.html', enabled: true }).catch(() => {});
  const ready = ensureSeeded();
  void ready
    .then(() =>
      Promise.all([
        syncContentScriptRegistrations(),
        clearLegacyUpdateAlarm(),
        syncUpdateBadge(),
        chrome.alarms.get(VAULT_ALARM).then((alarm) => {
          if (!alarm) return chrome.alarms.create(VAULT_ALARM, { periodInMinutes: 1 });
        }),
      ]),
    )
    .catch(() => console.warn('[Vesper] Initialization failed'));

  // Chrome 应用商店在后台下载完新版本并待重启时触发
  chrome.runtime.onUpdateAvailable?.addListener((details) => {
    const next = buildUpdateReadyState(chrome.runtime.getManifest().version, details.version);
    if (!next) return;
    void saveUpdateState(next)
      .then(() => syncUpdateBadge(next))
      .catch(() => {});
  });

  chrome.runtime.onInstalled.addListener(() => {
    // 右键菜单：打开工作台 + 选中即脱敏（文档 T7）
    void setupContextMenus();
    void ready
      .then(() => Promise.all([clearLegacyUpdateAlarm(), syncUpdateBadge()]))
      .catch(() => {});
  });

  // 浏览器启动时补一次菜单并同步商店更新状态角标
  chrome.runtime.onStartup.addListener(() => {
    void setupContextMenus();
    void ready
      .then(() => Promise.all([clearLegacyUpdateAlarm(), syncUpdateBadge()]))
      .catch(() => {});
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name === VAULT_ALARM) {
      void stableVault.sweep().catch(() => {});
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[UPDATE_STATE_KEY]) {
      void syncUpdateBadge(changes[UPDATE_STATE_KEY].newValue as UpdateState | undefined);
    }
    if (changes[SETTINGS_KEY]) {
      const oldLocale = resolveLocale(
        (changes[SETTINGS_KEY].oldValue as { locale?: unknown } | undefined)?.locale,
      );
      const newLocale = resolveLocale(
        (changes[SETTINGS_KEY].newValue as { locale?: unknown } | undefined)?.locale,
      );
      if (oldLocale !== newLocale) {
        void setupContextMenus();
        void syncUpdateBadge();
      }
    }
  });

  // 快捷键 open-workbench（manifest commands）
  chrome.commands.onCommand.addListener((command) => {
    if (command === 'open-workbench') void openWorkbench();
  });

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'vesper-open-workbench') {
      void openWorkbench();
    } else if (info.menuItemId === 'vesper-open-sidepanel') {
      const targetWindowId = tab?.windowId;
      const targetTabId = tab?.id;
      let openPromise: Promise<void> | undefined;
      if (chrome.sidePanel?.open && (targetWindowId != null || targetTabId != null)) {
        try {
          openPromise =
            targetWindowId != null
              ? chrome.sidePanel.open({ windowId: targetWindowId })
              : chrome.sidePanel.open({ tabId: targetTabId! });
        } catch {
          openPromise = undefined;
        }
      }
      if (openPromise) {
        void verifySidePanelOrFallback(targetWindowId);
        void openPromise.catch(() => openSidePanelFallbackWindow(targetWindowId));
      } else {
        void openSidePanelFallbackWindow(targetWindowId);
      }
    } else if (info.menuItemId === 'vesper-desensitize-selection' && info.selectionText) {
      // 选中文本暂存 session，工作台打开后自动读取（关闭即销毁）
      void chrome.storage.session
        .set({ 'vesper:pendingInput': info.selectionText })
        .then(() => openWorkbench());
    } else if (info.menuItemId === 'vesper-restore-selection' && info.selectionText) {
      void handleRestoreSelection(info, tab).catch(() => {});
    }
  });

  function onPermissionChange() {
    void chrome.storage.local.set({ 'vesper:permissionsRevision': Date.now() }).catch(() => {});
    void syncContentScriptRegistrations();
  }
  chrome.permissions.onAdded.addListener(onPermissionChange);
  chrome.permissions.onRemoved.addListener(onPermissionChange);

  // 消息路由
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (msg?.type === 'PING_NATIVE_SIDE_PANEL') return false;
    void (async () => {
      await ready;
      switch (msg?.type) {
        case 'GET_ACTIVE_SCHEME':
          return (await getActiveScheme()) ?? null;
        case 'GET_SCHEMES':
          return await getSchemes();
        case 'SET_ACTIVE_SCHEME': {
          if ((await getSchemes()).some((scheme) => scheme.id === msg.schemeId)) {
            await updateSettings({ activeSchemeId: msg.schemeId });
          }
          return;
        }
        case 'GET_SITE_STATE': {
          return getSiteState(msg.url, sender, true);
        }
        case 'PREPARE_STABLE':
        case 'COMMIT_STABLE':
        case 'NEW_RESTORE_SCOPE':
        case 'LIST_RESTORE_SCOPES':
        case 'RESTORE_SCOPE':
        case 'CLEAR_RESTORE_SCOPE':
          return handleVaultMessage(msg, sender);
        case 'INCREMENT_COUNT':
          return await incrementDailyCount(msg.by ?? 1);
        case 'GET_DAILY_COUNT':
          return await getDailyCount();
        case 'RECORD_MAPPING':
          await pushMapping({
            id: genId(),
            createdAt: Date.now(),
            schemeId: msg.schemeId,
            mapping: msg.mapping,
          });
          return;
        case 'RECORD_STATS': {
          if (!(await getSettings())?.enableStats) return;
          const scheme = (await getSchemes()).find((s) => s.id === msg.schemeId);
          const ruleMap = new Map(scheme?.rules.map((r) => [r.id, r]) ?? []);
          const ruleHits: Record<string, number> = {};
          for (const [ruleId, rawCount] of Object.entries(msg.ruleHitCounts)) {
            const count = Number(rawCount);
            if (!Number.isFinite(count) || count <= 0) continue;
            const key = resolveRuleStatsKey(ruleMap.get(ruleId));
            ruleHits[key] = (ruleHits[key] ?? 0) + count;
          }
          await recordStats({ site: msg.site, ruleHits });
          return;
        }
        case 'REFRESH_SITE_REGISTRATIONS':
          await syncContentScriptRegistrations();
          return;
        case 'ENSURE_ENGINE':
          await ensureEnginePage();
          return true;
        case 'CHECK_UPDATE':
          return await checkForUpdates();
        case 'OPEN_WORKBENCH':
          await openWorkbench();
          return;
        case 'OPEN_SIDE_PANEL_FALLBACK':
          await openSidePanelFallbackWindow(msg.windowId);
          return;
        case 'VERIFY_SIDE_PANEL_OPENED':
          void verifySidePanelOrFallback(msg.windowId);
          return;
        default:
          return;
      }
    })()
      .then(sendResponse)
      .catch(() => sendResponse(undefined));
    return true; // 异步响应
  });
});
