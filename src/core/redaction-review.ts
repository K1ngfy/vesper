import type { DesensitizeResult, Hit } from './types';
import { getTranslator } from '../i18n/store';

export const REVIEW_PAGE_SIZE = 50;

export interface ReviewEntry {
  id: number;
  hit: Hit;
  primary: boolean;
}

export interface ReviewRule {
  id: string;
  name: string;
  count: number;
}

export interface ReviewSnapshot {
  disabledRules: string[];
  disabledEntryKeys: string[];
}

export function reviewEntryKey(hit: Pick<Hit, 'ruleId' | 'sourceIndex' | 'original'>): string {
  return JSON.stringify([hit.ruleId, hit.sourceIndex, hit.original.length]);
}

const end = (hit: Hit) => hit.sourceIndex + hit.original.length;

function buildRules(entries: readonly ReviewEntry[]): ReviewRule[] {
  const unnamed = getTranslator().m.options.ruleUnnamed;
  const groups = new Map<string, ReviewRule>();
  for (const { hit } of entries) {
    const displayName = hit.ruleName?.trim();
    const existing = groups.get(hit.ruleId);
    const rule = existing ?? {
      id: hit.ruleId,
      name: displayName || unnamed,
      count: 0,
    };
    if (displayName && rule.name === unnamed) rule.name = displayName;
    rule.count++;
    groups.set(hit.ruleId, rule);
  }
  return [...groups.values()];
}

/** One review per engine result. IDs remain stable across pages and edits. */
export class RedactionReview {
  readonly entries: ReviewEntry[];
  readonly rules: ReviewRule[];
  visibleEntries: ReviewEntry[];
  visibleRules: ReviewRule[];
  readonly disabledRules = new Set<string>();
  readonly disabledEntries = new Set<number>();
  readonly active = new Map<number, Hit[]>();
  result: DesensitizeResult;

  constructor(
    private readonly text: string,
    private readonly initial: DesensitizeResult,
    snapshot?: ReviewSnapshot,
  ) {
    this.result = initial;
    this.entries = initial.hits
      .map((hit, id) => ({ hit, id, primary: true }))
      .concat(
        (initial.alternatives ?? []).map((hit, offset) => ({
          hit,
          id: initial.hits.length + offset,
          primary: false,
        })),
      )
      .sort((a, b) => a.hit.sourceIndex - b.hit.sourceIndex);
    const visible: ReviewEntry[] = [];
    for (const entry of this.entries) {
      if (entry.primary) {
        visible.push(entry);
        this.active.set(entry.id, [entry.hit]);
      }
    }
    this.rules = buildRules(this.entries);
    this.visibleEntries = visible;
    this.visibleRules = buildRules(visible);

    if (snapshot) {
      const presentRuleIds = new Set(this.entries.map((e) => e.hit.ruleId));
      for (const ruleId of snapshot.disabledRules) {
        if (presentRuleIds.has(ruleId)) this.disabledRules.add(ruleId);
      }
      if (snapshot.disabledEntryKeys.length) {
        const disabledKeys = new Set(snapshot.disabledEntryKeys);
        for (const entry of this.entries) {
          if (disabledKeys.has(reviewEntryKey(entry.hit))) {
            this.disabledEntries.add(entry.id);
          }
        }
      }
      if (this.disabledRules.size > 0 || this.disabledEntries.size > 0) {
        this.update();
      }
    }
  }

  exportSnapshot(): ReviewSnapshot {
    const disabledEntryKeys: string[] = [];
    for (const id of this.disabledEntries) {
      const hit = this.entriesById(id);
      if (hit) disabledEntryKeys.push(reviewEntryKey(hit));
    }
    return {
      disabledRules: [...this.disabledRules],
      disabledEntryKeys,
    };
  }

  toggleEntry(id: number): void {
    const entry = this.entriesById(id);
    if (!entry || this.disabledRules.has(entry.ruleId)) return;
    this.toggle(this.disabledEntries, id);
    this.update();
  }

  toggleRule(id: string): void {
    this.toggle(this.disabledRules, id);
    this.update();
  }

  private entriesById(id: number): Hit | undefined {
    return id < this.initial.hits.length
      ? this.initial.hits[id]
      : this.initial.alternatives?.[id - this.initial.hits.length];
  }

