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
    expect(resolveRuleName({ name: '', type: 'builtin', pattern: 'email' })).toBe('Email Address');
    expect(resolveRuleName({ name: '', type: 'builtin', pattern: 'email' }, 'zh-CN')).toBe('邮箱');
    expect(resolveRuleName({ name: '', type: 'keyword', pattern: '' })).toBe('Unnamed Rule');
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
      { id: 'legacy-email', name: 'Email Address', count: 1 },
    ]);
    expect(r.result.hits.map((h) => h.ruleName)).toEqual(['星辰科技', 'Email Address']);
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
    expect(r.rules).toEqual([{ id: 'r1', name: 'Unnamed Rule', count: 1 }]);
  });
});

describe('redaction gutter line merging', () => {
  it('merges same-line hits and separates adjacent redacted lines', () => {
    const markers = mergeLineRects([
      { top: 12.2, height: 18, status: 'redacted' },
      { top: 12.8, height: 18, status: 'redacted' },
      { top: 32.1, height: 18, status: 'revoked' },
      { top: 72.0, height: 18 },
    ]);
    expect(markers).toEqual([
      { top: 14, height: 15, status: 'redacted' },
      { top: 34, height: 14, status: 'revoked' },
      { top: 74, height: 14, status: 'redacted' },
    ]);
  });

  it('combines redacted and revoked hits on the same line into mixed status', () => {
    const markers = mergeLineRects([
      { top: 12.0, height: 18, status: 'redacted' },
      { top: 12.4, height: 18, status: 'revoked' },
      { top: 40.0, height: 18, status: 'revoked' },
      { top: 40.2, height: 18, status: 'revoked' },
    ]);
    expect(markers).toEqual([
      { top: 14, height: 14, status: 'mixed' },
      { top: 42, height: 14, status: 'revoked' },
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

describe('overlapping rule visibility in RedactionReview', () => {
  it('hides shadowed alternatives initially and promotes/restores them dynamically', () => {
    const r = review('testcloud test testcloud test testcloud', [
      keyword('testcloud', 'textcloud', 'Test1'),
      keyword('test', 'text', 'Test2'),
    ]);

    expect(r.result.output).toBe('textcloud text textcloud text textcloud');
    expect(r.entries).toHaveLength(8);
    expect(r.visibleEntries).toHaveLength(5);
    expect(r.visibleEntries.every((e) => e.primary && r.active.has(e.id))).toBe(true);
    expect(r.visibleRules).toEqual([
      { id: 'Test1', name: 'Test1', count: 3 },
      { id: 'Test2', name: 'Test2', count: 2 },
    ]);

    // Disabling Test1 promotes the 3 shadowed Test2 matches into visibleEntries and visibleRules.
    r.toggleRule('Test1');
    expect(r.result.output).toBe('textcloud text textcloud text textcloud');
    expect(r.visibleEntries).toHaveLength(8);
    expect(r.visibleRules).toEqual([
      { id: 'Test1', name: 'Test1', count: 3 },
      { id: 'Test2', name: 'Test2', count: 5 },
    ]);

    // Re-enabling Test1 hides the shadowed Test2 alternatives again.
    r.toggleRule('Test1');
    expect(r.visibleEntries).toHaveLength(5);
    expect(r.visibleRules).toEqual([
      { id: 'Test1', name: 'Test1', count: 3 },
      { id: 'Test2', name: 'Test2', count: 2 },
    ]);
  });

  it('hides shadowed rule completely until higher-priority match is undone, and keeps exposed disabled alternative visible', () => {
    const r = review('testcloud', [
      keyword('testcloud', '[T1]', 'Test1'),
      keyword('test', '[T2]', 'Test2'),
    ]);

    expect(r.visibleEntries).toHaveLength(1);
    expect(r.visibleRules).toEqual([{ id: 'Test1', name: 'Test1', count: 1 }]);

    // Uncheck the Test1 instance: Test2 is promoted and appears in visibleEntries/visibleRules.
    const primaryId = r.visibleEntries[0]!.id;
    r.toggleEntry(primaryId);
    expect(r.result.output).toBe('[T2]cloud');
    expect(r.visibleEntries).toHaveLength(2);
    expect(r.visibleRules).toEqual([
      { id: 'Test1', name: 'Test1', count: 1 },
      { id: 'Test2', name: 'Test2', count: 1 },
    ]);

    // Uncheck the promoted Test2 instance: it stays visible (unchecked) so user can re-check it.
    const altId = r.visibleEntries.find((e) => !e.primary)!.id;
    r.toggleEntry(altId);
    expect(r.result.output).toBe('testcloud');
    expect(r.visibleEntries).toHaveLength(2);
    expect(r.visibleRules).toEqual([
      { id: 'Test1', name: 'Test1', count: 1 },
      { id: 'Test2', name: 'Test2', count: 1 },
    ]);

    // Restore Test1: Test2 is covered again and hidden from visibleEntries/visibleRules.
    r.toggleEntry(primaryId);
    expect(r.result.output).toBe('[T1]');
    expect(r.visibleEntries).toHaveLength(1);
    expect(r.visibleRules).toEqual([{ id: 'Test1', name: 'Test1', count: 1 }]);
  });

  it('cascades visibility cleanly across three stacked overlapping rules', () => {
    const r = review('abcdef', [
      keyword('abcdef', '[R1]', 'R1'),
      keyword('abcdef', '[R2]', 'R2'),
      keyword('bcde', '[R3]', 'R3'),
    ]);

    expect(r.visibleRules).toEqual([{ id: 'R1', name: 'R1', count: 1 }]);

    r.toggleRule('R1');
    expect(r.result.output).toBe('[R2]');
    expect(r.visibleRules).toEqual([
      { id: 'R1', name: 'R1', count: 1 },
      { id: 'R2', name: 'R2', count: 1 },
    ]);

    r.toggleRule('R2');
    expect(r.result.output).toBe('a[R3]f');
    expect(r.visibleRules).toEqual([
      { id: 'R1', name: 'R1', count: 1 },
      { id: 'R2', name: 'R2', count: 1 },
      { id: 'R3', name: 'R3', count: 1 },
    ]);

    r.toggleRule('R2');
    expect(r.result.output).toBe('[R2]');
    expect(r.visibleRules).toEqual([
      { id: 'R1', name: 'R1', count: 1 },
      { id: 'R2', name: 'R2', count: 1 },
    ]);
  });
});

describe('review snapshot preservation across temporary rule updates', () => {
  it('preserves single-entry and rule-level undos when a temporary rule is prepended or removed', () => {
    const text = 'secret | alice | alice | bob';
    const baseRules = [keyword('alice', '[A]', 'rule-a'), keyword('bob', '[B]', 'rule-b')];
    const r1 = review(text, baseRules);

    // Revoke first "alice" instance and disable rule-b completely.
    const firstAliceId = r1.entries.find((e) => e.hit.ruleId === 'rule-a')!.id;
    r1.toggleEntry(firstAliceId);
    r1.toggleRule('rule-b');
    expect(r1.result.output).toBe('secret | alice | [A] | bob');

    const snapshot = r1.exportSnapshot();

    // Add a temporary rule ahead of baseRules (shifts hit IDs and output indices).
    const tempRule = keyword('secret', '[TEMP]', 'temp-1');
    const schemeWithTemp: Scheme = {
      id: 'test',
      name: 'test',
      isDefault: true,
      enabled: true,
      rules: [tempRule, ...baseRules],
      createdAt: 0,
      updatedAt: 0,
    };
    const r2 = new RedactionReview(text, desensitize(text, schemeWithTemp, true, true), snapshot);
    expect(r2.result.output).toBe('[TEMP] | alice | [A] | bob');
    expect(r2.disabledRules.has('rule-b')).toBe(true);
    expect(r2.disabledEntries.size).toBe(1);

    // Remove the temporary rule while keeping snapshot: existing undos remain intact.
    const r3 = new RedactionReview(
      text,
      desensitize(text, { ...schemeWithTemp, rules: baseRules }, true, true),
      r2.exportSnapshot(),
    );
    expect(r3.result.output).toBe('secret | alice | [A] | bob');
  });

  it('handles temporary rule conflicting with regular rule and falling back on toggle', () => {
    const text = 'alice@example.com';
    const tempRule = keyword('alice@example.com', '[VIP]', 'temp-vip');
    const regularRule = keyword('alice@example.com', '[EMAIL_1]', 'reg-email');
    const r = review(text, [tempRule, regularRule]);

    expect(r.result.output).toBe('[VIP]');
    expect(r.visibleRules).toEqual([{ id: 'temp-vip', name: 'temp-vip', count: 1 }]);

    r.toggleRule('temp-vip');
    expect(r.result.output).toBe('[EMAIL_1]');
    expect(r.visibleRules).toEqual([
      { id: 'temp-vip', name: 'temp-vip', count: 1 },
      { id: 'reg-email', name: 'reg-email', count: 1 },
    ]);
  });
});
