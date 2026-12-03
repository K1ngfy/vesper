import { createStableVault, STABLE_VAULT_KEY, type VaultScope } from './stable-vault';
/**
 * 存储层（VESPEER.md D4 / T4）：使用 chrome.storage.local 和 chrome.storage.session。
 *
 * 红线：
 * - 禁止 chrome.storage.sync（规则库含真实敏感词，同步即外泄）。
 * - 本层所有函数只读写数据，禁止 console.log 打印内容。
 * - 导入 JSON 必须结构校验，非法文件拒绝（文档 8.4）。
 *
 * 键位规划：
 * - vesper:schemes   Scheme[]
 * - vesper:sites     SiteRule[]
 * - vesper:settings  Settings
 * - vesper:mappings  最近映射（默认不开启；开启后最多 20 条，文档 4.7）
 * - vesper:meta      { schemaVersion }（数据迁移用）
 */
import {
  ALL_ORDERED_BUILTINS,
  createBuiltinRule,
  createDefaultScheme,
  DEFAULT_EXCLUDE_HOSTS,
  genId,
  normalizeHost,
  PRESET_HOST_CATEGORY,
  PRESET_SITES,
} from '../core/presets';
import {
  ANTIGRAVITY_ORIGIN,
  ANTIGRAVITY_EDITOR,
  ANTIGRAVITY_EDITOR_PERMISSION,
} from '../core/antigravity';
import { getDetector } from '../core/detectors';
import {
  createEmptyStatsStore,
  localDateKey,
  recordStatsEvent,
  type StatsStore,
} from '../core/stats';
import type { Scheme, SiteMode, SiteRule, SiteScope } from '../core/types';
import type { UpdateState } from '../core/update';
import { resolveLocale } from '../i18n/format';
import { getTranslator } from '../i18n/store';
import { DEFAULT_LOCALE, type ImportValidationErrorCode, type LocaleCode } from '../i18n/types';

export interface Settings {
  globalEnabled: boolean;
  activeSchemeId: string;
  /** 今日计数按日期分桶：{ date: 'YYYY-MM-DD', count } */
  dailyCount: { date: string; count: number };
  /** 是否把最近映射保留到本地（默认关，文档 4.7） */
  persistMappings: boolean;
  /** 是否曾经开启过本地映射保留（用于控制关闭后才显示「清理映射缓存」提示） */
  persistMappingsUsed?: boolean;
  /** 站点作用范围（文档 4.4）：'list' 名单模式（默认）/ 'global' 全局模式 */
  siteScope: SiteScope;
  /** 全局模式下的拦截模式（文档 4.4）；list 模式下各站点独立配置 mode */
  globalMode: SiteMode;
  /** 全局模式下的排除名单（域名数组）；list 模式下忽略 */
  excludeHosts: string[];
  /** @deprecated 已迁移至 Chrome 应用商店原生更新机制，仅兼容读取旧配置 */
  autoCheckUpdate?: boolean;
  /** @deprecated 已移除命令更新入口，仅兼容读取旧配置 */
  installDir?: string;
  /** 是否在网页粘贴预览弹窗中显示可折叠的脱敏结果/原文对照区（默认关） */
  showPasteTextPreview?: boolean;
  /** 是否开启本地匿名脱敏统计看板（默认关，仅按天聚合匿名计数，滚动保留 30 天） */
  enableStats?: boolean;
  /** 是否曾经开启过本地脱敏统计（用于关闭后显示「清理统计数据」入口） */
  statsUsed?: boolean;
  /** UI display language (defaults to English, never auto-detected from browser/OS) */
  locale?: LocaleCode;
}

export interface MappingRecord {
  id: string;
  createdAt: number;
  schemeId: string;
  mapping: Record<string, string>;
}

export const LAST_MAPPING_KEY = 'vesper:lastMapping';
export const MAPPING_HISTORY_KEY = 'vesper:mappings';
export const UPDATE_STATE_KEY = 'vesper:update';
export const STATS_KEY = 'vesper:stats';
export const SETTINGS_KEY = 'vesper:settings';

const KEYS = {
  schemes: 'vesper:schemes',
  sites: 'vesper:sites',
  settings: SETTINGS_KEY,
  meta: 'vesper:meta',
  count: 'vesper:dailyCount',
} as const;