  private toggle<T>(set: Set<T>, id: T): void {
    if (!set.delete(id)) set.add(id);
  }

  private update(): void {
    const retained: ReviewEntry[] = [];
    const removed: Hit[] = [];
    const alternatives: ReviewEntry[] = [];
    const visible: ReviewEntry[] = [];
    for (const entry of this.entries) {
      const enabled =
        !this.disabledEntries.has(entry.id) && !this.disabledRules.has(entry.hit.ruleId);
      if (entry.primary) {
        visible.push(entry);
        if (enabled) retained.push(entry);
        else removed.push(entry.hit);
      } else {
        alternatives.push(entry);
      }
    }

    this.active.clear();
    if (!removed.length) {
      this.result = this.initial;
      for (const { id, hit } of retained) this.active.set(id, [hit]);
      this.visibleEntries = visible;
      this.visibleRules = buildRules(visible);
      return;
    }

    // Keep existing replacements. Where undo newly exposes a competing match,
    // use that match's replacement or mask its uncovered fragments outright.
    const edits = retained.slice();
    let removedIndex = 0;
    let retainedIndex = 0;
    let coveredUntil = 0;
    for (const entry of alternatives) {
      const enabled =
        !this.disabledEntries.has(entry.id) && !this.disabledRules.has(entry.hit.ruleId);
      const { hit } = entry;
      const limit = end(hit);
      while (removed[removedIndex] && end(removed[removedIndex]!) <= hit.sourceIndex)
        removedIndex++;
      if (!removed[removedIndex] || removed[removedIndex]!.sourceIndex >= limit) continue;

      let start = Math.max(hit.sourceIndex, coveredUntil);
      while (retained[retainedIndex] && end(retained[retainedIndex]!.hit) <= start) retainedIndex++;
      let exposed = false;
      for (let i = retainedIndex; start < limit; i++) {
        const next = retained[i]?.hit;
        const stop = Math.min(next?.sourceIndex ?? limit, limit);
        if (stop > start) {
          exposed = true;
          if (enabled) {
            const whole = start === hit.sourceIndex && stop === limit;
            edits.push(
              whole
                ? entry
                : {
                    ...entry,
                    hit: {
                      ...hit,
                      sourceIndex: start,
                      original: this.text.slice(start, stop),
                      replaced: '[MASKED]',
                      reversible: false,
                      stable: undefined,
                    },
                  },
            );
          }
        }
        if (!next || next.sourceIndex >= limit) break;
        start = end(next);
      }
      if (exposed) {
        visible.push(entry);
        if (enabled) coveredUntil = Math.max(coveredUntil, limit);
      }
    }
    visible.sort((a, b) => a.hit.sourceIndex - b.hit.sourceIndex);
    this.visibleEntries = visible;
    this.visibleRules = buildRules(visible);
    edits.sort((a, b) => a.hit.sourceIndex - b.hit.sourceIndex);

    const chunks: string[] = [];
    const hits: Hit[] = [];
    const mapping = new Map<string, string>();
    const ambiguous = new Set<string>();
    let cursor = 0;
    let length = 0;
    for (const { id, hit, primary } of edits) {
      chunks.push(this.text.slice(cursor, hit.sourceIndex), hit.replaced);
      length += hit.sourceIndex - cursor;
      const positioned = { ...hit, index: length };
      hits.push(positioned);
      const instances = this.active.get(id);
      if (instances) instances.push(positioned);
      else this.active.set(id, [positioned]);
      cursor = end(hit);
      length += hit.replaced.length;
      if (hit.stable) continue;
      const mappedInitially =
        Object.hasOwn(this.initial.mapping, hit.replaced) &&
        this.initial.mapping[hit.replaced] === hit.original;
      const reversible = primary ? mappedInitially : hit.reversible;
      if (
        !reversible ||
        (mapping.has(hit.replaced) && mapping.get(hit.replaced) !== hit.original)
      ) {
        mapping.delete(hit.replaced);
        ambiguous.add(hit.replaced);
      } else if (hit.replaced && !ambiguous.has(hit.replaced)) {
        mapping.set(hit.replaced, hit.original);
      }
    }
    chunks.push(this.text.slice(cursor));
    this.result = {
      output: chunks.join(''),
      hits,
      mapping: Object.fromEntries(mapping),
      durationMs: this.initial.durationMs,
      hitCount: this.active.size,
    };
  }
}
