/**
 * Vesper 脱敏引擎（VESPEER.md 第 5 节）——纯 TS，零浏览器 API 依赖。
 *
 * 硬性要求实现说明：
 * 1. 防二次替换：每次命中先置入内部令牌 （使用私用区字符编码索引），
 *    全部规则执行完毕后统一换成最终占位符；且所有替换回调检查
 *    "命中片段含令牌即跳过"，检测器正则亦排除令牌字符，双保险。
 * 2. 同值一致：numbered 模式每规则一个 Map(原值→占位符)+计数器；
 *    mask 为原值的纯函数，天然一致。
 * 3. 正则安全：构造失败抛错由上层（规则编辑器）捕获并提示；
 *    引擎不做全局超时，灾难性回溯风险由编辑器文案提示（文档 5.3）。
 * 4. 顺序即优先级：严格按 rules 数组顺序执行。
 * 5. numbered 占位符约定：模板中"独立的 n"（前后非字母数字）替换为编号，
 *    如 `[EMAIL_n]` → `[EMAIL_1]`。
 *
 * 隐私红线（文档第 8 节）：本文件禁止 console.log 打印原文/映射。
 */
import { getDetector } from './detectors';
import { createTokenAllocator, tokenKind, type TokenAllocator } from './tokenization';
import type { DesensitizeResult, Detector, Hit, ReplaceMode, Rule, Scheme } from './types';
import { zhCN } from '../i18n/zh-CN';

/** 解析规则展示名：优先使用用户配置的名称，历史未命名规则按检测器名或匹配内容兜底 */
export function resolveRuleName(rule: Pick<Rule, 'name' | 'type' | 'pattern'>): string {
  const trimmed = rule.name?.trim();
  if (trimmed) return trimmed;
  if (rule.type === 'builtin') {
    return getDetector(rule.pattern)?.name || rule.pattern.trim() || zhCN.options.ruleUnnamed;
  }
  return rule.pattern?.trim() || zhCN.options.ruleUnnamed;
}

const TOKEN_START = '\uE000';
const TOKEN_END = '\uE001';
const TOKEN_DIGIT = 0xe010;
const TOKEN_RE = /\uE000([\uE010-\uE019]+)\uE001/g;
const TOKEN_CHAR = /[\uE000\uE001\uE010-\uE019]/;

function encodeToken(index: number): string {
  const digits = String(index).replace(/\d/g, (digit) =>
    String.fromCharCode(TOKEN_DIGIT + Number(digit)),
  );
  return TOKEN_START + digits + TOKEN_END;
}

/** numbered 模板中的编号占位：独立的字母 n（如 [EMAIL_n] 中的 n） */
const NUMBER_SLOT_RE = /(?<![A-Za-z0-9])n(?![A-Za-z0-9])/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** mask 模式：保留首尾，中间用 * 填充（星数=隐藏长度，最少 3 个，防短值信息泄露） */
export function maskValue(
  value: string,
  keep: { head: number; tail: number } = { head: 1, tail: 1 },
  keepDomain = false,
): string {
  if (keepDomain && value.includes('@')) {
    const at = value.indexOf('@');
    const local = value.slice(0, at);
    const domain = value.slice(at);
    return maskValue(local, keep, false) + domain;
  }
  const head = Math.max(0, Math.trunc(keep.head) || 0);
  const tail = Math.max(0, Math.trunc(keep.tail) || 0);
  if (value.length <= head + tail) {
    return '*'.repeat(Math.max(3, value.length));
  }
  const hidden = value.length - head - tail;
  return value.slice(0, head) + '*'.repeat(Math.max(3, hidden)) + value.slice(value.length - tail);
}

interface CompiledPattern {
  regex: RegExp;
  group?: number;
  validator?: Detector['validator'];
}

/** 编译单条规则为可执行正则；非法正则在此抛错（编辑器保存前试跑捕获） */
function compileRule(rule: Rule): CompiledPattern[] {
  switch (rule.type) {
    case 'keyword': {
      if (!rule.pattern) return [];
      let src = escapeRegExp(rule.pattern);
      if (rule.wholeWord) {
        // 自绘词边界：\b 对中文无效，改用字母数字下划线断言
        src = `(?<![A-Za-z0-9_])${src}(?![A-Za-z0-9_])`;
      }
      const flags = rule.caseSensitive ? 'g' : 'gi';
      return [{ regex: new RegExp(src, flags) }];
    }
    case 'regex': {
      if (!rule.pattern) return [];
      let flags = rule.regexFlags ?? 'g';
      if (!flags.includes('g')) flags += 'g';
      return [{ regex: new RegExp(rule.pattern, flags) }];
    }
    case 'builtin': {
      const det = getDetector(rule.pattern);
      if (!det) throw new Error(`未知内置检测器: ${rule.pattern}`);
      return det.patterns.map((p) => ({
        regex: new RegExp(p.source, p.flags),
        group: p.group,
        validator: det.validator,
      }));
    }
  }
}

