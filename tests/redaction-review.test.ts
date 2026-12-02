import { describe, expect, it } from 'vitest';
import { desensitize, resolveRuleName } from '../src/core/engine';
import { RedactionReview, REVIEW_PAGE_SIZE } from '../src/core/redaction-review';
import { acceptedStableTokens } from '../src/core/tokenization';
import type { Rule, Scheme } from '../src/core/types';
import { mergeLineRects } from '../src/ui/redaction-gutter';
import { mapTextOffset } from '../src/ui/sync-scroll';

function keyword(pattern: string, replacement: string, id = pattern): Rule {
  return { id, type: 'keyword', enabled: true, name: id, pattern, replacement, mode: 'fixed' };
}

function review(text: string, rules: Rule[]) {
  const scheme: Scheme = {
    id: 'test',
    name: 'test',
    isDefault: true,
    enabled: true,
    rules,
    createdAt: 0,
    updatedAt: 0,
  };
  return new RedactionReview(text, desensitize(text, scheme, true, true));
}

describe('redaction review', () => {
  it('restores only one instance and preserves its choice across a rule toggle', () => {
    const r = review('猫 | 猫 | 猫', [keyword('猫', '[CAT]')]);
    r.toggleEntry(1);
    expect(r.result.output).toBe('[CAT] | 猫 | [CAT]');
    expect(r.result.hits.map(({ index, sourceIndex }) => [index, sourceIndex])).toEqual([
      [0, 0],
      [12, 8],
    ]);
    expect(r.result.mapping).toEqual({ '[CAT]': '猫' });
    r.toggleRule('猫');
    expect(r.result.output).toBe('猫 | 猫 | 猫');
    expect(r.result.mapping).toEqual({});
    r.toggleRule('猫');
    expect(r.result.output).toBe('[CAT] | 猫 | [CAT]');
    r.toggleEntry(1);
    expect(r.result.output).toBe('[CAT] | [CAT] | [CAT]');
  });

  it('promotes equal and nested matches and preserves surviving instances', () => {
    const r = review('abcdef abcdef', [
      keyword('abcdef', '[WIDE]'),
      keyword('abcdef', '[EQUAL]', 'equal'),
      keyword('bcde', '[NARROW]'),
    ]);
    r.toggleEntry(0);
    expect(r.result.output).toBe('[EQUAL] [WIDE]');
    r.toggleRule('equal');
    expect(r.result.output).toBe('a[NARROW]f [WIDE]');
    r.toggleRule('bcde');
    expect(r.result.output).toBe('abcdef [WIDE]');
    expect(r.active.size).toBe(1);
  });

  it('masks the uncovered parts of a competing match without rewriting another replacement', () => {
    const r = review('abcDef ghi', [
      keyword('abc', 'A'),
      keyword('Def', 'B'),
      keyword('bcDef ghi', 'C'),
    ]);
    r.toggleRule('abc');
    expect(r.result.output).toBe('a[MASKED]B[MASKED]');
    expect(r.active.size).toBe(2);
    r.toggleRule('Def');
    expect(r.result.output).toBe('aC');
    r.toggleRule('bcDef ghi');
    expect(r.result.output).toBe('abcDef ghi');
  });

  it('never copies a lookaround capture from a still-protected range', () => {
    const r = review('secret-foo', [
      keyword('secret', '[S]'),
      keyword('foo', '[F]'),
      { ...keyword('(?<=(secret)-)foo', '$1', 'lookbehind'), type: 'regex' },
    ]);
    r.toggleRule('foo');
    expect(r.result.output).toBe('[S]-[MASKED]');
    expect(r.result.mapping).toEqual({ '[S]': 'secret' });
  });

  it('does not renumber surviving replacements and retains literal token-shaped input', () => {
    const literal = '\uE000\uE010\uE001';
    const r = review(literal + ' Alice Bob Alice', [
      { ...keyword('Alice|Bob', '[N_n]', 'names'), type: 'regex', mode: 'numbered' },
    ]);
    r.toggleEntry(0);
    expect(r.result.output).toBe(literal + ' Alice [N_2] [N_1]');
    expect(r.result.mapping).toEqual({ '[N_1]': 'Alice', '[N_2]': 'Bob' });
  });

  it('retains complete matches and can edit an item after hundreds of pages', () => {
    const long = '秘密'.repeat(200);
    const count = 12_501;
    const r = review((long + '\n').repeat(count), [keyword(long, '[X]')]);
    expect(r.entries).toHaveLength(count);
    const last = r.entries.slice(250 * REVIEW_PAGE_SIZE)[0]!;
    expect(last.hit.original).toBe(long);
    r.toggleEntry(last.id);
    expect(r.result.output).toBe('[X]\n'.repeat(count - 1) + long + '\n');
  });
});

