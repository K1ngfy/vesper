import { describe, expect, it } from 'vitest';
import { desensitize } from '../src/core/engine';
import { restoreStable } from '../src/core/restore';
import {
  acceptedStableTokens,
  createTokenAllocator,
  stableBatchEnd,
  type StableToken,
  type TokenGenerator,
} from '../src/core/tokenization';
import type { Scheme } from '../src/core/types';
import { validateImport } from '../src/storage';
import { createStableVault, type ScopeOwner, type VaultScope } from '../src/storage/stable-vault';

const page: ScopeOwner = {
  surface: 'page',
  origin: 'https://example.test',
  tabId: 1,
  frameId: 0,
  documentId: 'doc1',
};
const workbench: ScopeOwner = {
  surface: 'workbench',
  origin: 'chrome-extension://vesper/',
  documentId: 'workbench',
  frameId: 0,
};
const scheme: Scheme = {
  id: 'scheme',
  name: '测试方案',
  enabled: true,
  isDefault: true,
  createdAt: 0,
  updatedAt: 0,
  rules: [
    {
      id: 'email',
      name: '邮件',
      type: 'builtin',
      pattern: 'email',
      enabled: true,
      mode: 'stable',
      replacement: '',
    },
  ],
};
const kinds = new Map([['email', 'EMAIL']]);
const marker = (id: string) => '{{VSP_EMAIL_' + id.padStart(32, '0') + '}}';
const entry = (original: string, id: string): StableToken => ({
  ruleId: 'email',
  original,
  token: marker(id),
});

function fixture(overrides = {}, generate?: TokenGenerator) {
  let scopes: VaultScope[] = [];
  let clock = 0;
  let tail: Promise<unknown> = Promise.resolve();
  const vault = createStableVault(
    {
      read: async () => structuredClone(scopes),
      write: async (next) => {
        scopes = structuredClone(next);
      },
      lock(callback) {
        const job = tail.then(callback);
        tail = job.catch(() => {});
        return job;
      },
    },
    { ttlMs: 100, scopes: 5, entries: 10, scopeBytes: 4096, totalBytes: 8192, ...overrides },
    () => clock,
    generate,
  );
  return {
    vault,
    advance: (ms: number) => {
      clock += ms;
    },
    read: () => scopes,
  };
}

