import { restoreStable, type ScopedRestoreResult } from '../core/restore';
import {
  allocateUniqueToken,
  isStableToken,
  stableTokensIn,
  tokenKey,
  type StableToken,
  type TokenGenerator,
} from '../core/tokenization';

export const STABLE_VAULT_KEY = 'vesper:stableVault';
export const STABLE_SCOPE_TTL_MS = 30 * 60_000;

export interface ScopeOwner {
  surface: 'page' | 'workbench' | 'sidepanel';
  documentId: string;
  origin: string;
  tabId?: number;
  frameId: number;
}

export interface ScopeSummary {
  id: string;
  surface: ScopeOwner['surface'];
  origin: string;
  schemeId: string;
  count: number;
  expiresAt: number;
}

export interface StableSnapshot {
  id: string;
  entries: StableToken[];
}

export interface ScopeList {
  scopes: ScopeSummary[];
  pageId?: string;
  ownId?: string;
}

export type ScopeRestore =
  | { status: 'ok'; result: ScopedRestoreResult }
  | { status: 'expired'; result: ScopedRestoreResult };

export interface VaultScope {
  id: string;
  owner: ScopeOwner;
  schemeId: string;
  touchedAt: number;
  current: boolean;
  entries: StableToken[];
}

export interface VaultStorage {
  read(): Promise<VaultScope[]>;
  write(scopes: VaultScope[]): Promise<void>;
  lock<T>(callback: () => Promise<T>): Promise<T>;
}

const DEFAULT_LIMITS = {
  ttlMs: STABLE_SCOPE_TTL_MS,
  scopes: 32,
  entries: 1024,
  scopeBytes: 512 * 1024,
  totalBytes: 4 * 1024 * 1024,
};

