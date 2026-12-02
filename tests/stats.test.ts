import { describe, expect, it } from 'vitest';
import {
  aggregateStats,
  createEmptyStatsStore,
  CUSTOM_RULE_KEY,
  normalizeStatsSite,
  recordStatsEvent,
  resolveRuleStatsKey,
  WORKBENCH_SITE_KEY,
} from '../src/core/stats';

describe('stats core', () => {
  it('normalizes site domains and strips protocol, path, port, and www', () => {
    expect(normalizeStatsSite('https://www.ChatGPT.com/c/123?foo=bar')).toBe('chatgpt.com');
    expect(normalizeStatsSite('WWW.Claude.ai:443/chat')).toBe('claude.ai');
    expect(normalizeStatsSite('chat.deepseek.com')).toBe('chat.deepseek.com');
    expect(normalizeStatsSite('')).toBe(WORKBENCH_SITE_KEY);
    expect(normalizeStatsSite(WORKBENCH_SITE_KEY)).toBe(WORKBENCH_SITE_KEY);
  });

  it('resolves builtin detectors to detector id and folds custom/quick rules into __custom__', () => {
    expect(resolveRuleStatsKey({ type: 'builtin', pattern: 'email' })).toBe('email');
    expect(resolveRuleStatsKey({ type: 'builtin', pattern: 'openai_key' })).toBe('openai_key');
    expect(resolveRuleStatsKey({ type: 'builtin', pattern: 'non_existent_id' })).toBe(
      CUSTOM_RULE_KEY,
    );
    expect(resolveRuleStatsKey({ type: 'keyword', pattern: 'SecretProjectX' })).toBe(
      CUSTOM_RULE_KEY,
    );
    expect(resolveRuleStatsKey({ type: 'regex', pattern: 'proj-\\d+' })).toBe(CUSTOM_RULE_KEY);
    expect(resolveRuleStatsKey(undefined)).toBe(CUSTOM_RULE_KEY);
  });

  it('records daily counts, sanitizes unknown rule keys, and prunes beyond 30 days', () => {
    let store = createEmptyStatsStore();
    store = recordStatsEvent(store, {
      date: '2026-10-01',
      site: 'chatgpt.com',
      ruleHits: { email: 2 },
    });
    store = recordStatsEvent(store, {
      date: '2026-12-01',
      site: 'www.chatgpt.com',
      ruleHits: { email: 3, MySecretKeywordName: 2 },
    });
    store = recordStatsEvent(store, {
      date: '2026-12-01',
      site: WORKBENCH_SITE_KEY,
      ruleHits: { openai_key: 1 },
    });

    // 2026-10-01 is more than 30 days before 2026-12-01 and must be pruned
    expect(store.days['2026-10-01']).toBeUndefined();
    const dec1 = store.days['2026-12-01'];
    expect(dec1).toBeDefined();
    expect(dec1?.redactions).toBe(2);
    expect(dec1?.hits).toBe(6);
    expect(dec1?.sites).toEqual({
      'chatgpt.com': 1,
      [WORKBENCH_SITE_KEY]: 1,
    });
    // Arbitrary string key must be folded into CUSTOM_RULE_KEY
    expect(dec1?.rules).toEqual({
      email: 3,
      openai_key: 1,
      [CUSTOM_RULE_KEY]: 2,
    });
  });

  it('aggregates 7-day and 30-day series and top 5 rankings', () => {
    let store = createEmptyStatsStore();
    store = recordStatsEvent(store, {
      date: '2026-11-30',
      site: 'chatgpt.com',
      ruleHits: { email: 4, ipv4: 2 },
    });
    store = recordStatsEvent(store, {
      date: '2026-12-02',
      site: 'claude.ai',
      ruleHits: { email: 1, openai_key: 3 },
    });
    store = recordStatsEvent(store, {
      date: '2026-12-02',
      site: 'chatgpt.com',
      ruleHits: { [CUSTOM_RULE_KEY]: 2 },
    });

    const agg7 = aggregateStats(store, 7, new Date(2026, 11, 2));
    expect(agg7.series).toHaveLength(7);
    expect(agg7.series[0]?.date).toBe('2026-11-26');
    expect(agg7.series[6]?.date).toBe('2026-12-02');
    expect(agg7.totalRedactions).toBe(3);
    expect(agg7.totalHits).toBe(12);
    expect(agg7.activeDays).toBe(2);
    expect(agg7.topRules.map((r) => [r.key, r.count])).toEqual([
      ['email', 5],
      ['openai_key', 3],
      [CUSTOM_RULE_KEY, 2],
      ['ipv4', 2],
    ]);
    expect(agg7.topRules[0]?.ratio).toBe(1);
    expect(agg7.topSites.map((s) => [s.key, s.count])).toEqual([
      ['chatgpt.com', 2],
      ['claude.ai', 1],
    ]);

    const agg30 = aggregateStats(store, 30, new Date(2026, 11, 2));
    expect(agg30.series).toHaveLength(30);
    expect(agg30.totalRedactions).toBe(3);
  });
});
