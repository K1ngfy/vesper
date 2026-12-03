/**
 * 版本比较与 Chrome 应用商店原生更新状态解析（纯 TS，零浏览器 API 依赖，便于单测）。
 *
 * 更新机制：
 * - 完全托管给 Chrome 应用商店（chrome.runtime.onUpdateAvailable + requestUpdateCheck）；
 * - 零第三方网络请求、零外部命令拼接与下载。
 */

export const GITHUB_REPO = 'K1ngfy/vesper';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;

export type UpdateCheckStatus = 'update_available' | 'no_update' | 'throttled' | 'unsupported';

export interface UpdateState {
  checkedAt: number;
  status?: UpdateCheckStatus;
  latestVersion?: string;
  /** 新版本是否已由 Chrome 应用商店下载完成并就绪，可直接调用 chrome.runtime.reload() 应用 */
  ready?: boolean;
}

interface ParsedSemver {
  parts: number[];
  prerelease: string;
}

function parseVersion(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^[vV]/, '').split('+')[0] ?? '';
  if (!cleaned) return null;
  const hyphenIdx = cleaned.indexOf('-');
  const core = hyphenIdx === -1 ? cleaned : cleaned.slice(0, hyphenIdx);
  const prerelease = hyphenIdx === -1 ? '' : cleaned.slice(hyphenIdx + 1);
  if (!core) return null;
  const segments = core.split('.');
  const parts: number[] = [];
  for (const seg of segments) {
    if (!/^\d+$/.test(seg)) return null;
    parts.push(Number(seg));
  }
  return { parts, prerelease };
}

/** 规范化版本号（去掉前导 v/V 与构建元数据）；非法版本号返回空串 */
export function normalizeVersion(raw: string): string {
  const parsed = parseVersion(raw);
  if (!parsed) return '';
  const core = parsed.parts.join('.');
  return parsed.prerelease ? `${core}-${parsed.prerelease}` : core;
}

function comparePrerelease(a: string, b: string): number {
  const pa = a.split('.');
  const pb = b.split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const sa = pa[i];
    const sb = pb[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    if (sa === sb) continue;
    const na = /^\d+$/.test(sa);
    const nb = /^\d+$/.test(sb);
    if (na && nb) return Number(sa) > Number(sb) ? 1 : -1;
    if (na !== nb) return na ? -1 : 1;
    return sa > sb ? 1 : -1;
  }
  return 0;
}

/**
 * 比较两个语义化版本号：a > b 返回 1，a < b 返回 -1，相等或无法解析时返回 0。
 * 正式版高于同主次修订号的预发布版（如 0.3.7 > 0.3.7-rc.1）。
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa.parts[i] ?? 0;
    const vb = pb.parts[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return comparePrerelease(pa.prerelease, pb.prerelease);
}

/** candidate 是否比 current 更新 */
export function isNewerVersion(current: string, candidate: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/** 判断缓存的更新状态相对当前已安装版本是否存在可用新版本 */
export function hasAvailableUpdate(currentVersion: string, state?: UpdateState | null): boolean {
  if (!state?.latestVersion) return false;
  return isNewerVersion(currentVersion, state.latestVersion);
}

/** 判断新版本是否已经由 Chrome 下载完成并可立即重启生效 */
export function isUpdateReadyToReload(currentVersion: string, state?: UpdateState | null): boolean {
  return hasAvailableUpdate(currentVersion, state) && state?.ready !== false;
}

/** 根据 chrome.runtime.onUpdateAvailable 回调详情构造已就绪的更新状态 */
export function buildUpdateReadyState(
  currentVersion: string,
  version: string,
  checkedAt = Date.now(),
): UpdateState | null {
  const normalized = normalizeVersion(version);
  if (!normalized || !isNewerVersion(currentVersion, normalized)) return null;
  return {
    checkedAt,
    status: 'update_available',
    latestVersion: normalized,
    ready: true,
  };
}

/** 合并 chrome.runtime.requestUpdateCheck() 结果与既有的商店更新就绪状态 */
export function resolveStoreUpdateCheck(
  currentVersion: string,
  status: UpdateCheckStatus,
  version?: string,
  previous?: UpdateState | null,
  checkedAt = Date.now(),
): UpdateState {
  const prevValid = Boolean(previous && hasAvailableUpdate(currentVersion, previous));
  if (status === 'update_available') {
    const normalized = normalizeVersion(version ?? '');
    if (normalized && isNewerVersion(currentVersion, normalized)) {
      const ready = Boolean(previous?.ready && previous.latestVersion === normalized);
      return {
        checkedAt,
        status: 'update_available',
        latestVersion: normalized,
        ready,
      };
    }
    if (prevValid && previous?.ready) {
      return { ...previous, checkedAt };
    }
    return { checkedAt, status: 'no_update' };
  }
  if (status === 'no_update') {
    if (prevValid && previous?.ready) {
      return { ...previous, checkedAt };
    }
    return { checkedAt, status: 'no_update' };
  }
  if (prevValid && previous?.latestVersion) {
    return { ...previous, checkedAt, status };
  }
  return { checkedAt, status };
}