function sameOwner(a: ScopeOwner, b?: ScopeOwner): boolean {
  return (
    a.surface === b?.surface &&
    a.documentId === b.documentId &&
    a.origin === b.origin &&
    a.tabId === b.tabId &&
    a.frameId === b.frameId
  );
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function createStableVault(
  storage: VaultStorage,
  limits = DEFAULT_LIMITS,
  now = Date.now,
  generate?: TokenGenerator,
) {
  // Every scope shares a quota, so prune, allocate and write under the same lock.
  function transact<T>(
    apply: (scopes: VaultScope[], time: number, changed: () => void) => T,
  ): Promise<T> {
    return storage.lock(async () => {
      const time = now();
      const stored = await storage.read();
      const scopes = stored.filter((scope) => time - scope.touchedAt < limits.ttlMs);
      let dirty = scopes.length !== stored.length;
      const result = apply(scopes, time, () => (dirty = true));
      if (dirty) await storage.write(scopes);
      return result;
    });
  }

  function fit(scopes: VaultScope[], keep: VaultScope): void {
    if (keep.entries.length > limits.entries || byteLength(keep) > limits.scopeBytes)
      throw new Error('stable-scope-capacity');
    while (scopes.length > limits.scopes || byteLength(scopes) > limits.totalBytes) {
      let oldest = -1;
      for (let index = 0; index < scopes.length; index++) {
        if (scopes[index] === keep) continue;
        if (oldest < 0 || scopes[index]!.touchedAt < scopes[oldest]!.touchedAt) oldest = index;
      }
      if (oldest < 0) throw new Error('stable-vault-capacity');
      scopes.splice(oldest, 1);
    }
  }

  function current(scopes: VaultScope[], owner: ScopeOwner, schemeId: string) {
    return scopes.find(
      (scope) => scope.current && scope.schemeId === schemeId && sameOwner(scope.owner, owner),
    );
  }

  function prepare(
    owner: ScopeOwner,
    schemeId: string,
    rotate: boolean | string = false,
  ): Promise<StableSnapshot> {
    return transact((scopes, time, changed) => {
      const prior = current(scopes, owner, schemeId);
      if (typeof rotate === 'string' && prior?.id !== rotate)
        throw new Error('stable-scope-expired');
      if (prior && !rotate) return { id: prior.id, entries: prior.entries };
      if (prior) prior.current = false;
      const scope: VaultScope = {
        owner,
        schemeId,
        id: crypto.randomUUID(),
        current: true,
        touchedAt: time,
        entries: [],
      };
      scopes.push(scope);
      fit(scopes, scope);
      changed();
      return { id: scope.id, entries: scope.entries };
    });
  }

  return {
    prepare,
    commit(
      owner: ScopeOwner,
      schemeId: string,
      scopeId: string,
      accepted: StableToken[],
      blockedTokens: string[],
      kinds: ReadonlyMap<string, string>,
    ): Promise<Record<string, string>> {
      return transact((scopes, time, changed) => {
        const scope = current(scopes, owner, schemeId);
        if (!scope || scope.id !== scopeId) throw new Error('stable-scope-expired');
        if (accepted.length > limits.entries) throw new Error('stable-scope-capacity');
        const assigned = new Map(
          scope.entries.map((entry) => [tokenKey(entry.ruleId, entry.original), entry.token]),
        );
        const used = new Set(scopes.flatMap(({ entries }) => entries.map(({ token }) => token)));
        const blocked = new Set(blockedTokens);
        const candidates = new Set(accepted.map(({ token }) => token));
        if (candidates.size !== accepted.length) throw new Error('duplicate-stable-token');
        const replacements = new Map<string, string>();
        for (const entry of accepted) {
          const { ruleId, original, token } = entry;
          const kind = kinds.get(ruleId);
          if (!kind || typeof original !== 'string' || !original || !isStableToken(token))
            throw new Error('invalid-stable-token');
          const key = tokenKey(ruleId, original);
          let canonical = assigned.get(key);
          if (!canonical) {
            canonical =
              used.has(token) || blocked.has(token)
                ? allocateUniqueToken(
                    kind,
                    (value) => used.has(value) || blocked.has(value) || candidates.has(value),
                    generate,
                  )
                : token;
            assigned.set(key, canonical);
            used.add(canonical);
            scope.entries.push({ ruleId, original, token: canonical });
          }
          replacements.set(token, canonical);
        }
        scope.touchedAt = time;
        fit(scopes, scope);
        changed();
        return Object.fromEntries(replacements);
      });
    },
    list(owner: ScopeOwner, page?: ScopeOwner, schemeId?: string): Promise<ScopeList> {
      return transact((scopes) => {
        const sorted = scopes
          .slice()
          .reverse()
          .sort((a, b) => b.touchedAt - a.touchedAt);
        return {
          scopes: sorted.map((scope) => ({
            id: scope.id,
            surface: scope.owner.surface,
            origin: scope.owner.origin,
            schemeId: scope.schemeId,
            count: scope.entries.length,
            expiresAt: scope.touchedAt + limits.ttlMs,
          })),
          pageId: sorted.find((scope) => scope.current && sameOwner(scope.owner, page))?.id,
          ownId: sorted.find(
            (scope) =>
              scope.current && scope.schemeId === schemeId && sameOwner(scope.owner, owner),
          )?.id,
        };
      });
    },
    pageOwners(tabId: number): Promise<ScopeOwner[]> {
      return transact((scopes) =>
        scopes
          .filter(
            ({ owner, current }) => current && owner.surface === 'page' && owner.tabId === tabId,
          )
          .sort((a, b) => b.touchedAt - a.touchedAt)
          .map(({ owner }) => owner),
      );
    },
    findPageScope(page: ScopeOwner, text: string): Promise<string | undefined> {
      return transact((scopes) => {
        const tokens = stableTokensIn(text);
        let best: VaultScope | undefined;
        let bestCount = 0;
        for (const scope of scopes) {
          if (!sameOwner(scope.owner, page)) continue;
          const count = scope.entries.filter(({ token }) => tokens.has(token)).length;
          if (
            count > bestCount ||
            (count === bestCount && best && scope.touchedAt > best.touchedAt)
          ) {
            best = scope;
            bestCount = count;
          }
        }
        return best?.id;
      });
    },
    restore(id: string, text: string): Promise<ScopeRestore> {
      return transact((scopes, time, changed) => {
        const scope = scopes.find((item) => item.id === id);
        const result = restoreStable(text, scope?.entries ?? []);
        if (!scope) return { status: 'expired', result };
        if (result.matched) {
          scope.touchedAt = time;
          changed();
        }
        return { status: 'ok', result };
      });
    },
    clear(id: string): Promise<boolean> {
      return transact((scopes, _time, changed) => {
        const index = scopes.findIndex((scope) => scope.id === id);
        if (index < 0) return false;
        scopes.splice(index, 1);
        changed();
        return true;
      });
    },
    sweep: () => transact(() => {}),
  };
}