function acceptedValue(args: unknown[], { group, validator }: CompiledPattern): string | undefined {
  const value = args[group ?? 0] as string | undefined;
  if (!value || TOKEN_CHAR.test(args[0] as string) || validator?.(value) === false) return;
  return value;
}

/** 展开 regex 规则的 fixed 模板中的 $$、$<name> 与 $1..$99 等捕获组引用 */
function expandTemplate(template: string, args: unknown[]): string {
  const lastArg = args.at(-1);
  const namedGroups =
    lastArg != null && typeof lastArg === 'object'
      ? (lastArg as Record<string, string | undefined>)
      : null;
  const lastCapture = args.length - (namedGroups ? 4 : 3);
  return template.replace(/\$\$|\$<([^>]+)>|\$(\d{1,2})/g, (match, name?: string, d?: string) => {
    if (match === '$$') return '$';
    if (name !== undefined) {
      if (!namedGroups) return match;
      return typeof namedGroups[name] === 'string' ? namedGroups[name]! : '';
    }
    if (!d) return match;
    const twoDigit = Number(d);
    if (d.length === 2) {
      if (twoDigit >= 1 && twoDigit <= lastCapture) {
        const v = args[twoDigit];
        return typeof v === 'string' ? v : '';
      }
      const oneDigit = Number(d[0]);
      if (oneDigit >= 1 && oneDigit <= lastCapture) {
        const v = args[oneDigit];
        return (typeof v === 'string' ? v : '') + d[1]!;
      }
      return match;
    }
    if (twoDigit >= 1 && twoDigit <= lastCapture) {
      const v = args[twoDigit];
      return typeof v === 'string' ? v : '';
    }
    return match;
  });
}

