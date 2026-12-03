import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DETECTOR_LIST } from '../src/core/detectors';
import type { DetectorCategory } from '../src/core/types';
import {
  DEFAULT_LOCALE,
  LOCALE_LIST,
  LOCALE_MESSAGES,
  SUPPORTED_LOCALES,
  createTranslator,
  formatDateTime,
  formatNumber,
  formatPluralMessage,
  formatShortDate,
  getLocaleDirection,
  getMessages,
  resolveLocale,
  type LocaleCode,
  type PluralMessage,
} from '../src/i18n';
import { en } from '../src/i18n/locales/en';

const ROOT_DIR = path.resolve(__dirname, '..');

function isPluralObject(value: unknown): value is PluralMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'other' in value &&
    typeof (value as { other?: unknown }).other === 'string'
  );
}

function collectLeafEntries(
  obj: unknown,
  prefix = '',
): Array<{ path: string; value: string | PluralMessage }> {
  if (typeof obj === 'string' || isPluralObject(obj)) {
    return [{ path: prefix, value: obj }];
  }
  if (typeof obj !== 'object' || obj === null) return [];
  const entries: Array<{ path: string; value: string | PluralMessage }> = [];
  for (const key of Object.keys(obj as Record<string, unknown>).sort()) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    entries.push(...collectLeafEntries((obj as Record<string, unknown>)[key], nextPrefix));
  }
  return entries;
}

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{[A-Za-z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

function listSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

/** Remove JS/TS line & block comments without misparsing quote-delimited glob strings. */
function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length) {
        const cur = source[i]!;
        out += cur;
        if (cur === '\\' && i + 1 < source.length) {
          out += source[i + 1]!;
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

describe('i18n resource completeness and schema parity', () => {
  it('sets English as default locale and exposes all 10 native locale entries', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(SUPPORTED_LOCALES).toHaveLength(10);
    expect(LOCALE_LIST.map((item) => item.code)).toEqual([...SUPPORTED_LOCALES]);
    expect(new Set(LOCALE_LIST.map((item) => item.nativeName)).size).toBe(SUPPORTED_LOCALES.length);
  });

  it('has exact key, leaf type, and placeholder parity across all supported locales', () => {
    const baseEntries = collectLeafEntries(en);
    const baseMap = new Map(baseEntries.map((entry) => [entry.path, entry.value]));

    for (const code of SUPPORTED_LOCALES) {
      const dict = LOCALE_MESSAGES[code];
      const entries = collectLeafEntries(dict);
      const entryMap = new Map(entries.map((entry) => [entry.path, entry.value]));

      expect([...entryMap.keys()], `Key mismatch for locale ${code}`).toEqual([...baseMap.keys()]);

      for (const [keyPath, baseValue] of baseMap) {
        const localValue = entryMap.get(keyPath);
        if (typeof baseValue === 'string') {
          expect(typeof localValue, `${code}.${keyPath} should be a string`).toBe('string');
          expect(
            (localValue as string).trim().length,
            `${code}.${keyPath} is empty`,
          ).toBeGreaterThan(0);
          expect(
            extractPlaceholders(localValue as string),
            `Placeholders mismatch in ${code}.${keyPath}`,
          ).toEqual(extractPlaceholders(baseValue));
        } else {
          expect(isPluralObject(localValue), `${code}.${keyPath} should be a PluralMessage`).toBe(
            true,
          );
          const expectedVars = extractPlaceholders(baseValue.other);
          const plural = localValue as PluralMessage;
          expect(plural.other.trim().length, `${code}.${keyPath}.other is empty`).toBeGreaterThan(
            0,
          );
          for (const branch of ['zero', 'one', 'two', 'few', 'many', 'other'] as const) {
            const branchText = plural[branch];
            if (branchText !== undefined) {
              expect(
                extractPlaceholders(branchText),
                `Placeholders mismatch in ${code}.${keyPath}.${branch}`,
              ).toEqual(expectedVars);
            }
          }
        }
      }
    }
  });

  it('covers every built-in detector and detector category in every locale', () => {
    const categories: DetectorCategory[] = ['credentials', 'personal', 'network'];
    for (const code of SUPPORTED_LOCALES) {
      const m = getMessages(code);
      for (const cat of categories) {
        expect(m.detectorCategories[cat]?.trim().length, `${code} category ${cat}`).toBeGreaterThan(
          0,
        );
      }
      for (const det of DETECTOR_LIST) {
        const info = m.detectors[det.id];
        expect(info?.name.trim().length, `${code} detector ${det.id} name`).toBeGreaterThan(0);
        expect(
          info?.description.trim().length,
          `${code} detector ${det.id} description`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('contains no unintended hardcoded CJK UI literals in src/ or entrypoints/', () => {
    const dirs = [path.join(ROOT_DIR, 'src'), path.join(ROOT_DIR, 'entrypoints')];
    const allowlistFiles = new Set([
      // Core CJK secret/passport/mnemonic regex matchers intentionally recognize Chinese labels in user text.
      path.join(ROOT_DIR, 'src/core/detectors.ts'),
    ]);
    const offending: string[] = [];

    for (const dir of dirs) {
      for (const file of listSourceFiles(dir)) {
        if (file.includes(`${path.sep}i18n${path.sep}locales${path.sep}`)) continue;
        if (allowlistFiles.has(file)) continue;
        const stripped = stripJsComments(fs.readFileSync(file, 'utf8'));
        const lines = stripped.split('\n');
        lines.forEach((line, idx) => {
          if (/[\u4e00-\u9fff]/.test(line)) {
            offending.push(`${path.relative(ROOT_DIR, file)}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
    }

    expect(offending).toEqual([]);
  });
});

describe('i18n formatting, fallback, pluralization, and domain translation rules', () => {
  it('resolves unknown or missing locales strictly to English without navigator sniffing', () => {
    expect(resolveLocale(undefined)).toBe('en');
    expect(resolveLocale('')).toBe('en');
    expect(resolveLocale('fr-CA')).toBe('en');
    expect(resolveLocale('ar-SA')).toBe('en');
    expect(resolveLocale('ja')).toBe('ja');
    expect(resolveLocale('zh-CN')).toBe('zh-CN');
  });

  it('handles CLDR plural rules across English, Japanese, and Russian', () => {
    const enTr = createTranslator('en');
    expect(enTr.pluralMessage(enTr.m.content.toastDesensitized, 1)).toBe('Vesper redacted 1 item');
    expect(enTr.pluralMessage(enTr.m.content.toastDesensitized, 3)).toBe('Vesper redacted 3 items');

    const jaTr = createTranslator('ja');
    expect(jaTr.pluralMessage(jaTr.m.content.toastDesensitized, 1)).toContain('1');

    const ruTr = createTranslator('ru');
    expect(ruTr.pluralMessage(ruTr.m.options.ruleTestHits, 1)).toBe('1 совпадение');
    expect(ruTr.pluralMessage(ruTr.m.options.ruleTestHits, 2)).toBe('2 совпадения');
    expect(ruTr.pluralMessage(ruTr.m.options.ruleTestHits, 5)).toBe('5 совпадений');
    expect(ruTr.pluralMessage(ruTr.m.options.ruleTestHits, 21)).toBe('21 совпадение');
    expect(formatPluralMessage('ru', ruTr.m.options.ruleTestHits, 25)).toBe('25 совпадений');
  });

  it('formats numbers, short dates, timestamps, and RTL/LTR directions', () => {
    expect(formatNumber('en', 1234)).toBe('1,234');
    expect(formatNumber('de', 1234)).toMatch(/1\.?234/);
    expect(formatShortDate('en', '2026-05-09')).toContain('5');
    expect(formatShortDate('de', '2026-05-09')).toContain('9');
    expect(formatDateTime('en', new Date('2026-05-09T14:30:00Z')).length).toBeGreaterThan(0);

    expect(getLocaleDirection('en')).toBe('ltr');
    expect(getLocaleDirection('zh-CN')).toBe('ltr');
    expect(getLocaleDirection('ar')).toBe('rtl');
    expect(getLocaleDirection('ar-EG')).toBe('rtl');
    expect(getLocaleDirection('he')).toBe('rtl');
    expect(getLocaleDirection('fa')).toBe('rtl');
    expect(getLocaleDirection('ur')).toBe('rtl');
  });

  it('localizes built-in rule and default scheme names while preserving custom user names', () => {
    const locales: LocaleCode[] = ['en', 'zh-CN', 'ja', 'ru'];
    const expectedEmailNames: Record<LocaleCode, string> = {
      en: 'Email Address',
      'zh-CN': '邮箱',
      ja: 'メールアドレス',
      ru: 'Электронная почта',
      'zh-TW': '電子郵件',
      ko: '이메일 주소',
      fr: 'Adresse e-mail',
      de: 'E-Mail-Adresse',
      es: 'Correo electrónico',
      pt: 'Endereço de e-mail',
    };

    for (const loc of locales) {
      const tr = createTranslator(loc);
      expect(tr.ruleDisplayName({ type: 'builtin', pattern: 'email', name: 'Email Address' })).toBe(
        expectedEmailNames[loc],
      );
      expect(tr.ruleDisplayName({ type: 'builtin', pattern: 'email', name: '邮箱' })).toBe(
        expectedEmailNames[loc],
      );
      expect(
        tr.ruleDisplayName({ type: 'builtin', pattern: 'email', name: 'My Custom Email Rule' }),
      ).toBe('My Custom Email Rule');
      expect(tr.ruleDisplayName({ type: 'keyword', pattern: '星辰科技', name: '内部项目词' })).toBe(
        '内部项目词',
      );
      expect(tr.schemeDisplayName({ isDefault: true, name: 'Default Scheme' })).toBe(
        tr.m.options.defaultSchemeName,
      );
      expect(tr.schemeDisplayName({ isDefault: true, name: '默认方案' })).toBe(
        tr.m.options.defaultSchemeName,
      );
      expect(tr.schemeDisplayName({ isDefault: true, name: 'Work Security Policy' })).toBe(
        'Work Security Policy',
      );
    }
  });
});