describe('scroll offsets', () => {
  it('maps contractions, deletions and expansions in both directions', () => {
    const edits = [
      { source: 4, sourceLength: 12, target: 4, targetLength: 4 },
      { source: 20, sourceLength: 2, target: 12, targetLength: 0 },
      { source: 30, sourceLength: 2, target: 20, targetLength: 8 },
    ];
    expect(mapTextOffset(2, edits)).toBe(2);
    expect(mapTextOffset(10, edits)).toBe(6);
    expect(mapTextOffset(21, edits)).toBe(12);
    expect(mapTextOffset(12, edits, true)).toBe(22);
    expect(mapTextOffset(24, edits, true)).toBe(31);
    expect(mapTextOffset(45, edits)).toBe(41);
    expect(mapTextOffset(41, edits, true)).toBe(45);
  });
});

describe('stable review candidates', () => {
  it('selects only retained tokens after undo and full overlap promotion', () => {
    const r = review('Alice Alice', [
      { ...keyword('Alice', '', 'primary'), mode: 'stable' },
      { ...keyword('Alice', '', 'alternative'), mode: 'stable' },
    ]);
    const selected = () => acceptedStableTokens(r.result.hits);
    const [primary] = selected();
    expect(primary?.ruleId).toBe('primary');
    expect(r.result.alternatives?.filter(({ stable }) => stable)).toHaveLength(2);
    r.toggleEntry(0);
    const [alternative, surviving] = selected();
    expect(alternative?.ruleId).toBe('alternative');
    expect(surviving).toEqual(primary);
    expect(alternative?.token).not.toBe(primary?.token);
    expect(r.result.mapping).toEqual({});
    r.toggleRule('primary');
    expect(selected()).toEqual([alternative]);
    r.toggleRule('alternative');
    expect(selected()).toEqual([]);
    expect(r.result.output).toBe('Alice Alice');
  });

  it('does not assign a stable entry to a partially uncovered alternative', () => {
    const r = review('abcDef ghi', [
      keyword('abc', 'A'),
      keyword('Def', 'B'),
      { ...keyword('bcDef ghi', '', 'alternate'), mode: 'stable' },
    ]);
    r.toggleRule('abc');
    expect(r.result.output).toBe('a[MASKED]B[MASKED]');
    expect(acceptedStableTokens(r.result.hits)).toEqual([]);
    expect(r.result.mapping).toEqual({ B: 'Def' });
  });
});

describe('rule name resolution and legacy fallback', () => {
  it('resolves explicit names and falls back cleanly for legacy unnamed rules', () => {
    expect(resolveRuleName({ name: '  项目代号  ', type: 'keyword', pattern: 'Apollo' })).toBe(
      '项目代号',
    );
    expect(resolveRuleName({ name: '', type: 'keyword', pattern: '内部项目' })).toBe('内部项目');
    expect(resolveRuleName({ name: '   ', type: 'regex', pattern: 'EMP-\\d+' })).toBe('EMP-\\d+');
    expect(resolveRuleName({ name: '', type: 'builtin', pattern: 'email' })).toBe('邮箱');
    expect(resolveRuleName({ name: '', type: 'keyword', pattern: '' })).toBe('未命名规则');
  });

  it('populates resolved rule names in engine hits and RedactionReview rules', () => {
    const legacyKeyword: Rule = {
      id: 'legacy-kw',
      type: 'keyword',
      enabled: true,
      name: '',
      pattern: '星辰科技',
      replacement: '[ORG]',
      mode: 'fixed',
    };
    const legacyBuiltin: Rule = {
      id: 'legacy-email',
      type: 'builtin',
      enabled: true,
      name: '   ',
      pattern: 'email',
      replacement: '[EMAIL_n]',
      mode: 'numbered',
    };
    const r = review('星辰科技联系 a@example.com', [legacyKeyword, legacyBuiltin]);
    expect(r.rules).toEqual([
      { id: 'legacy-kw', name: '星辰科技', count: 1 },
      { id: 'legacy-email', name: '邮箱', count: 1 },
    ]);
    expect(r.result.hits.map((h) => h.ruleName)).toEqual(['星辰科技', '邮箱']);
  });

  it('guards against empty hit.ruleName payloads in RedactionReview', () => {
    const r = new RedactionReview('secret', {
      output: '[X]',
      hits: [
        {
          ruleId: 'r1',
          ruleName: '   ',
          original: 'secret',
          replaced: '[X]',
          index: 0,
          sourceIndex: 0,
        },
      ],
      mapping: { '[X]': 'secret' },
      durationMs: 1,
    });
    expect(r.rules).toEqual([{ id: 'r1', name: '未命名规则', count: 1 }]);
  });
});

describe('redaction gutter line merging', () => {
  it('merges same-line hits and separates adjacent redacted lines', () => {
    const markers = mergeLineRects([
      { top: 12.2, height: 18 },
      { top: 12.8, height: 18 },
      { top: 32.1, height: 18 },
      { top: 72.0, height: 18 },
    ]);
    expect(markers).toEqual([
      { top: 14, height: 15 },
      { top: 34, height: 14 },
      { top: 74, height: 14 },
    ]);
  });

  it('ignores invalid or zero-height rects and returns empty for no hits', () => {
    expect(mergeLineRects([])).toEqual([]);
    expect(
      mergeLineRects([
        { top: 10, height: 0 },
        { top: Number.NaN, height: 18 },
      ]),
    ).toEqual([]);
  });
});