describe('stable session vault', () => {
  it('persists only selected mappings and reuses them across paste jobs', async () => {
    const { vault, read } = fixture();
    const scope = await vault.prepare(page, scheme.id);
    const original = 'a@example.com b@example.com';
    const preview = desensitize(original, scheme, true, true);
    const [selected, excluded] = acceptedStableTokens(preview.hits);
    expect(read()[0]?.entries).toEqual([]);
    await vault.commit(page, scheme.id, scope.id, [selected!], [], kinds);
    const next = await vault.prepare(page, scheme.id);
    expect(next.id).toBe(scope.id);
    expect(next.entries).toEqual([selected]);
    expect((await vault.restore(scope.id, excluded!.token)).result.unmatched).toBe(1);
    const result = desensitize(
      original,
      scheme,
      true,
      false,
      createTokenAllocator(original, next.entries),
    );
    expect(result.hits[0]?.replaced).toBe(selected!.token);
    expect(result.hits[1]?.replaced).not.toBe(excluded!.token);
  });

  it('serializes concurrent commits, reconciling same values and retrying global and source collisions', async () => {
    const candidates = [marker('1'), marker('3'), marker('4'), marker('5')];
    const { vault } = fixture({}, () => candidates.shift()!);
    const scope = await vault.prepare(page, scheme.id);
    const a = entry('a@example.com', '1');
    const concurrentA = entry(a.original, '2');
    const b = entry('b@example.com', '1');
    const [first, second, third] = await Promise.all([
      vault.commit(page, scheme.id, scope.id, [a], [], kinds),
      vault.commit(page, scheme.id, scope.id, [concurrentA], [], kinds),
      vault.commit(page, scheme.id, scope.id, [b], [marker('3')], kinds),
    ]);
    expect(first).toEqual({ [a.token]: a.token });
    expect(second).toEqual({ [concurrentA.token]: a.token });
    expect(third).toEqual({ [b.token]: marker('4') });

    const other = { ...page, documentId: 'doc2' };
    const otherScope = await vault.prepare(other, scheme.id);
    await expect(vault.commit(other, scheme.id, scope.id, [a], [], kinds)).rejects.toThrow(
      'expired',
    );
    expect(await vault.commit(other, scheme.id, otherScope.id, [a], [], kinds)).toEqual({
      [a.token]: marker('5'),
    });
    expect((await vault.restore(otherScope.id, a.token)).result).toMatchObject({
      matched: 0,
      unmatched: 1,
    });
  });

  it('isolates by frame, origin, tab, document, scheme and extension surface', async () => {
    const { vault } = fixture({ scopes: 10 });
    const owners: ScopeOwner[] = [
      page,
      { ...page, frameId: 5 },
      { ...page, origin: 'https://elsewhere.test' },
      { ...page, tabId: 2 },
      { ...page, documentId: 'secondary' },
      workbench,
      { ...workbench, surface: 'sidepanel' },
    ];
    const ids = await Promise.all(
      owners.map(async (owner) => (await vault.prepare(owner, 'one')).id),
    );
    ids.push((await vault.prepare(page, 'two')).id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(await vault.list(workbench, page, 'one')).toMatchObject({
      ownId: ids[5],
      pageId: ids[7],
    });
  });

  it('invalidates stale jobs on rotation and clear while retaining previous scopes until expiry', async () => {
    const { vault, advance, read } = fixture();
    const old = await vault.prepare(page, scheme.id);
    const a = entry('a@example.com', '1');
    await vault.commit(page, scheme.id, old.id, [a], [], kinds);
    advance(1);
    const fresh = await vault.prepare(page, scheme.id, true);
    expect(fresh.id).not.toBe(old.id);
    expect((await vault.list(workbench, page)).pageId).toBe(fresh.id);
    await expect(vault.commit(page, scheme.id, old.id, [a], [], kinds)).rejects.toThrow('expired');
    expect((await vault.restore(old.id, a.token)).result.output).toBe(a.original);
    expect(await vault.clear(fresh.id)).toBe(true);
    await expect(vault.commit(page, scheme.id, fresh.id, [a], [], kinds)).rejects.toThrow(
      'expired',
    );
    advance(100);
    await vault.sweep();
    expect(read()).toEqual([]);
    expect(await vault.restore(old.id, a.token)).toMatchObject({
      status: 'expired',
      result: { output: a.token, matched: 0, unmatched: 1 },
    });
  });

  it('resolves selection tokens to their historical source document and scheme', async () => {
    const { vault } = fixture();
    const frame = { ...page, frameId: 4, documentId: 'iframe' };
    const initial = await vault.prepare(frame, scheme.id);
    const a = entry('a@example.com', '1');
    await vault.commit(frame, scheme.id, initial.id, [a], [], kinds);
    const other = await vault.prepare(frame, 'other');
    const b = entry('b@example.com', '2');
    await vault.commit(frame, 'other', other.id, [b], [], kinds);
    const fresh = await vault.prepare(frame, scheme.id, initial.id);
    expect((await vault.pageOwners(page.tabId!)).every((item) => item.frameId === 4)).toBe(true);
    expect(await vault.findPageScope(frame, a.token)).toBe(initial.id);
    expect(await vault.findPageScope(frame, b.token)).toBe(other.id);
    expect(await vault.findPageScope(page, a.token)).toBeUndefined();
    await expect(vault.prepare(frame, scheme.id, initial.id)).rejects.toThrow('expired');
    expect((await vault.prepare(frame, scheme.id)).id).toBe(fresh.id);
  });

  it('refreshes idle TTL on successful restoration but not on listing or unrecognized markers', async () => {
    const { vault, advance } = fixture();
    const scope = await vault.prepare(page, scheme.id);
    const a = entry('a@example.com', '1');
    await vault.commit(page, scheme.id, scope.id, [a], [], kinds);
    advance(90);
    expect((await vault.restore(scope.id, a.token)).status).toBe('ok');
    advance(90);
    expect((await vault.restore(scope.id, marker('2'))).status).toBe('ok');
    expect((await vault.list(workbench)).scopes).toHaveLength(1);
    advance(10);
    expect((await vault.list(workbench)).scopes).toEqual([]);
  });

  it('evicts least recently used scopes under the count and total byte limits', async () => {
    for (const limits of [{ scopes: 2 }, { totalBytes: 600 }]) {
      const { vault, advance } = fixture(limits);
      const oldest = await vault.prepare(page, scheme.id);
      advance(1);
      const next = await vault.prepare({ ...page, documentId: '2' }, scheme.id);
      advance(1);
      const fresh = await vault.prepare({ ...page, documentId: '3' }, scheme.id);
      expect((await vault.list(workbench)).scopes.map(({ id }) => id)).toEqual([fresh.id, next.id]);
      expect((await vault.restore(oldest.id, marker('1'))).status).toBe('expired');
    }
  });

  it('rejects oversize batches atomically under per-scope entry and byte limits', async () => {
    const { vault } = fixture({ entries: 2, scopeBytes: 480 });
    const scope = await vault.prepare(page, scheme.id);
    const a = entry('a@example.com', '1');
    const b = entry('b@example.com', '2');
    await vault.commit(page, scheme.id, scope.id, [a], [], kinds);
    await expect(
      vault.commit(page, scheme.id, scope.id, [b, entry('c@example.com', '3')], [], kinds),
    ).rejects.toThrow('capacity');
    await expect(
      vault.commit(page, scheme.id, scope.id, [entry('密'.repeat(100), '4')], [], kinds),
    ).rejects.toThrow('capacity');
    expect((await vault.prepare(page, scheme.id)).entries).toEqual([a]);
  });
});

describe('stable restoration', () => {
  it('matches exact known markers, counts damaged or unknown markers and never recurses', () => {
    const a = entry(marker('2'), '1');
    const b = entry('b@example.com', '2');
    const truncated = a.token.slice(0, -1);
    const other = marker('3');
    const tampered = a.token.replace('}}', 'z}}');
    const text = ['前', a.token + b.token, truncated, other, tampered, '[EMAIL_1]'].join(' ');
    const result = restoreStable(text, [a, b]);
    expect(result).toEqual({
      output: ['前', a.original + b.original, truncated, other, tampered, '[EMAIL_1]'].join(' '),
      matched: 2,
      unmatched: 3,
      marks: [
        { index: 2, length: a.original.length, placeholder: a.token, original: a.original },
        {
          index: 2 + a.original.length,
          length: b.original.length,
          placeholder: b.token,
          original: b.original,
        },
      ],
    });
  });

  it('keeps whole stable markers in a single insertion chunk', () => {
    const text = 'abc' + marker('1') + 'def';
    expect(stableBatchEnd(text, 0, 18)).toBe(3);
    expect(stableBatchEnd(text, 3, text.length)).toBe(text.length);
  });
});

describe('backup import', () => {
  it('accepts legacy backups and stable rules without a schema-version change', () => {
    const bundle = {
      app: 'vesper',
      exportedAt: 0,
      schemaVersion: 1,
      schemes: [
        {
          ...scheme,
          rules: ['fixed', 'numbered', 'mask'].map((mode) => ({
            ...scheme.rules[0],
            id: mode,
            mode,
          })),
        },
      ],
      sites: [
        {
          id: 'original-site',
          matchPattern: '*://*.example.com/*',
          mode: 'preview',
          schemeId: scheme.id,
          enabled: true,
        },
      ],
      settings: { globalEnabled: true, activeSchemeId: scheme.id, persistMappings: false },
    };
    expect(validateImport(bundle)).toBeNull();
    expect(validateImport({ ...bundle, schemes: [scheme] })).toBeNull();
  });
});
