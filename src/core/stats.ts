/**
 * 本地匿名脱敏统计聚合（纯 TS，无浏览器 API 依赖）。
 *
 * 隐私红线：
 * - 仅按自然日聚合匿名计数（日期、站点域名、内置检测器 ID 或「自定义规则」分类）。
 * - 绝不存储任何敏感原文、首尾字符、完整 URL、精确时间戳或自定义规则名称。
 * - 滚动保留最近 30 天。
 */
import { getDetector } from './detectors';
import type { Rule } from './types';

export const STATS_RETENTION_DAYS = 30;
export const WORKBENCH_SITE_KEY = '__workbench__';
export const CUSTOM_RULE_KEY = '__custom__';

export interface DailyStatsBucket {
  /** 脱敏次数（按粘贴拦截 / 工作台复制次数计） */
  redactions: number;
  /** 命中敏感项总数 */
  hits: number;
  /** 按站点域名聚合的脱敏次数 */
  sites: Record<string, number>;
  /** 按检测器类型聚合的命中条数（内置检测器 ID 或 CUSTOM_RULE_KEY） */
  rules: Record<string, number>;
}

export interface StatsStore {
  /** key 为本地自然日 'YYYY-MM-DD' */
  days: Record<string, DailyStatsBucket>;
}

export interface StatsEventInput {
  /** 本地自然日 'YYYY-MM-DD' */
  date: string;
  /** 站点域名或 WORKBENCH_SITE_KEY */
  site: string;
  /** ruleStatsKey -> 命中条数 */
  ruleHits: Record<string, number>;
}

export interface DailySeriesPoint {
  date: string;
  /** 简短日期标签（MM/DD） */
  label: string;
  redactions: number;
  hits: number;
}

export interface RankedItem {
  key: string;
  count: number;
  /** 占榜首的比例（0..1），用于横向条形图宽度 */
  ratio: number;
}

export interface AggregatedStats {
  rangeDays: 7 | 30;
  series: DailySeriesPoint[];
  totalRedactions: number;
  totalHits: number;
  activeDays: number;
  topRules: RankedItem[];
  topSites: RankedItem[];
}

export function createEmptyStatsStore(): StatsStore {
  return { days: {} };
}

/** 格式化本地自然日 YYYY-MM-DD */
export function localDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseDateKey(dateKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    return null;
  }
  return dt;
}

function shiftDays(base: Date, deltaDays: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
}

/** 仅保留一级/子域 hostname，去除协议、路径、查询参数、端口与 www. */
export function normalizeStatsSite(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === WORKBENCH_SITE_KEY) return WORKBENCH_SITE_KEY;
  let host = trimmed;
  if (host.includes('://')) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      return WORKBENCH_SITE_KEY;
    }
  } else {
    host = host.split(/[/?#:]/)[0] ?? '';
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!host || !/^[a-z0-9.-]+$/.test(host)) return WORKBENCH_SITE_KEY;
  return host;
}

/**
 * 将规则映射为匿名统计维度：
 * - 内置检测器 → 检测器 ID（如 'email'、'openai_key'）
 * - 自定义规则 / 快速脱敏词 / 未知规则 → CUSTOM_RULE_KEY（绝不落盘规则名或词本身）
 */
export function resolveRuleStatsKey(rule: Pick<Rule, 'type' | 'pattern'> | undefined): string {
  if (rule?.type === 'builtin' && getDetector(rule.pattern)) {
    return rule.pattern;
  }
  return CUSTOM_RULE_KEY;
}

function sanitizeRuleKey(key: string): string {
  if (key === CUSTOM_RULE_KEY || getDetector(key)) return key;
  return CUSTOM_RULE_KEY;
}

/** 裁剪超出保留期的旧日期桶 */
export function pruneStatsStore(
  store: StatsStore,
  anchorDate: string,
  retentionDays: number = STATS_RETENTION_DAYS,
): StatsStore {
  const anchor = parseDateKey(anchorDate);
  if (!anchor) return { days: { ...store.days } };
  const cutoffKey = localDateKey(shiftDays(anchor, -(retentionDays - 1)));
  const days: Record<string, DailyStatsBucket> = {};
  for (const [key, bucket] of Object.entries(store.days)) {
    if (key >= cutoffKey && key <= anchorDate && parseDateKey(key)) {
      days[key] = bucket;
    }
  }
  return { days };
}

/** 记录一次脱敏事件（纯函数，返回新的 StatsStore） */
export function recordStatsEvent(
  store: StatsStore | undefined,
  event: StatsEventInput,
): StatsStore {
  if (!parseDateKey(event.date)) {
    return store ? { days: { ...store.days } } : createEmptyStatsStore();
  }
  const base = store ? { days: { ...store.days } } : createEmptyStatsStore();
  const prev = base.days[event.date];
  const nextBucket: DailyStatsBucket = {
    redactions: (prev?.redactions ?? 0) + 1,
    hits: prev?.hits ?? 0,
    sites: { ...(prev?.sites ?? {}) },
    rules: { ...(prev?.rules ?? {}) },
  };

  const site = normalizeStatsSite(event.site);
  nextBucket.sites[site] = (nextBucket.sites[site] ?? 0) + 1;

  for (const [rawKey, rawCount] of Object.entries(event.ruleHits)) {
    const count = Math.floor(rawCount);
    if (!Number.isFinite(count) || count <= 0) continue;
    const key = sanitizeRuleKey(rawKey);
    nextBucket.rules[key] = (nextBucket.rules[key] ?? 0) + count;
    nextBucket.hits += count;
  }

  base.days[event.date] = nextBucket;
  return pruneStatsStore(base, event.date);
}

function rankTop(counts: Record<string, number>, limit = 5): RankedItem[] {
  const entries = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
  const max = entries[0]?.[1] ?? 0;
  return entries.map(([key, count]) => ({
    key,
    count,
    ratio: max > 0 ? count / max : 0,
  }));
}

/** 聚合最近 7 天或 30 天的看板数据 */
export function aggregateStats(
  store: StatsStore | undefined,
  rangeDays: 7 | 30,
  todayDate: Date = new Date(),
): AggregatedStats {
  const daysMap = store?.days ?? {};
  const series: DailySeriesPoint[] = [];
  const ruleTotals: Record<string, number> = {};
  const siteTotals: Record<string, number> = {};
  let totalRedactions = 0;
  let totalHits = 0;
  let activeDays = 0;

  for (let offset = rangeDays - 1; offset >= 0; offset -= 1) {
    const dt = shiftDays(todayDate, -offset);
    const date = localDateKey(dt);
    const label = `${dt.getMonth() + 1}/${dt.getDate()}`;
    const bucket = daysMap[date];
    const redactions = bucket?.redactions ?? 0;
    const hits = bucket?.hits ?? 0;

    series.push({ date, label, redactions, hits });
    if (redactions > 0) activeDays += 1;
    totalRedactions += redactions;
    totalHits += hits;

    if (bucket) {
      for (const [k, v] of Object.entries(bucket.rules)) {
        if (v > 0) ruleTotals[k] = (ruleTotals[k] ?? 0) + v;
      }
      for (const [k, v] of Object.entries(bucket.sites)) {
        if (v > 0) siteTotals[k] = (siteTotals[k] ?? 0) + v;
      }
    }
  }

  return {
    rangeDays,
    series,
    totalRedactions,
    totalHits,
    activeDays,
    topRules: rankTop(ruleTotals, 5),
    topSites: rankTop(siteTotals, 5),
  };
}