async function get<T>(key: string): Promise<T | undefined> {
  const obj = await chrome.storage.local.get(key);
  return obj[key] as T | undefined;
}

async function set(key: string, value: unknown): Promise<void> {
  await chrome.storage.local.set({ [key]: value });
}

/**
 * 站点 schemeId 语义（2026-10-24 修订）：
 * - 空字符串 = "跟随当前方案"：拦截使用 Popup/工作台选中的 activeSchemeId；
 * - 非空 = 显式绑定某个方案（文档 4.4 的站点绑定能力保留）。
 * 预置站点与新建站点默认跟随当前方案，避免"Popup 切了方案、拦截还用旧方案"的坑。
 */
export const FOLLOW_ACTIVE_SCHEME = '';

const SCHEMA_VERSION = 10;

/** 首次安装播种：默认方案 + 预置站点（未启用）+ 默认设置；含 schema 版本标记 */
export async function ensureSeeded(): Promise<void> {
  return navigator.locks.request('vesper:seed', doEnsureSeeded);
}

async function doEnsureSeeded(): Promise<void> {
  const meta = await get<{ schemaVersion: number }>(KEYS.meta);
  if (meta?.schemaVersion === SCHEMA_VERSION) return;

  const schemes = await get<Scheme[]>(KEYS.schemes);
  if (!schemes || schemes.length === 0) {
    await set(KEYS.schemes, [createDefaultScheme()]);
  }
  const sites = await get<SiteRule[]>(KEYS.sites);
  if (!sites || sites.length === 0) {
    await set(
      KEYS.sites,
      PRESET_SITES.map((s) => ({ ...s, id: genId(), schemeId: FOLLOW_ACTIVE_SCHEME })),
    );
  }
  const settings = await get<Settings>(KEYS.settings);
  if (!settings) {
    const defaultScheme = (await get<Scheme[]>(KEYS.schemes))?.[0];
    await set(KEYS.settings, {
      globalEnabled: true,
      activeSchemeId: defaultScheme?.id ?? '',
      dailyCount: { date: today(), count: 0 },
      persistMappings: false,
      siteScope: 'list',
      globalMode: 'preview',
      excludeHosts: [...DEFAULT_EXCLUDE_HOSTS],
      locale: DEFAULT_LOCALE,
    } satisfies Settings);
  }

  // v3 迁移：SiteRule 从 matchPattern 迁移到 host 字段。
  // 解析 *://host/* 或 *://*.host/* 提取根域 host；迁移后清空 matchPattern。
  if ((meta?.schemaVersion ?? 0) < 3) {
    const allSites = await getSites();
    let changed = false;
    const next = allSites.map((s) => {
      if (s.host) return s;
      const host = matchPatternToHost(s.matchPattern ?? '');
      if (!host) return s;
      changed = true;
      return { ...s, host, matchPattern: undefined };
    });
    if (changed) await saveSites(next);
  }

  // v4 迁移：为站点补 category 字段。预置 host 用 PRESET_HOST_CATEGORY，其余标 'custom'。
  if ((meta?.schemaVersion ?? 0) < 4) {
    const allSites = await getSites();
    let changed = false;
    const next = allSites.map((s) => {
      if (s.category) return s;
      changed = true;
      return { ...s, category: PRESET_HOST_CATEGORY[normalizeHost(s.host)] ?? 'custom' };
    });
    if (changed) await saveSites(next);
  }

  // v5 迁移：补全缺失的预置站点。老用户升级时把扩充的预置库补齐
  //（沿用预置默认启用状态，不干扰用户已有启停配置）；用户删过的预置会被加回一次，可再删。
  if ((meta?.schemaVersion ?? 0) < 5) {
    const allSites = await getSites();
    const existingHosts = new Set(allSites.map((s) => normalizeHost(s.host)));
    let changed = false;
    const next = [...allSites];
    for (const p of PRESET_SITES) {
      if (!existingHosts.has(normalizeHost(p.host))) {
        changed = true;
        next.push({ ...p, id: genId(), schemeId: FOLLOW_ACTIVE_SCHEME });
      }
    }
    if (changed) await saveSites(next);
  }

  // v6 迁移：内置预置站点默认启用（黑名单模式开箱全选，预览确认）。
  if ((meta?.schemaVersion ?? 0) < 6) {
    const allSites = await getSites();
    const presetHosts = new Set(PRESET_SITES.map((p) => normalizeHost(p.host)));
    let changed = false;
    const next = allSites.map((s) => {
      if (presetHosts.has(normalizeHost(s.host)) && !s.enabled) {
        changed = true;
        return { ...s, enabled: true };
      }
      return s;
    });
    if (changed) await saveSites(next);
  }

  // v7 迁移：全局模式补默认例外主机（本机回环 + 私有网段）。
  // 仅在用户例外列表为空时写入，已有自定义例外的不动。
  if ((meta?.schemaVersion ?? 0) < 7) {
    const current = await get<Settings>(KEYS.settings);
    if (current && (!current.excludeHosts || current.excludeHosts.length === 0)) {
      await set(KEYS.settings, { ...current, excludeHosts: [...DEFAULT_EXCLUDE_HOSTS] });
    }
  }

  // v8 迁移：Settings 补 globalMode 字段（全局模式拦截模式，默认 preview）。
  // 老用户升级时若缺该字段则写入默认值，使全局模式可配置拦截模式。
  if ((meta?.schemaVersion ?? 0) < 8) {
    const current = await get<Settings>(KEYS.settings);
    if (current && !current.globalMode) {
      await set(KEYS.settings, { ...current, globalMode: 'preview' });
    }
  }

  // v10 迁移：为已有默认方案及含内置规则的方案补全缺失的新增内置检测器（默认停用），
  // 方便老用户升级后直接一键启用，不干扰既有启停状态，也不污染纯自定义词方案。
  if ((meta?.schemaVersion ?? 0) < 10) {
    const allSchemes = await getSchemes();
    let changed = false;
    const next = allSchemes.map((scheme) => {
      if (!scheme.isDefault && !scheme.rules.some((r) => r.type === 'builtin')) return scheme;
      const existing = new Set(
        scheme.rules.filter((r) => r.type === 'builtin').map((r) => r.pattern),
      );
      const missing = ALL_ORDERED_BUILTINS.filter((id) => !existing.has(id)).map((id) =>
        createBuiltinRule(id, false),
      );
      if (missing.length === 0) return scheme;
      changed = true;
      return { ...scheme, rules: [...scheme.rules, ...missing], updatedAt: Date.now() };
    });
    if (changed) await saveSchemes(next);
  }

  // v2 迁移：预置站点若仍绑定默认方案（v1 种子行为），改为跟随当前方案。
  // 基于 host 匹配预置；用户自建站点的显式绑定不受影响。
  if ((meta?.schemaVersion ?? 0) < 2) {
    const allSchemes = await getSchemes();
    const defaultId = allSchemes.find((s) => s.isDefault)?.id;
    if (defaultId) {
      const presetHosts = new Set(PRESET_SITES.map((s) => normalizeHost(s.host)));
      const allSites = await getSites();
      let changed = false;
      const next = allSites.map((s) => {
        if (s.host && presetHosts.has(normalizeHost(s.host)) && s.schemeId === defaultId) {
          changed = true;
          return { ...s, schemeId: FOLLOW_ACTIVE_SCHEME };
        }
        return s;
      });
      if (changed) await saveSites(next);
    }
  }

  await set(KEYS.meta, { schemaVersion: SCHEMA_VERSION });
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

// ---------- 方案 ----------

export async function getSchemes(): Promise<Scheme[]> {
  return (await get<Scheme[]>(KEYS.schemes)) ?? [];
}

export async function saveSchemes(schemes: Scheme[]): Promise<void> {
  await set(KEYS.schemes, schemes);
}

export async function getActiveScheme(): Promise<Scheme | undefined> {
  const [schemes, settings] = await Promise.all([getSchemes(), getSettings()]);
  return (
    schemes.find((s) => s.id === settings?.activeSchemeId) ??
    schemes.find((s) => s.isDefault) ??
    schemes[0]
  );
}

// ---------- 站点 ----------

export async function getSites(): Promise<SiteRule[]> {
  return (await get<SiteRule[]>(KEYS.sites)) ?? [];
}

export async function saveSites(sites: SiteRule[]): Promise<void> {
  await set(KEYS.sites, sites);
}

/** 按 URL 找到命中的站点规则（host 后缀匹配：根域或其任意子域） */
export async function findSiteByUrl(url: string): Promise<SiteRule | undefined> {
  const sites = await getSites();
  const host = urlToHost(url);
  if (!host) return undefined;
  return sites.reduce<SiteRule | undefined>((match, site) => {
    if (!hostMatches(host, site.host)) return match;
    const specificity = (rule: SiteRule) =>
      rule.host.trim() === '*' ? 0 : normalizeHost(rule.host).length;
    return !match || specificity(site) > specificity(match) ? site : match;
  }, undefined);
}

/** 从 URL 提取 hostname（小写） */
export function urlToHost(url: string): string {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.hostname : '';
  } catch {
    return '';
  }
}

