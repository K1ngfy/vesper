import { describe, expect, it } from 'vitest';
import {
  buildUpdateReadyState,
  compareVersions,
  hasAvailableUpdate,
  isNewerVersion,
  isUpdateReadyToReload,
  normalizeVersion,
  resolveStoreUpdateCheck,
} from '../src/core/update';

describe('版本比较与 Chrome 应用商店更新状态解析', () => {
  it('normalizeVersion 支持前导 v/V 与构建元数据剥离，拒绝非法输入', () => {
    expect(normalizeVersion('v0.3.7')).toBe('0.3.7');
    expect(normalizeVersion('V1.10.2+20261125')).toBe('1.10.2');
    expect(normalizeVersion('0.3.0-rc.1')).toBe('0.3.0-rc.1');
    expect(normalizeVersion('')).toBe('');
    expect(normalizeVersion('latest')).toBe('');
  });

  it('compareVersions 与 isNewerVersion 正确处理多位数修订号与预发布后缀', () => {
    expect(isNewerVersion('0.3.6', '0.3.7')).toBe(true);
    expect(isNewerVersion('0.3.7', 'v0.3.10')).toBe(true);
    expect(isNewerVersion('0.3.10', '0.3.7')).toBe(false);
    expect(isNewerVersion('0.3.7', '0.3.7')).toBe(false);
    expect(compareVersions('0.3.7', '0.3.7-rc.1')).toBe(1);
    expect(compareVersions('0.3.7-alpha.10', '0.3.7-alpha.2')).toBe(1);
  });

  it('hasAvailableUpdate 与 isUpdateReadyToReload 正确判定角标及重启就绪状态', () => {
    expect(hasAvailableUpdate('0.3.7', undefined)).toBe(false);
    expect(
      hasAvailableUpdate('0.3.7', {
        checkedAt: 1000,
        status: 'update_available',
        latestVersion: '0.3.8',
      }),
    ).toBe(true);
    expect(
      hasAvailableUpdate('0.3.8', {
        checkedAt: 1000,
        status: 'update_available',
        latestVersion: '0.3.8',
        ready: true,
      }),
    ).toBe(false);

    expect(
      isUpdateReadyToReload('0.3.7', {
        checkedAt: 1000,
        status: 'update_available',
        latestVersion: '0.3.8',
        ready: true,
      }),
    ).toBe(true);
    // ready 未显式置 false 的历史/简写结构同样允许直接重启
    expect(
      isUpdateReadyToReload('0.3.7', {
        checkedAt: 1000,
        status: 'update_available',
        latestVersion: '0.3.8',
      }),
    ).toBe(true);
    expect(
      isUpdateReadyToReload('0.3.7', {
        checkedAt: 1000,
        status: 'update_available',
        latestVersion: '0.3.8',
        ready: false,
      }),
    ).toBe(false);
    expect(
      isUpdateReadyToReload('0.3.8', {
        checkedAt: 1000,
        status: 'update_available',
        latestVersion: '0.3.8',
        ready: true,
      }),
    ).toBe(false);
  });

  it('buildUpdateReadyState 处理 chrome.runtime.onUpdateAvailable 回调详情', () => {
    expect(buildUpdateReadyState('0.3.7', '0.3.8', 2000)).toEqual({
      checkedAt: 2000,
      status: 'update_available',
      latestVersion: '0.3.8',
      ready: true,
    });
    expect(buildUpdateReadyState('0.3.7', '0.3.7', 2000)).toBeNull();
    expect(buildUpdateReadyState('0.3.7', '0.3.6', 2000)).toBeNull();
    expect(buildUpdateReadyState('0.3.7', 'invalid', 2000)).toBeNull();
  });

  it('resolveStoreUpdateCheck 正确处理 update_available / no_update / throttled / unsupported 与既有 ready 状态', () => {
    // 发现新版本且此前尚未就绪 → ready: false（后台下载中）
    expect(resolveStoreUpdateCheck('0.3.7', 'update_available', '0.3.8', undefined, 100)).toEqual({
      checkedAt: 100,
      status: 'update_available',
      latestVersion: '0.3.8',
      ready: false,
    });

    // 同版本已由 onUpdateAvailable 标记 ready: true → 保留 ready: true
    expect(
      resolveStoreUpdateCheck(
        '0.3.7',
        'update_available',
        '0.3.8',
        { checkedAt: 50, status: 'update_available', latestVersion: '0.3.8', ready: true },
        200,
      ),
    ).toEqual({
      checkedAt: 200,
      status: 'update_available',
      latestVersion: '0.3.8',
      ready: true,
    });

    // 商店发布更新的 0.3.9 时重置 ready: false
    expect(
      resolveStoreUpdateCheck(
        '0.3.7',
        'update_available',
        '0.3.9',
        { checkedAt: 50, status: 'update_available', latestVersion: '0.3.8', ready: true },
        250,
      ),
    ).toEqual({
      checkedAt: 250,
      status: 'update_available',
      latestVersion: '0.3.9',
      ready: false,
    });

    // update_available 但版本号无效/不高于当前：若已有 ready 状态则保留，否则回退 no_update
    expect(
      resolveStoreUpdateCheck(
        '0.3.7',
        'update_available',
        '0.3.7',
        { checkedAt: 50, status: 'update_available', latestVersion: '0.3.8', ready: true },
        260,
      ),
    ).toEqual({
      checkedAt: 260,
      status: 'update_available',
      latestVersion: '0.3.8',
      ready: true,
    });
    expect(resolveStoreUpdateCheck('0.3.7', 'update_available', '', undefined, 270)).toEqual({
      checkedAt: 270,
      status: 'no_update',
    });

    // no_update：若先前已下载好新版本（ready: true）则保留重启提示，否则清除旧版本号
    expect(
      resolveStoreUpdateCheck(
        '0.3.7',
        'no_update',
        undefined,
        { checkedAt: 50, status: 'update_available', latestVersion: '0.3.8', ready: true },
        300,
      ),
    ).toEqual({
      checkedAt: 300,
      status: 'update_available',
      latestVersion: '0.3.8',
      ready: true,
    });
    expect(
      resolveStoreUpdateCheck(
        '0.3.7',
        'no_update',
        undefined,
        { checkedAt: 50, status: 'update_available', latestVersion: '0.3.8', ready: false },
        300,
      ),
    ).toEqual({
      checkedAt: 300,
      status: 'no_update',
    });

    // throttled / unsupported：保留有效已缓存版本供角标展示
    expect(
      resolveStoreUpdateCheck(
        '0.3.7',
        'throttled',
        undefined,
        { checkedAt: 50, status: 'update_available', latestVersion: '0.3.8', ready: true },
        400,
      ),
    ).toEqual({
      checkedAt: 400,
      status: 'throttled',
      latestVersion: '0.3.8',
      ready: true,
    });
    expect(resolveStoreUpdateCheck('0.3.7', 'unsupported', undefined, undefined, 500)).toEqual({
      checkedAt: 500,
      status: 'unsupported',
    });
  });
});