export function desensitize(
  text: string,
  scheme: Scheme,
  strict = false,
  review = false,
  allocator?: TokenAllocator,
): DesensitizeResult {
  const start = Date.now();
  if (!text || !scheme?.enabled) {
    return { output: text ?? '', hits: [], mapping: {}, durationMs: 0 };
  }

  // Preserve any literal token-shaped input by assigning it a token of its own.
  const literals: string[] = [];
  let current = text.includes(TOKEN_START)
    ? text.replace(TOKEN_RE, (literal) => {
        literals.push(literal);
        return encodeToken(literals.length - 1);
      })
    : text;
  const hits: Hit[] = [];
  const alternatives: Hit[] = [];
  const mapping = new Map<string, string>();
  const ambiguous = new Set<string>();

  for (const rule of scheme.rules) {
    if (!rule.enabled) continue;
    const ruleName = resolveRuleName(rule);

    // numbered 模式的同值一致缓存（每规则独立编号空间）
    const numberedCache = new Map<string, string>();
    let counter = 0;

    let compiled: CompiledPattern[];
    try {
      compiled = compileRule(rule);
    } catch (error) {
      if (strict) throw error;
      continue;
    }

    function replacement(original: string, args: unknown[]): string {
      let finalText: string;
      switch (rule.mode) {
        case 'fixed': {
          finalText =
            rule.type === 'regex' ? expandTemplate(rule.replacement, args) : rule.replacement;
          break;
        }
        case 'numbered': {
          const cached = numberedCache.get(original);
          if (cached != null) {
            finalText = cached;
          } else {
            counter += 1;
            const template =
              rule.replacement ||
              (rule.type === 'builtin' ? getDetector(rule.pattern)?.defaultReplacement : '') ||
              '[MASKED_n]';
            finalText = template.replace(NUMBER_SLOT_RE, String(counter));
            numberedCache.set(original, finalText);
          }
          break;
        }
        case 'stable':
          return (allocator ??= createTokenAllocator(text)).allocate(
            rule.id,
            original,
            tokenKind(rule),
          );
        case 'mask': {
          finalText = maskValue(original, rule.maskKeep, rule.maskKeepDomain);
          break;
        }
      }

      return finalText;
    }

    function captureOffset(group: number | undefined, args: unknown[]): number {
      return group === undefined
        ? 0
        : args
            .slice(1, group)
            .reduce<number>((length, value) => length + String(value ?? '').length, 0);
    }

    const mayHideMatches = hits.length > 0 || literals.length > 0 || compiled.length > 1;
    for (const pattern of compiled) {
      const { regex, group } = pattern;
      regex.lastIndex = 0;
      current = current.replace(regex, (...args: unknown[]) => {
        const full = args[0] as string;
        const original = acceptedValue(args, pattern);
        if (!original) return full;
        const finalText = replacement(original, args);

        // 还原映射：仅 numbered / fixed 且可逆（文档 4.7）；mask 不可逆不入表
        if (
          rule.mode !== 'mask' &&
          rule.mode !== 'stable' &&
          finalText &&
          !ambiguous.has(finalText)
        ) {
          const existing = mapping.get(finalText);
          if (existing === undefined) mapping.set(finalText, original);
          else if (existing !== original) {
            mapping.delete(finalText);
            ambiguous.add(finalText);
          }
        }

        const hitIndex = hits.length;
        hits.push({
          ruleId: rule.id,
          ruleName,
          original,
          replaced: finalText,
          index: -1, // 最终 pass 统一回填
          sourceIndex: -1,
          ...(rule.mode === 'stable' && { stable: true as const }),
        });
        const token = encodeToken(literals.length + hitIndex);

        if (group != null) {
          // 部分替换：只换掉捕获组，保留前后文
          // Built-in capture groups replace a value after the preceding prefix groups.
          const offset = captureOffset(group, args);
          return full.slice(0, offset) + token + full.slice(offset + original.length);
        }
        return token;
      });
    }
    // Scan the original once per pattern so rules hidden by an earlier token can
    // protect the same region if the winning instance is later excluded.
    if (review && mayHideMatches) {
      // A lookaround may capture text outside the replacement span. On the original
      // text that capture could contain a value still protected by another rule.
      const externalCapture =
        rule.type === 'regex' &&
        rule.mode === 'fixed' &&
        /\(\?<?[=!]/.test(rule.pattern) &&
        /\$(?:\d|<)/.test(rule.replacement);
      for (const pattern of compiled) {
        const { regex, group } = pattern;
        regex.lastIndex = 0;
        text.replace(regex, (...args: unknown[]) => {
          const full = args[0] as string;
          const original = acceptedValue(args, pattern);
          if (!original) return full;
          const hasNamedGroups = typeof args.at(-1) === 'object';
          const offset = args.at(hasNamedGroups ? -3 : -2) as number;
          alternatives.push({
            ruleId: rule.id,
            ruleName,
            original,
            replaced: externalCapture ? '[MASKED]' : replacement(original, args),
            sourceIndex: offset + captureOffset(group, args),
            index: -1,
            reversible: !externalCapture && rule.mode !== 'mask' && rule.mode !== 'stable',
            ...(rule.mode === 'stable' && { stable: true as const }),
          });
          return full;
        });
      }
    }
  }

  if (hits.length === 0 && literals.length === 0) {
    return { output: text, hits: [], mapping: {}, durationMs: Date.now() - start };
  }

  // 统一回填：令牌 → 最终占位符，同时计算每个命中在输出中的下标
  const chunks: string[] = [];
  let outputLength = 0;
  let sourceLength = 0;
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(current)) !== null) {
    let index = 0;
    for (const digit of m[1]!) index = index * 10 + digit.charCodeAt(0) - TOKEN_DIGIT;
    if (m.index > last) {
      const prefix = current.slice(last, m.index);
      chunks.push(prefix);
      outputLength += prefix.length;
      sourceLength += prefix.length;
    }
    if (index < literals.length) {
      const lit = literals[index]!;
      chunks.push(lit);
      outputLength += lit.length;
      sourceLength += lit.length;
    } else {
      const hitIndex = index - literals.length;
      const hit = hits[hitIndex]!;
      hit.index = outputLength;
      hit.sourceIndex = sourceLength;
      sourceLength += hit.original.length;
      const rep = hit.replaced;
      chunks.push(rep);
      outputLength += rep.length;
    }
    last = m.index + m[0].length;
  }
  if (last < current.length) chunks.push(current.slice(last));
  const output = chunks.join('');

  hits.sort((a, b) => a.index - b.index);
  const identity = (hit: Hit) => JSON.stringify([hit.ruleId, hit.sourceIndex, hit.original.length]);
  const seen = new Set(alternatives.length ? hits.map(identity) : []);
  return {
    output,
    hits,
    mapping: Object.fromEntries(mapping),
    durationMs: Date.now() - start,
    ...(review && {
      alternatives: alternatives.filter((hit) => {
        const key = identity(hit);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }),
    }),
  };
}

/** 快捷切换规则替换方式时，自动补全空替换文本或同步默认占位符（如 [EMAIL_n] ↔ [EMAIL]） */
export function applyRuleModeChange(rule: Rule, mode: ReplaceMode): Rule {
  if (rule.mode === mode) return rule;
  const det = rule.type === 'builtin' ? getDetector(rule.pattern) : undefined;
  const numberedDefault = det?.defaultReplacement ?? '[MASKED_n]';
  const fixedDefault = numberedDefault.replace(/_n(?=\]|$)/, '');
  let replacement = rule.replacement;
  if (mode === 'numbered') {
    if (!replacement.trim() || replacement === fixedDefault) {
      replacement = numberedDefault;
    }
  } else if (mode === 'fixed') {
    if (!replacement.trim() || replacement === numberedDefault) {
      replacement = fixedDefault;
    }
  }
  return { ...rule, mode, replacement };
}

/** 规则测试台用：用单条规则对样本文本试跑（非法正则直接向上抛错给编辑器提示；已停用规则也强制启用测试） */
export function testRule(sample: string, rule: Rule): DesensitizeResult {
  const activeRule: Rule = { ...rule, enabled: true };
  // 先编译一次以便尽早抛出语法错误
  compileRule(activeRule);
  const scheme: Scheme = {
    id: '__test__',
    name: '__test__',
    isDefault: false,
    enabled: true,
    rules: [activeRule],
    createdAt: 0,
    updatedAt: 0,
  };
  return desensitize(sample, scheme);
}