/** 点分 IPv4 → 32 位整数；非法返回 null */
function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let out = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out = out * 256 + n;
  }
  return out;
}

/** host 是否落在 IPv4 CIDR 网段内（如 192.168.0.0/16）；非 IPv4 一律不命中 */
function ipv4InCidr(host: string, cidr: string): boolean {
  const match = /^([\d.]+)\/(\d{1,2})$/.exec(cidr);
  if (!match) return false;
  const [, base = '', bitsRaw] = match;
  const bits = Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const baseInt = ipv4ToInt(base);
  const hostInt = ipv4ToInt(host);
  if (baseInt == null || hostInt == null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (baseInt & mask) >>> 0 === (hostInt & mask) >>> 0;
}

/** 去掉 IPv6 字面量的方括号：URL.hostname 给的是 [::1]，用户可能写 ::1 */
function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/**
 * 判断 urlHost 是否命中规则 ruleHost：
 * - '*' 匹配全部；'*.x' 与 'x' 均匹配根域及所有子域；
 * - 'a.b.c.d/nn' 按 IPv4 CIDR 网段匹配（如 192.168.0.0/16）；
 * - IPv6 字面量按无括号形式比较（[::1] ≡ ::1）。
 */
export function hostMatches(host: string, ruleHost: string): boolean {
  if (!host || !ruleHost) return false;
  const rule = ruleHost.trim().toLowerCase();
  if (rule === '*') return true;
  const h = host.trim().toLowerCase().replace(/\.$/, '');
  if (rule.includes('/')) return ipv4InCidr(h, rule);
  const base = normalizeHost(rule);
  if (h.startsWith('[') || base.startsWith('[')) return stripBrackets(h) === stripBrackets(base);
  return h === base || h.endsWith('.' + base);
}

/** 由 host 派生 origin（根域 + 子域两条；'*' 派生全局一条），用于权限申请与 content script 注册 */
export function hostToOrigins(host: string): string[] {
  const base = normalizeHost(host);
  if (base === '*') return ['*://*/*'];
  if (ipv4ToInt(base) !== null || base.startsWith('[') || base === 'localhost')
    return [`*://${base}/*`];
  return [`*://${base}/*`, `*://*.${base}/*`];
}

export function sitePermissionOrigins(host: string): string[] {
  const origins = hostToOrigins(host);
  if (normalizeHost(host) === urlToHost(ANTIGRAVITY_ORIGIN))
    origins.push(ANTIGRAVITY_EDITOR_PERMISSION);
  return origins;
}

/** 域名/通配模式校验：接受 example.com、*.example.com、*、localhost、合法 IPv4 与 [IPv6]；拒绝协议/路径及非法数值后缀 */
export function isValidHostPattern(input: string): boolean {
  const v = input.trim().toLowerCase().replace(/\.$/, '');
  if (v === '*' || v === 'localhost') return true;
  if (v.startsWith('[')) {
    if (!v.endsWith(']') || !v.includes(':')) return false;
    try {
      return new URL(`http://${v}`).hostname.toLowerCase() === v;
    } catch {
      return false;
    }
  }
  if (ipv4ToInt(v) !== null) return true;
  const base = v.startsWith('*.') ? v.slice(2) : v;
  if (!base || base.length > 253) return false;
  const labels = base.split('.');
  if (labels.length < 2) return false;
  // 顶级域不得为纯数字（URL 标准将末段纯数字按 IPv4 解析，非法网段会导致权限申请抛异常）
  if (/^\d+$/.test(labels.at(-1)!)) return false;
  return labels.every((l) => /^[a-z0-9-]{1,63}$/.test(l) && !l.startsWith('-') && !l.endsWith('-'));
}

/** 计算可安全撤销的 origins（不误撤其他已启用父级通配站点或全局模式仍需的权限） */
export function getRemovableOrigins(
  removingSites: SiteRule[],
  remainingSites: SiteRule[],
  currentScope: SiteScope,
): string[] {
  if (currentScope === 'global') return [];
  const activeRemaining = remainingSites.filter((s) => s.enabled);
  const stillNeeded = new Set(activeRemaining.flatMap((s) => sitePermissionOrigins(s.host)));
  if (stillNeeded.has('*://*/*')) return [];
  const unsubsumedRemoving = removingSites.filter((rem) => {
    const remHost = normalizeHost(rem.host);
    return !activeRemaining.some((keep) => hostMatches(remHost, keep.host));
  });
  const candidates = new Set(unsubsumedRemoving.flatMap((s) => hostToOrigins(s.host)));
  if (
    removingSites.some((s) => normalizeHost(s.host) === urlToHost(ANTIGRAVITY_ORIGIN)) &&
    !activeRemaining.some((s) => hostMatches(urlToHost(ANTIGRAVITY_EDITOR), s.host))
  )
    candidates.add(ANTIGRAVITY_EDITOR_PERMISSION);
  return [...candidates].filter((origin) => !stillNeeded.has(origin));
}

/** 从旧 matchPattern（*://host/* 或 *://*.host/*）提取根域 host；失败返回空串（迁移用） */
export function matchPatternToHost(pattern: string): string {
  const m = pattern.match(/^\*{0,2}[a-z*]+:\/\/(\*\.)?([^/\s]+)\/\*?$/i);
  return m?.[2]?.toLowerCase() ?? '';
}

// ---------- 设置 ----------

export async function getSettings(): Promise<Settings | undefined> {
  return get<Settings>(KEYS.settings);
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  return navigator.locks.request('vesper:settings', async () => {
    const current = await getSettings();
    if (current) await set(KEYS.settings, { ...current, ...patch });
    if (patch.persistMappings === false) {
      await navigator.locks.request(MAPPING_HISTORY_KEY, async () => {
        await chrome.storage.local.remove(MAPPING_HISTORY_KEY);
      });
    }
  });
}

// ---------- 计数（仅本地，文档 4.5） ----------

async function readCount(): Promise<Settings['dailyCount'] | undefined> {
  return (await get<Settings['dailyCount']>(KEYS.count)) ?? (await getSettings())?.dailyCount;
}

export async function incrementDailyCount(by = 1): Promise<number> {
  return navigator.locks.request('vesper:count', async () => {
    const previous = await readCount();
    const date = today();
    const count = previous?.date === date ? previous.count + by : by;
    await set(KEYS.count, { date, count });
    return count;
  });
}

export async function getDailyCount(): Promise<number> {
  const record = await readCount();
  return record?.date === today() ? record.count : 0;
}

// ---------- 映射（文档 4.7：默认不持久化） ----------

export async function getMappings(): Promise<MappingRecord[]> {
  return (await get<MappingRecord[]>(MAPPING_HISTORY_KEY)) ?? [];
}

export async function pushMapping(rec: MappingRecord): Promise<void> {
  return navigator.locks.request(MAPPING_HISTORY_KEY, async () => {
    await chrome.storage.session.set({ [LAST_MAPPING_KEY]: rec });
    if (!(await getSettings())?.persistMappings) return;
    const list = await getMappings();
    await set(MAPPING_HISTORY_KEY, [rec, ...list.slice(0, 19)]);
  });
}

/** 优先读浏览器会话内的最新一批；开启本地保留时才读取跨会话记录。 */
export async function getLatestMapping(): Promise<MappingRecord | undefined> {
  const obj = await chrome.storage.session.get(LAST_MAPPING_KEY);
  const last = obj[LAST_MAPPING_KEY] as MappingRecord | undefined;
  return last ?? ((await getSettings())?.persistMappings ? (await getMappings())[0] : undefined);
}

/** 计算当前映射缓存占用字节数（本地历史 + 会话最近映射 + 稳定令牌库） */
export async function getMappingCacheBytes(): Promise<number> {
  const [localObj, sessionObj] = await Promise.all([
    chrome.storage.local.get(MAPPING_HISTORY_KEY).catch(() => ({}) as Record<string, unknown>),
    chrome.storage.session
      .get([LAST_MAPPING_KEY, STABLE_VAULT_KEY])
      .catch(() => ({}) as Record<string, unknown>),
  ]);
  const enc = new TextEncoder();
  let bytes = 0;
  for (const val of [
    localObj[MAPPING_HISTORY_KEY],
    sessionObj[LAST_MAPPING_KEY],
    sessionObj[STABLE_VAULT_KEY],
  ]) {
    if (val !== undefined) bytes += enc.encode(JSON.stringify(val)).byteLength;
  }
  return bytes;
}

/** 仅清理映射缓存（本地持久历史 + 当前会话最近映射 + 稳定令牌库），不影响方案、站点与设置 */
export async function clearMappingCache(): Promise<void> {
  await navigator.locks.request(MAPPING_HISTORY_KEY, async () => {
    await chrome.storage.local.remove(MAPPING_HISTORY_KEY);
    await navigator.locks.request(STABLE_VAULT_KEY, () =>
      chrome.storage.session.remove([LAST_MAPPING_KEY, STABLE_VAULT_KEY]).catch(() => {}),
    );
  });
}

export const stableVault = createStableVault({
  async read() {
    const stored = await chrome.storage.session.get(STABLE_VAULT_KEY);
    return (stored[STABLE_VAULT_KEY] as VaultScope[] | undefined) ?? [];
  },
  async write(scopes) {
    if (scopes.length) await chrome.storage.session.set({ [STABLE_VAULT_KEY]: scopes });
    else await chrome.storage.session.remove(STABLE_VAULT_KEY);
  },
  lock: async (callback) => navigator.locks.request(STABLE_VAULT_KEY, callback),
});

// ---------- 本地匿名统计（默认关，滚动保留 30 天） ----------

export async function getStats(): Promise<StatsStore> {
  return (await get<StatsStore>(STATS_KEY)) ?? createEmptyStatsStore();
}

export async function recordStats(input: {
  site: string;
  ruleHits: Record<string, number>;
}): Promise<void> {
  if (!(await getSettings())?.enableStats) return;
  await navigator.locks.request(STATS_KEY, async () => {
    if (!(await getSettings())?.enableStats) return;
    const current = await get<StatsStore>(STATS_KEY);
    const next = recordStatsEvent(current, {
      date: localDateKey(),
      site: input.site,
      ruleHits: input.ruleHits,
    });
    await set(STATS_KEY, next);
  });
}

export async function getStatsBytes(): Promise<number> {
  const raw = await get<StatsStore>(STATS_KEY);
  if (!raw || Object.keys(raw.days ?? {}).length === 0) return 0;
  return new TextEncoder().encode(JSON.stringify(raw)).byteLength;
}

export async function clearStats(): Promise<void> {
  await navigator.locks.request(STATS_KEY, async () => {
    await chrome.storage.local.remove(STATS_KEY);
  });
}

// ---------- 版本更新状态 ----------

export async function getUpdateState(): Promise<UpdateState | undefined> {
  return get<UpdateState>(UPDATE_STATE_KEY);
}

export async function saveUpdateState(state: UpdateState): Promise<void> {
  await set(UPDATE_STATE_KEY, state);
}

// ---------- 导入 / 导出 / 清除 ----------

export interface ExportBundle {
  app: 'vesper';
  schemaVersion: number;
  exportedAt: number;
  schemes: Scheme[];
  sites: SiteRule[];
  settings: Omit<Settings, 'dailyCount'>;
}

export async function exportAll(): Promise<ExportBundle> {
  const [schemes, sites, settings] = await Promise.all([getSchemes(), getSites(), getSettings()]);
  return {
    app: 'vesper',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    schemes,
    sites,
    settings: {
      globalEnabled: settings?.globalEnabled ?? true,
      activeSchemeId: settings?.activeSchemeId ?? '',
      persistMappings: settings?.persistMappings ?? false,
      siteScope: settings?.siteScope ?? 'list',
      globalMode: settings?.globalMode ?? 'preview',
      excludeHosts: settings?.excludeHosts ?? [],
      showPasteTextPreview: settings?.showPasteTextPreview ?? false,
      enableStats: settings?.enableStats ?? false,
      locale: resolveLocale(settings?.locale),
    },
  };
}

/** 导入结构校验：返回错误码或 null，供 i18n 层与测试按需本地化 */
export function validateImportCode(data: unknown): ImportValidationErrorCode | null {
  if (typeof data !== 'object' || data == null) return 'invalidJsonObject';
  const d = data as Partial<ExportBundle>;
  if (d.app !== 'vesper') return 'notVesperFile';
  if (
    !Number.isInteger(d.schemaVersion) ||
    d.schemaVersion! < 1 ||
    d.schemaVersion! > SCHEMA_VERSION
  ) {
    return 'unsupportedVersion';
  }
  const settings = d.settings;
  const modes = ['preview', 'auto', 'warn-only'];
  if (
    !settings ||
    typeof settings.globalEnabled !== 'boolean' ||
    typeof settings.activeSchemeId !== 'string' ||
    typeof settings.persistMappings !== 'boolean' ||
    (settings.siteScope !== undefined && !['list', 'global'].includes(settings.siteScope)) ||
    (settings.globalMode !== undefined && !modes.includes(settings.globalMode)) ||
    (settings.excludeHosts !== undefined &&
      (!Array.isArray(settings.excludeHosts) ||
        settings.excludeHosts.some((h) => typeof h !== 'string'))) ||
    (settings.showPasteTextPreview !== undefined &&
      typeof settings.showPasteTextPreview !== 'boolean') ||
    (settings.autoCheckUpdate !== undefined && typeof settings.autoCheckUpdate !== 'boolean') ||
    (settings.installDir !== undefined && typeof settings.installDir !== 'string') ||
    (settings.enableStats !== undefined && typeof settings.enableStats !== 'boolean') ||
    (settings.locale !== undefined && typeof settings.locale !== 'string')
  ) {
    return 'invalidSettings';
  }
  if (!Array.isArray(d.schemes) || d.schemes.length === 0) return 'missingSchemes';
  const schemeIds = new Set<string>();
  for (const s of d.schemes) {
    if (
      typeof s?.id !== 'string' ||
      !s.id ||
      schemeIds.has(s.id) ||
      typeof s.name !== 'string' ||
      typeof s.enabled !== 'boolean' ||
      typeof s.isDefault !== 'boolean' ||
      !Array.isArray(s.rules)
    ) {
      return 'invalidScheme';
    }
    schemeIds.add(s.id);
    const ruleIds = new Set<string>();
    for (const r of s.rules) {
      if (
        typeof r?.id !== 'string' ||
        !r.id ||
        ruleIds.has(r.id) ||
        typeof r.name !== 'string' ||
        typeof r.enabled !== 'boolean' ||
        typeof r.pattern !== 'string' ||
        typeof r.replacement !== 'string' ||
        !['keyword', 'regex', 'builtin'].includes(r.type) ||
        !['fixed', 'numbered', 'mask', 'stable'].includes(r.mode) ||
        (r.regexFlags !== undefined && typeof r.regexFlags !== 'string') ||
        [r.caseSensitive, r.wholeWord, r.maskKeepDomain, r.quickWord].some(
          (v) => v !== undefined && typeof v !== 'boolean',
        ) ||
        (r.maskKeep !== undefined &&
          (!r.maskKeep ||
            ![r.maskKeep.head, r.maskKeep.tail].every((n) => Number.isSafeInteger(n) && n >= 0)))
      ) {
        return 'invalidRule';
      }
      if (r.type === 'builtin' && !getDetector(r.pattern)) return 'unknownBuiltin';
      if (r.type === 'regex') {
        try {
          let flags = r.regexFlags ?? 'g';
          if (!flags.includes('g')) flags += 'g';
          new RegExp(r.pattern, flags);
        } catch {
          return 'invalidRegex';
        }
      }
      ruleIds.add(r.id);
    }
  }
  if (!Array.isArray(d.sites)) return 'missingSites';
  const categories = ['ai', 'search', 'translate', 'custom'];
  const siteIds = new Set<string>();
  for (const s of d.sites) {
    const resolvedHost =
      typeof s?.host === 'string' && s.host.trim()
        ? s.host.trim()
        : d.schemaVersion! < 3 && typeof s?.matchPattern === 'string'
          ? matchPatternToHost(s.matchPattern)
          : '';
    if (
      typeof s?.id !== 'string' ||
      !s.id ||
      siteIds.has(s.id) ||
      !resolvedHost ||
      typeof s.enabled !== 'boolean' ||
      typeof s.schemeId !== 'string' ||
      !modes.includes(s.mode) ||
      (s.name !== undefined && typeof s.name !== 'string') ||
      (s.category !== undefined && !categories.includes(s.category)) ||
      (s.selector !== undefined && typeof s.selector !== 'string')
    ) {
      return 'invalidSite';
    }
    siteIds.add(s.id);
  }
  return null;
}

/** 导入结构校验：任一字段不合法即整体拒绝（文档 8.4），返回本地化错误信息或 null */
export function validateImport(data: unknown, locale?: LocaleCode): string | null {
  const code = validateImportCode(data);
  if (!code) return null;
  const resolved = resolveLocale(locale);
  return getTranslator(resolved).m.validation[code];
}

export async function importAll(bundle: ExportBundle): Promise<void> {
  const current = await getSettings();
  const err = validateImport(bundle, resolveLocale(current?.locale));
  if (err) throw new Error(err);
  await navigator.locks.request('vesper:settings', async () => {
    let seenDefault = false;
    const normalizedSchemes = bundle.schemes.map((s) => {
      if (s.isDefault && !seenDefault) {
        seenDefault = true;
        return s;
      }
      return s.isDefault ? { ...s, isDefault: false } : s;
    });
    if (!seenDefault && normalizedSchemes[0]) {
      normalizedSchemes[0] = { ...normalizedSchemes[0], isDefault: true };
    }
    const defaultScheme = normalizedSchemes.find((s) => s.isDefault) ?? normalizedSchemes[0]!;
    const activeSchemeId = normalizedSchemes.some((s) => s.id === bundle.settings.activeSchemeId)
      ? bundle.settings.activeSchemeId
      : defaultScheme.id;
    const normalizedSites = bundle.sites.map((s) => {
      const host = s.host?.trim() || matchPatternToHost(s.matchPattern ?? '');
      return {
        ...s,
        host,
        matchPattern: undefined,
        category: s.category ?? PRESET_HOST_CATEGORY[normalizeHost(host)] ?? 'custom',
      };
    });
    const settings: Settings = {
      globalEnabled: bundle.settings.globalEnabled,
      activeSchemeId,
      persistMappings: bundle.settings.persistMappings,
      siteScope: bundle.settings.siteScope ?? 'list',
      globalMode: bundle.settings.globalMode ?? 'preview',
      excludeHosts: bundle.settings.excludeHosts ?? [...DEFAULT_EXCLUDE_HOSTS],
      showPasteTextPreview: bundle.settings.showPasteTextPreview ?? false,
      enableStats: bundle.settings.enableStats ?? false,
      dailyCount: current?.dailyCount ?? { date: today(), count: 0 },
      locale: resolveLocale(bundle.settings.locale ?? current?.locale),
    };
    await chrome.storage.local.set({
      [KEYS.schemes]: normalizedSchemes,
      [KEYS.sites]: normalizedSites,
      [KEYS.settings]: settings,
    });
    if (!settings.persistMappings) {
      await navigator.locks.request(MAPPING_HISTORY_KEY, async () => {
        await chrome.storage.local.remove(MAPPING_HISTORY_KEY);
      });
    }
  });
}

/** 一键清除全部本地数据（文档 4.4） */
export async function clearAll(): Promise<void> {
  await navigator.locks.request('vesper:settings', () =>
    navigator.locks.request('vesper:count', () =>
      navigator.locks.request(STATS_KEY, () =>
        navigator.locks.request(MAPPING_HISTORY_KEY, async () => {
          await navigator.locks.request(STABLE_VAULT_KEY, () =>
            chrome.storage.session.remove([
              LAST_MAPPING_KEY,
              STABLE_VAULT_KEY,
              'vesper:pendingInput',
              'vesper:pendingRestore',
              'vesper:workbenchSource',
              'vesper:sidepanelSource',
            ]),
          );
          await chrome.storage.local.clear();
          await ensureSeeded();
        }),
      ),
    ),
  );
}
