import type { BuiltinDetectorId, DetectorCategory, Rule, Scheme } from '../core/types';
import { LOCALE_LIST, LOCALE_MESSAGES, type Messages } from './locales';
import { en } from './locales/en';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  type LocaleCode,
  type LocaleDirection,
  type MessageLeaf,
  type PluralMessage,
} from './types';

const RTL_LANG_PREFIXES = new Set([
  'ar',
  'arc',
  'ckb',
  'dv',
  'fa',
  'ha',
  'he',
  'iw',
  'khw',
  'ks',
  'ku',
  'ps',
  'sd',
  'syr',
  'ug',
  'ur',
  'yi',
]);

const LOCALE_DIR_MAP: Record<LocaleCode, LocaleDirection> = Object.fromEntries(
  LOCALE_LIST.map((item) => [item.code, item.dir]),
) as Record<LocaleCode, LocaleDirection>;

export function isSupportedLocale(value: unknown): value is LocaleCode {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Resolve stored/requested locale to a supported locale.
 * Always falls back to English ('en') and never sniffs navigator/OS language.
 */
export function resolveLocale(value?: unknown): LocaleCode {
  return isSupportedLocale(value) ? value : DEFAULT_LOCALE;
}

export function getLocaleDirection(locale: string): LocaleDirection {
  if (isSupportedLocale(locale)) return LOCALE_DIR_MAP[locale];
  const base = locale.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return RTL_LANG_PREFIXES.has(base) ? 'rtl' : 'ltr';
}

function isPluralMessage(value: unknown): value is PluralMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { other?: unknown }).other === 'string'
  );
}

function mergeWithFallback<T>(target: T, fallback: T): T {
  if (typeof fallback === 'string') {
    return (typeof target === 'string' && target.length > 0 ? target : fallback) as T;
  }
  if (isPluralMessage(fallback)) {
    const tPlural = isPluralMessage(target) ? target : ({} as Partial<PluralMessage>);
    const merged: PluralMessage = {
      other: tPlural.other && tPlural.other.length > 0 ? tPlural.other : fallback.other,
    };
    for (const key of ['zero', 'one', 'two', 'few', 'many'] as const) {
      const val = tPlural[key] ?? fallback[key];
      if (typeof val === 'string' && val.length > 0) merged[key] = val;
    }
    return merged as T;
  }
  if (typeof fallback === 'object' && fallback !== null) {
    const out: Record<string, unknown> = {};
    const tObj = (typeof target === 'object' && target !== null ? target : {}) as Record<
      string,
      unknown
    >;
    for (const key of Object.keys(fallback as Record<string, unknown>)) {
      out[key] = mergeWithFallback(tObj[key], (fallback as Record<string, unknown>)[key]);
    }
    return out as T;
  }
  return fallback;
}

const RESOLVED_MESSAGES_CACHE = new Map<LocaleCode, Messages>();

export function getMessages(locale: LocaleCode = DEFAULT_LOCALE): Messages {
  const resolved = resolveLocale(locale);
  const cached = RESOLVED_MESSAGES_CACHE.get(resolved);
  if (cached) return cached;
  const result =
    resolved === DEFAULT_LOCALE ? en : mergeWithFallback(LOCALE_MESSAGES[resolved], en);
  RESOLVED_MESSAGES_CACHE.set(resolved, result);
  return result;
}

function getByPath(root: unknown, path: string): unknown {
  let cursor = root;
  for (const segment of path.split('.')) {
    if (typeof cursor !== 'object' || cursor === null || !(segment in cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

export function resolveMessageValue(locale: LocaleCode, path: string): MessageLeaf | undefined {
  const localVal = getByPath(LOCALE_MESSAGES[resolveLocale(locale)], path);
  if (typeof localVal === 'string' && localVal.length > 0) return localVal;
  if (isPluralMessage(localVal) && localVal.other.length > 0) return localVal;
  const fallbackVal = getByPath(en, path);
  if (typeof fallbackVal === 'string' && fallbackVal.length > 0) return fallbackVal;
  if (isPluralMessage(fallbackVal) && fallbackVal.other.length > 0) return fallbackVal;
  return undefined;
}

export function formatNumber(locale: LocaleCode, value: number): string {
  try {
    return new Intl.NumberFormat(locale).format(value);
  } catch {
    return String(value);
  }
}

export function formatTemplate(
  template: string,
  params?: Record<string, string | number>,
  locale: LocaleCode = DEFAULT_LOCALE,
): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) => {
    if (!Object.hasOwn(params, key)) return match;
    const raw = params[key];
    return typeof raw === 'number' ? formatNumber(locale, raw) : String(raw);
  });
}

const PLURAL_RULES_CACHE = new Map<LocaleCode, Intl.PluralRules>();

function selectPluralCategory(locale: LocaleCode, count: number): Intl.LDMLPluralRule {
  let rules = PLURAL_RULES_CACHE.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    PLURAL_RULES_CACHE.set(locale, rules);
  }
  return rules.select(count);
}

export function formatPluralMessage(
  locale: LocaleCode,
  msg: PluralMessage,
  count: number,
  params?: Record<string, string | number>,
): string {
  const resolvedLocale = resolveLocale(locale);
  const category = selectPluralCategory(resolvedLocale, count);
  const template =
    (count === 0 && msg.zero) || msg[category as keyof PluralMessage] || msg.other || '';
  return formatTemplate(template, { count, ...params }, resolvedLocale);
}

