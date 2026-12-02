import { DETECTOR_LIST, getDetector } from './detectors';
import type { Hit, Rule, Scheme } from './types';

export interface StableToken {
  ruleId: string;
  original: string;
  token: string;
}

export interface TokenAllocator {
  allocate(ruleId: string, original: string, kind: string): string;
}

export type TokenGenerator = (kind: string) => string;

const TOKEN_PREFIX = '{{VSP_';
const MAX_KIND_LENGTH = 24;
const typedKinds = DETECTOR_LIST.flatMap(({ stableKind }) => (stableKind ? [stableKind] : []));
const kindPattern = ['[A-Z0-9]{1,' + MAX_KIND_LENGTH + '}', ...typedKinds].join('|');
const tokenSource = String.raw`\{\{VSP_(?:${kindPattern})_[a-f0-9]{32}\}\}`;
const TOKEN_PATTERN = new RegExp(tokenSource, 'g');
const WHOLE_TOKEN = new RegExp(String.raw`^${tokenSource}$(?![\s\S])`);

export function isStableToken(token: string): boolean {
  return WHOLE_TOKEN.test(token);
}

export function stableTokensIn(text: string): Set<string> {
  return new Set(text.match(TOKEN_PATTERN) ?? []);
}

/** Include damaged markers in the scan so they can be counted without replacing them. */
export function stableMarkerCandidates(text: string): IterableIterator<RegExpMatchArray> {
  return text.matchAll(/\{\{VSP(?:_[A-Za-z0-9_-]*)?\}{0,2}/g);
}

export function randomStableToken(kind: string): string {
  const id = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `${TOKEN_PREFIX}${kind}_${id}}}`;
}

export function tokenKind(rule: Rule): string {
  if (rule.type !== 'builtin') return rule.quickWord ? 'TERM' : 'VALUE';
  return (
    getDetector(rule.pattern)?.stableKind ??
    (rule.pattern
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, MAX_KIND_LENGTH) ||
      'VALUE')
  );
}

export function hasStableRules(scheme: Scheme): boolean {
  return scheme.enabled && scheme.rules.some((rule) => rule.enabled && rule.mode === 'stable');
}

export function tokenKey(ruleId: string, original: string): string {
  return JSON.stringify([ruleId, original]);
}

export function allocateUniqueToken(
  kind: string,
  unavailable: (token: string) => boolean,
  generate: TokenGenerator = randomStableToken,
): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const token = generate(kind);
    if (isStableToken(token) && !unavailable(token)) return token;
  }
  throw new Error('stable-token-allocation-failed');
}

export function createTokenAllocator(
  text: string,
  existing: readonly StableToken[] = [],
  generate: TokenGenerator = randomStableToken,
): TokenAllocator {
  const assigned = new Map(
    existing.map((entry) => [tokenKey(entry.ruleId, entry.original), entry.token]),
  );
  const used = new Set(existing.map((entry) => entry.token));
  const literals = stableTokensIn(text);
  return {
    allocate(ruleId, original, kind) {
      const key = tokenKey(ruleId, original);
      const prior = assigned.get(key);
      if (prior !== undefined) return prior;
      const token = allocateUniqueToken(
        kind,
        (value) => used.has(value) || literals.has(value),
        generate,
      );
      assigned.set(key, token);
      used.add(token);
      return token;
    },
  };
}

/** Hits come from the final review, so suppressed and split alternatives stay out of the vault. */
export function acceptedStableTokens(hits: readonly Hit[]): StableToken[] {
  const entries = new Map<string, StableToken>();
  for (const { stable, ruleId, original, replaced } of hits) {
    if (stable && !entries.has(replaced))
      entries.set(replaced, { ruleId, original, token: replaced });
  }
  return [...entries.values()];
}

export function applyCommittedTokens(
  output: string,
  hits: readonly Hit[],
  replacements: Record<string, string>,
): string {
  const chunks: string[] = [];
  let cursor = 0;
  for (const hit of hits) {
    const token = hit.stable ? replacements[hit.replaced] : undefined;
    if (!token || token === hit.replaced) continue;
    chunks.push(output.slice(cursor, hit.index), token);
    cursor = hit.index + hit.replaced.length;
  }
  if (!chunks.length) return output;
  chunks.push(output.slice(cursor));
  return chunks.join('');
}

/** Move a rich-editor chunk boundary before a marker so fallback copies whole markers. */
export function stableBatchEnd(text: string, start: number, end: number): number {
  const maxTokenLength = TOKEN_PREFIX.length + MAX_KIND_LENGTH + 1 + 32 + 2;
  const from = Math.max(start, end - maxTokenLength);
  const to = Math.min(text.length, end + maxTokenLength);
  for (const match of text.slice(from, to).matchAll(TOKEN_PATTERN)) {
    const index = from + match.index!;
    if (index < end && index + match[0].length > end) return index;
  }
  return end;
}