export function formatShortDate(locale: LocaleCode, dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(year, month - 1, day);
  if (Number.isNaN(dt.getTime())) return dateKey;
  try {
    return new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' }).format(dt);
  } catch {
    return `${month}/${day}`;
  }
}

export function formatDateTime(locale: LocaleCode, date: Date | number): string {
  const dt = typeof date === 'number' ? new Date(date) : date;
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(dt);
  } catch {
    return dt.toISOString();
  }
}

const KNOWN_BUILTIN_NAMES: Record<string, Set<string>> = {};
const KNOWN_DEFAULT_SCHEME_NAMES = new Set<string>();

for (const code of SUPPORTED_LOCALES) {
  const dict = LOCALE_MESSAGES[code];
  KNOWN_DEFAULT_SCHEME_NAMES.add(dict.options.defaultSchemeName);
  for (const [id, info] of Object.entries(dict.detectors)) {
    (KNOWN_BUILTIN_NAMES[id] ??= new Set()).add(info.name);
  }
}

const UNIVERSAL_SITE_NAMES: Record<string, string> = {
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'gemini.google.com': 'Gemini',
  'deepseek.com': 'DeepSeek',
  'kimi.com': 'Kimi',
  'copilot.microsoft.com': 'Copilot',
  'perplexity.ai': 'Perplexity',
  'poe.com': 'Poe',
  'you.com': 'You.com',
  'google.com': 'Google',
  'bing.com': 'Bing',
  'duckduckgo.com': 'DuckDuckGo',
  'deepl.com': 'DeepL',
};

export interface Translator {
  locale: LocaleCode;
  dir: LocaleDirection;
  m: Messages;
  text: (path: string, params?: Record<string, string | number>) => string;
  plural: (path: string, count: number, params?: Record<string, string | number>) => string;
  pluralMessage: (
    msg: PluralMessage,
    count: number,
    params?: Record<string, string | number>,
  ) => string;
  formatNumber: (value: number) => string;
  formatShortDate: (dateKey: string) => string;
  formatDateTime: (date: Date | number) => string;
  detectorName: (id: string) => string | undefined;
  detectorDescription: (id: string) => string | undefined;
  detectorCategoryLabel: (category: DetectorCategory) => string;
  siteDisplayName: (host: string, customName?: string) => string;
  ruleDisplayName: (rule: Pick<Rule, 'name' | 'type' | 'pattern'>) => string;
  schemeDisplayName: (scheme: Pick<Scheme, 'name' | 'isDefault'>) => string;
}

export function createTranslator(locale: LocaleCode = DEFAULT_LOCALE): Translator {
  const resolved = resolveLocale(locale);
  const dir = getLocaleDirection(resolved);
  const m = getMessages(resolved);
  const siteNames = m.siteNames as Record<string, string>;
  const detectors = m.detectors as Record<string, { name: string; description: string }>;

  const detectorName = (id: string) => detectors[id]?.name;
  const detectorDescription = (id: string) => detectors[id]?.description;

  return {
    locale: resolved,
    dir,
    m,
    text: (path, params) => {
      const val = resolveMessageValue(resolved, path);
      if (typeof val === 'string') return formatTemplate(val, params, resolved);
      if (isPluralMessage(val)) {
        const count = typeof params?.count === 'number' ? params.count : 0;
        return formatPluralMessage(resolved, val, count, params);
      }
      return path;
    },
    plural: (path, count, params) => {
      const val = resolveMessageValue(resolved, path);
      if (isPluralMessage(val)) return formatPluralMessage(resolved, val, count, params);
      if (typeof val === 'string') return formatTemplate(val, { count, ...params }, resolved);
      return path;
    },
    pluralMessage: (msg, count, params) => formatPluralMessage(resolved, msg, count, params),
    formatNumber: (value) => formatNumber(resolved, value),
    formatShortDate: (dateKey) => formatShortDate(resolved, dateKey),
    formatDateTime: (date) => formatDateTime(resolved, date),
    detectorName,
    detectorDescription,
    detectorCategoryLabel: (category) => m.detectorCategories[category],
    siteDisplayName: (host, customName) => {
      const trimmedCustom = customName?.trim();
      if (trimmedCustom) return trimmedCustom;
      const clean = host.trim().toLowerCase().replace(/\.$/, '').replace(/^\*\./, '');
      return siteNames[clean] ?? UNIVERSAL_SITE_NAMES[clean] ?? host;
    },
    ruleDisplayName: (rule) => {
      const trimmed = rule.name?.trim();
      if (rule.type === 'builtin') {
        const localized = detectorName(rule.pattern as BuiltinDetectorId);
        if (!trimmed || KNOWN_BUILTIN_NAMES[rule.pattern]?.has(trimmed)) {
          return localized || trimmed || rule.pattern.trim() || m.options.ruleUnnamed;
        }
        return trimmed;
      }
      return trimmed || rule.pattern?.trim() || m.options.ruleUnnamed;
    },
    schemeDisplayName: (scheme) => {
      const trimmed = scheme.name.trim();
      if (scheme.isDefault && (!trimmed || KNOWN_DEFAULT_SCHEME_NAMES.has(trimmed))) {
        return m.options.defaultSchemeName;
      }
      return scheme.name;
    },
  };
}
