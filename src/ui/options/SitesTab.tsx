/**
 * 站点拦截 Tab（文档 4.4）：情景模式切换 + 域名通配 + 行式表格 + 添加弹框。
 * - list（黑名单）模式：内置站点默认启用（预览确认）；顶部快速筛选 + 批量勾选，
 *   勾选后出现批量操作栏（启用/关闭/拦截模式/绑定方案）。
 * - global 模式：申请全局通配权限，例外主机用多行文本框维护（每行一条，支持通配/网段）。
 * 添加经弹框填写各字段；selector 覆盖为行内「编辑」展开项。
 */
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_EXCLUDE_HOSTS,
  genId,
  normalizeHost,
  SITE_CATEGORY_ORDER,
} from '../../core/presets';
import type { Scheme, SiteCategory, SiteMode, SiteRule, SiteScope } from '../../core/types';
import { sendMessage } from '../../messages';
import {
  ensureSeeded,
  getRemovableOrigins,
  getSchemes,
  getSites,
  saveSites,
  getSettings,
  updateSettings,
  sitePermissionOrigins,
  isValidHostPattern,
} from '../../storage';
import { useI18n } from '../../i18n';
import Toggle from '../Toggle';

/** 表格列宽：选择 / 名称 / 域名 / 状态 / 方案 / 拦截模式 / 操作 */
const COLS = 'grid-cols-[24px_minmax(100px,1fr)_minmax(130px,1.2fr)_80px_150px_150px_64px]';

const BATCH_PLACEHOLDER = '__placeholder__';
const BATCH_FOLLOW_ACTIVE = '__follow__';

type Filter = 'all' | SiteCategory;

const EditIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);
const TrashIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
);

/** 例外主机文本框：按行拆分、去空、去重（保留顺序，不做严格校验以支持网段/IPv6） */
function parseExcludeText(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const v = raw.trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/** 生效标记：模式卡片右侧的小图标（实心圆 + 白勾），标识「当前正在启用」 */
function ActiveBadge({ title }: { title: string }) {
  return (
    <span className="inline-flex shrink-0 items-center" title={title} aria-label={title}>
      <svg width="17" height="17" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="10" fill="currentColor" />
        <path
          d="M8 12.4l2.6 2.6L16 9.5"
          fill="none"
          stroke="#ffffff"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export default function SitesTab() {
  const { m, text, pluralMessage, siteDisplayName, schemeDisplayName } = useI18n();
  const [sites, setSites] = useState<SiteRule[]>([]);
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [scope, setScope] = useState<SiteScope>('list');
  /** 例外文本框的编辑态与已保存基线（未保存时保存按钮显示黑色，保存后变为灰色） */
  const [excludeText, setExcludeText] = useState('');
  const [savedExcludeText, setSavedExcludeText] = useState('');
  const [savingExclude, setSavingExclude] = useState(false);
  const [excludeJustSaved, setExcludeJustSaved] = useState(false);
  const siteSaveTimer = useRef<number | null>(null);
  const sitesRef = useRef<SiteRule[]>([]);
  const [globalGranted, setGlobalGranted] = useState(false);
  const [permissionsChecked, setPermissionsChecked] = useState(false);
  const [grantedSites, setGrantedSites] = useState<Set<string>>(new Set());
  const [globalMode, setGlobalMode] = useState<SiteMode>('preview');
  const [notice, setNotice] = useState('');
  const [noticeTone, setNoticeTone] = useState<'info' | 'error'>('info');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAdd, setShowAdd] = useState(false);
  const [addError, setAddError] = useState('');
  const [draft, setDraft] = useState({
    name: '',
    host: '',
    category: 'custom' as SiteCategory,
    schemeId: '',
    mode: 'preview' as SiteMode,
  });

  sitesRef.current = sites;
  const excludeDirty = excludeText !== savedExcludeText;

  useEffect(() => {
    void ensureSeeded()
      .then(() => Promise.all([getSites(), getSchemes(), getSettings()]))
      .then(([s, sch, st]) => {
        setSites(s);
        setSchemes(sch);
        setScope(st?.siteScope ?? 'list');
        setGlobalMode(st?.globalMode ?? 'preview');
        const exclude = st?.excludeHosts ?? DEFAULT_EXCLUDE_HOSTS;
        const joined = exclude.join('\n');
        setExcludeText(joined);
        setSavedExcludeText(joined);
      });
  }, []);

  // 卸载时落盘挂起的站点文本字段防抖编辑，避免切 Tab 丢失
  useEffect(() => {
    return () => {
      if (siteSaveTimer.current != null) {
        window.clearTimeout(siteSaveTimer.current);
        siteSaveTimer.current = null;
        void saveSites(sitesRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!showAdd) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowAdd(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAdd]);

  const permissionKey = sites.map((s) => `${s.id}:${s.host}`).join('|');

  useEffect(() => {
    let stopped = false;
    async function refreshPermissions() {
      const currentSites = sitesRef.current;
      const [global, granted] = await Promise.all([
        chrome.permissions.contains({ origins: ['*://*/*'] }),
        Promise.all(
          currentSites.map(async (site) =>
            (await chrome.permissions
              .contains({ origins: sitePermissionOrigins(site.host) })
              .catch(() => false))
              ? site.id
              : null,
          ),
        ),
      ]);
      if (stopped) return;
      setGlobalGranted(global);
      setGrantedSites(new Set(granted.filter((id) => id !== null)));
      setPermissionsChecked(true);
    }
    void refreshPermissions();
    chrome.permissions.onAdded.addListener(refreshPermissions);
    chrome.permissions.onRemoved.addListener(refreshPermissions);
    return () => {
      stopped = true;
      chrome.permissions.onAdded.removeListener(refreshPermissions);
      chrome.permissions.onRemoved.removeListener(refreshPermissions);
    };
  }, [permissionKey]);

  async function persistSites(next: SiteRule[], refreshRegistrations = true) {
    if (siteSaveTimer.current != null) {
      window.clearTimeout(siteSaveTimer.current);
      siteSaveTimer.current = null;
    }
    sitesRef.current = next;
    setSites(next);
    await saveSites(next);
    if (refreshRegistrations) {
      await sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
    }
  }

  /** 仅修改站点文本字段（名称 / 选择器）：本地立即回显 + 300ms 防抖落盘，不触发脚本重注册 */
  function updateSiteFieldDebounced(id: string, patch: Partial<SiteRule>) {
    const next = sitesRef.current.map((s) => (s.id === id ? { ...s, ...patch } : s));
    sitesRef.current = next;
    setSites(next);
    if (siteSaveTimer.current != null) window.clearTimeout(siteSaveTimer.current);
    siteSaveTimer.current = window.setTimeout(() => {
      siteSaveTimer.current = null;
      void saveSites(sitesRef.current);
    }, 300);
  }

  function flushSiteFieldSave() {
    if (siteSaveTimer.current == null) return;
    window.clearTimeout(siteSaveTimer.current);
    siteSaveTimer.current = null;
    void saveSites(sitesRef.current);
  }

  async function persistScope(next: SiteScope) {
    await updateSettings({ siteScope: next });
    setScope(next);
    await sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
  }

  function showNoticeMessage(text: string, tone: 'info' | 'error' = 'info') {
    setNotice(text);
    setNoticeTone(tone);
  }

  async function enableGlobal() {
    const granted = await chrome.permissions.request({ origins: ['*://*/*'] }).catch(() => false);
    if (!granted) {
      showNoticeMessage(m.options.globalPermissionDenied, 'error');
      return;
    }
    setGlobalGranted(true);
    showNoticeMessage(m.options.refreshHint, 'info');
    await persistScope('global');
  }

  async function onSaveExcludeHosts() {
    if (!excludeDirty || savingExclude) return;
    setSavingExclude(true);
    try {
      const next = parseExcludeText(excludeText);
      // 保存后 content script 会因 storage 变更自动刷新判定，无需再注册
      await updateSettings({ excludeHosts: next });
      const normalized = next.join('\n');
      setExcludeText(normalized);
      setSavedExcludeText(normalized);
      setExcludeJustSaved(true);
    } finally {
      setSavingExclude(false);
    }
  }

  /** 全局模式拦截模式变更：写入 settings，content script 监听 storage 变化自动刷新 */
  async function persistGlobalMode(next: SiteMode) {
    setGlobalMode(next);
    await updateSettings({ globalMode: next });
  }

  /** 单个站点启停（状态列点击）：启用申请权限，停用按引用计数安全交还权限 */
  async function toggleSite(site: SiteRule) {
    const enable = !site.enabled || !grantedSites.has(site.id);
    const next = sitesRef.current.map((s) => (s.id === site.id ? { ...s, enabled: enable } : s));
    if (enable) {
      const origins = sitePermissionOrigins(site.host);
      const granted = await chrome.permissions.request({ origins }).catch(() => false);
      if (!granted) {
        showNoticeMessage(m.options.permissionDenied, 'error');
        return;
      }
      showNoticeMessage(m.options.refreshHint, 'info');
    } else {
      const removable = getRemovableOrigins(
        [site],
        next.filter((s) => s.id !== site.id),
        scope,
      );
      if (removable.length > 0) {
        await chrome.permissions.remove({ origins: removable }).catch(() => {});
      }
      showNoticeMessage('');
    }
    await persistSites(next, true);
  }

  function updateSiteMeta(id: string, patch: Partial<SiteRule>) {
    void persistSites(
      sitesRef.current.map((s) => (s.id === id ? { ...s, ...patch } : s)),
      false,
    );
  }

  async function deleteSite(site: SiteRule) {
    const remaining = sitesRef.current.filter((s) => s.id !== site.id);
    setSelected((prev) => {
      if (!prev.has(site.id)) return prev;
      const next = new Set(prev);
      next.delete(site.id);
      return next;
    });
    if (site.enabled) {
      const removable = getRemovableOrigins([site], remaining, scope);
      if (removable.length > 0) {
        await chrome.permissions.remove({ origins: removable }).catch(() => {});
      }
    }
    await persistSites(remaining, true);
  }

  function openAdd() {
    setDraft({ name: '', host: '', category: 'custom', schemeId: '', mode: 'preview' });
    setAddError('');
    showNoticeMessage('');
    setShowAdd(true);
  }

  function submitAdd() {
    const host = draft.host.trim().toLowerCase().replace(/\.$/, '');
    if (!host) {
      setAddError(m.options.addSiteEmpty);
      return;
    }
    if (!isValidHostPattern(host)) {
      setAddError(m.options.invalidDomain);
      return;
    }
    if (sitesRef.current.some((s) => normalizeHost(s.host) === normalizeHost(host))) {
      setAddError(m.options.duplicateDomain);
      return;
    }
    const site: SiteRule = {
      id: genId(),
      host,
      name: draft.name.trim() || undefined,
      schemeId: draft.schemeId,
      enabled: false,
      mode: draft.mode,
      category: draft.category,
    };
    void persistSites([...sitesRef.current, site], true);
    setAddError('');
    setShowAdd(false);
    showNoticeMessage(m.options.addSiteSuccess, 'info');
  }

  function copyAiPrompt(host: string) {
    const prompt = text('options.selectorAiPrompt', {
      host: host || m.options.selectorHostFallback,
    });
    void navigator.clipboard
      .writeText(prompt)
      .then(() => showNoticeMessage(m.options.aiPromptCopied, 'info'))
      .catch(() => showNoticeMessage(m.common.copyFailed, 'error'));
  }

  // ---------- 批量选择与操作 ----------

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Set());
  }

  /** 批量启用：一次性申请所有选中站点权限后启用 */
  async function batchEnable() {
    const targets = sitesRef.current.filter((s) => selected.has(s.id));
    if (targets.length === 0) {
      clearSelection();
      return;
    }
    const origins = Array.from(new Set(targets.flatMap((s) => sitePermissionOrigins(s.host))));
    const granted = await chrome.permissions.request({ origins }).catch(() => false);
    if (!granted) {
      showNoticeMessage(m.options.permissionDenied, 'error');
      return;
    }
    await persistSites(
      sitesRef.current.map((s) => (selected.has(s.id) ? { ...s, enabled: true } : s)),
      true,
    );
    showNoticeMessage(m.options.refreshHint, 'info');
    clearSelection();
  }

  /** 批量关闭：停用并安全交还不再需要的权限 */
  async function batchDisable() {
    const targets = sitesRef.current.filter((s) => selected.has(s.id) && s.enabled);
    const next = sitesRef.current.map((s) => (selected.has(s.id) ? { ...s, enabled: false } : s));
    const removable = getRemovableOrigins(targets, next, scope);
    if (removable.length) await chrome.permissions.remove({ origins: removable }).catch(() => {});
    await persistSites(next, true);
    clearSelection();
  }

  function batchSetMode(mode: SiteMode) {
    void persistSites(
      sitesRef.current.map((s) => (selected.has(s.id) ? { ...s, mode } : s)),
      false,
    );
    clearSelection();
  }

  function batchSetScheme(schemeId: string) {
    void persistSites(
      sitesRef.current.map((s) => (selected.has(s.id) ? { ...s, schemeId } : s)),
      false,
    );
    clearSelection();
  }

  const filteredSites =
    filter === 'all' ? sites : sites.filter((s) => (s.category ?? 'custom') === filter);
  const allSelected = filteredSites.length > 0 && filteredSites.every((s) => selected.has(s.id));

  function toggleSelectAll() {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(filteredSites.map((s) => s.id)));
  }

  /** 单个站点行 + 行内高级展开区 */
  function renderSite(site: SiteRule) {
    const isOpen = expanded[site.id] ?? false;
    return (
      <div key={site.id} className="border-t border-[var(--vesper-border)]">
        <div
          className={`grid ${COLS} items-center gap-3 px-3 py-2 transition-colors hover:bg-neutral-50`}
        >
          <input
            type="checkbox"
            className="accent-black"
            checked={selected.has(site.id)}
            onChange={() => toggleSelect(site.id)}
          />
          <input
            className="min-w-0 w-full rounded border border-transparent bg-transparent px-1.5 py-0.5 text-sm outline-none hover:border-[var(--vesper-border)] focus:border-black"
            value={site.name ?? ''}
            onChange={(e) => updateSiteFieldDebounced(site.id, { name: e.target.value })}
            onBlur={flushSiteFieldSave}
            placeholder={(() => {
              const display = siteDisplayName(site.host);
              return display && display !== site.host ? display : m.options.siteNamePlaceholder;
            })()}
          />
          <span
            className="min-w-0 truncate font-mono text-xs text-[var(--vesper-text-dim)]"
            title={site.host}
          >
            {site.host}
          </span>
          <Toggle
            checked={site.enabled && grantedSites.has(site.id)}
            onChange={() => void toggleSite(site)}
            title={site.enabled && grantedSites.has(site.id) ? m.common.disable : m.common.enable}
          />
          <select
            className="w-full rounded border border-[var(--vesper-border)] bg-white px-1.5 py-1 text-xs"
            value={schemes.some((s) => s.id === site.schemeId) ? site.schemeId : ''}
            onChange={(e) => updateSiteMeta(site.id, { schemeId: e.target.value })}
          >
            <option value="">{m.options.followActive}</option>
            {schemes.map((s) => (
              <option key={s.id} value={s.id}>
                {schemeDisplayName(s)}
              </option>
            ))}
          </select>
          <select
            className="w-full rounded border border-[var(--vesper-border)] bg-white px-1.5 py-1 text-xs"
            value={site.mode}
            onChange={(e) => updateSiteMeta(site.id, { mode: e.target.value as SiteMode })}
          >
            <option value="preview">{m.options.modePreview}</option>
            <option value="auto">{m.options.modeAuto}</option>
            <option value="warn-only">{m.options.modeWarnOnly}</option>
          </select>
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              className={`rounded p-1 hover:bg-neutral-200 ${isOpen ? 'text-black' : 'text-neutral-500'}`}
              title={m.common.edit}
              onClick={() => setExpanded({ ...expanded, [site.id]: !isOpen })}
            >
              {EditIcon}
            </button>
            <button
              type="button"
              className="rounded p-1 text-neutral-500 hover:bg-neutral-200 hover:text-black"
              title={m.common.delete}
              onClick={() => void deleteSite(site)}
            >
              {TrashIcon}
            </button>
          </div>
        </div>
        {isOpen && (
          <div
            className={`grid ${COLS} items-center gap-3 border-t border-dashed border-[var(--vesper-border)] bg-neutral-50 px-3 py-2 text-xs`}
          >
            <div />
            <div className="col-span-2 space-y-1">
              <p className="text-[var(--vesper-text-dim)]">{m.options.selectorHelp}</p>
              <input
                className="w-full rounded border border-[var(--vesper-border)] bg-white px-1.5 py-1 font-mono"
                placeholder={m.options.selectorPlaceholder}
                value={site.selector ?? ''}
                onChange={(e) =>
                  updateSiteFieldDebounced(site.id, { selector: e.target.value || undefined })
                }
                onBlur={flushSiteFieldSave}
              />
            </div>
            <div />
            <button
              type="button"
              className="w-full rounded border border-[var(--vesper-border)] bg-white px-1.5 py-1 text-[var(--vesper-text-dim)] hover:border-black"
              onClick={() => copyAiPrompt(site.host)}
            >
              {m.options.copyAiPrompt}
            </button>
            <div />
            <div />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 情景模式切换：选中项标题高亮 + 生效图标 */}
      <section>
        <h3 className="mb-2 text-sm font-semibold">{m.options.scopeTitle}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            className={`rounded-lg border p-3 text-start text-sm ${
              scope === 'global'
                ? 'border-black bg-neutral-50'
                : 'border-[var(--vesper-border)] bg-white hover:border-neutral-400'
            }`}
            onClick={() => {
              if (scope !== 'global' || !globalGranted) void enableGlobal();
            }}
          >
            <div className="flex items-center">
              <span
                className={
                  scope === 'global'
                    ? 'font-semibold text-black'
                    : 'font-medium text-[var(--vesper-text-dim)]'
                }
              >
                {m.options.scopeGlobal}
              </span>
              {scope === 'global' && globalGranted && (
                <span className="ms-auto">
                  <ActiveBadge title={m.options.scopeActive} />
                </span>
              )}
            </div>
            <div className="mt-1 text-xs text-[var(--vesper-text-dim)]">
              {m.options.scopeGlobalDesc}
            </div>
            {permissionsChecked && !globalGranted && (
              <span
                data-testid="global-need-grant"
                className="mt-1.5 block text-xs font-medium text-red-600"
              >
                {m.options.scopeGlobalNeedGrant}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`rounded-lg border p-3 text-start text-sm ${
              scope === 'list'
                ? 'border-black bg-neutral-50'
                : 'border-[var(--vesper-border)] bg-white hover:border-neutral-400'
            }`}
            onClick={() => scope !== 'list' && void persistScope('list')}
          >
            <div className="flex items-center">
              <span
                className={
                  scope === 'list'
                    ? 'font-semibold text-black'
                    : 'font-medium text-[var(--vesper-text-dim)]'
                }
              >
                {m.options.scopeList}
              </span>
              {scope === 'list' && (
                <span className="ms-auto">
                  <ActiveBadge title={m.options.scopeActive} />
                </span>
              )}
            </div>
            <div className="mt-1 text-xs text-[var(--vesper-text-dim)]">
              {m.options.scopeListDesc}
            </div>
          </button>
        </div>
      </section>

      {notice && (
        <div
          data-testid="sites-notice"
          className={`text-sm ${
            noticeTone === 'error' ? 'font-medium text-red-600' : 'text-neutral-600'
          }`}
        >
          {notice}
        </div>
      )}

      {scope === 'global' ? (
        /* 全局模式：拦截模式 + 例外主机（多行文本框，每行一条） */
        <section className="space-y-4">
          {permissionsChecked && !globalGranted && (
            <div
              data-testid="global-ungranted-alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-600"
            >
              <span className="font-medium">{m.options.scopeGlobalUngrantedAlert}</span>
              <button
                type="button"
                onClick={() => void enableGlobal()}
                className="rounded bg-red-600 px-2.5 py-1 font-medium text-white hover:bg-red-700"
              >
                {m.options.grantNow}
              </button>
            </div>
          )}
          {/* 拦截模式 */}
          <div>
            <h4 className="mb-1 text-sm font-medium">{m.options.globalModeTitle}</h4>
            <p className="mb-2 text-xs text-[var(--vesper-text-dim)]">{m.options.globalModeHint}</p>
            <select
              className="w-full max-w-xs rounded-md border border-[var(--vesper-border)] bg-white px-3 py-2 text-sm"
              value={globalMode}
              onChange={(e) => void persistGlobalMode(e.target.value as SiteMode)}
            >
              <option value="preview">{m.options.modePreview}</option>
              <option value="auto">{m.options.modeAuto}</option>
              <option value="warn-only">{m.options.modeWarnOnly}</option>
            </select>
          </div>
          {/* 例外主机 */}
          <div>
            <h4 className="mb-1 text-sm font-medium">{m.options.excludeListTitle}</h4>
            <p className="mb-1 text-xs text-[var(--vesper-text-dim)]">
              {m.options.excludeListHint}
            </p>
            <p className="mb-2 text-[11px] text-[var(--vesper-text-dim)]">
              {m.options.excludeListTip}
            </p>
            <textarea
              data-testid="exclude-hosts-textarea"
              className="h-44 w-full resize-y rounded-md border border-[var(--vesper-border)] bg-white px-3 py-2 font-mono text-xs leading-5 outline-none focus:border-black"
              value={excludeText}
              onChange={(e) => {
                setExcludeText(e.target.value);
                if (excludeJustSaved) setExcludeJustSaved(false);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void onSaveExcludeHosts();
                }
              }}
              spellCheck={false}
              placeholder={m.options.excludeEmpty}
            />
            <div className="mt-2.5 flex items-center gap-3">
              <button
                type="button"
                data-testid="save-exclude-hosts"
                disabled={!excludeDirty || savingExclude}
                onClick={() => void onSaveExcludeHosts()}
                className={`rounded-md px-4 py-1.5 text-xs font-medium transition-colors ${
                  excludeDirty
                    ? 'cursor-pointer bg-black text-white hover:bg-neutral-800'
                    : 'cursor-not-allowed bg-neutral-200 text-neutral-500'
                }`}
              >
                {m.common.save}
              </button>
              {excludeJustSaved && !excludeDirty && (
                <span className="text-xs text-[var(--vesper-text-dim)]">
                  {m.options.excludeSaved}
                </span>
              )}
            </div>
          </div>
        </section>
      ) : (
        /* list（黑名单）模式：顶部筛选 + 添加按钮 + 批量操作 + 行式表格 */
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1">
              {(['all', ...SITE_CATEGORY_ORDER] as Filter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`rounded-full px-3 py-1 text-xs ${
                    filter === f
                      ? 'bg-black text-white'
                      : 'border border-[var(--vesper-border)] text-[var(--vesper-text-dim)] hover:border-black'
                  }`}
                  onClick={() => {
                    if (filter !== f) {
                      setFilter(f);
                      clearSelection();
                    }
                  }}
                >
                  {f === 'all' ? m.options.filterAll : m.options.categoryNames[f]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md bg-black px-4 py-1.5 text-sm font-medium text-white hover:brightness-150"
              onClick={openAdd}
            >
              {m.options.addSite}
            </button>
          </div>

          {/* 批量操作栏：有勾选时出现 */}
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--vesper-border)] bg-neutral-50 px-3 py-2 text-xs">
              <span className="font-medium">
                {pluralMessage(m.options.selectedCount, selected.size)}
              </span>
              <button
                type="button"
                className="rounded border border-[var(--vesper-border)] bg-white px-2 py-1 hover:border-black"
                onClick={() => void batchEnable()}
              >
                {m.common.enable}
              </button>
              <button
                type="button"
                className="rounded border border-[var(--vesper-border)] bg-white px-2 py-1 hover:border-black"
                onClick={() => void batchDisable()}
              >
                {m.options.batchDisable}
              </button>
              <select
                aria-label={m.options.batchMode}
                className="rounded border border-[var(--vesper-border)] bg-white px-2 py-1"
                value={BATCH_PLACEHOLDER}
                onChange={(e) => {
                  if (e.target.value !== BATCH_PLACEHOLDER) {
                    batchSetMode(e.target.value as SiteMode);
                  }
                }}
              >
                <option value={BATCH_PLACEHOLDER}>{m.options.batchMode}</option>
                <option value="preview">{m.options.modePreview}</option>
                <option value="auto">{m.options.modeAuto}</option>
                <option value="warn-only">{m.options.modeWarnOnly}</option>
              </select>
              <select
                aria-label={m.options.batchBindScheme}
                className="rounded border border-[var(--vesper-border)] bg-white px-2 py-1"
                value={BATCH_PLACEHOLDER}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === BATCH_PLACEHOLDER) return;
                  batchSetScheme(val === BATCH_FOLLOW_ACTIVE ? '' : val);
                }}
              >
                <option value={BATCH_PLACEHOLDER}>{m.options.batchBindScheme}</option>
                <option value={BATCH_FOLLOW_ACTIVE}>{m.options.followActive}</option>
                {schemes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {schemeDisplayName(s)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ms-auto text-[var(--vesper-text-dim)] hover:text-black"
                onClick={clearSelection}
              >
                {m.options.clearSelection}
              </button>
            </div>
          )}

          <div className="overflow-hidden rounded-lg border border-[var(--vesper-border)] bg-white">
            <div
              className={`grid ${COLS} items-center gap-3 border-b border-[var(--vesper-border)] bg-neutral-50 px-3 py-2 text-[11px] font-medium text-[var(--vesper-text-dim)]`}
            >
              <input
                type="checkbox"
                className="accent-black"
                checked={allSelected}
                onChange={toggleSelectAll}
              />
              <span>{m.options.siteColName}</span>
              <span>{m.options.siteColHost}</span>
              <span>{m.options.siteColStatus}</span>
              <span>{m.options.bindScheme}</span>
              <span>{m.options.siteColMode}</span>
              <span className="text-end">{m.options.siteColActions}</span>
            </div>
            {filteredSites.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-[var(--vesper-text-dim)]">
                {m.options.noRulesMatchFilter}
              </div>
            ) : (
              filteredSites.map((site) => renderSite(site))
            )}
          </div>
        </section>
      )}

      {/* 添加站点弹框：禁用点击遮罩误关，校验提示内联展示 */}
      {showAdd && (
        <div
          data-testid="add-site-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={m.options.addSiteTitle}
            className="w-full max-w-md rounded-xl border border-[var(--vesper-border)] bg-white p-5 shadow-xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold">{m.options.addSiteTitle}</h3>
              <button
                type="button"
                aria-label={m.options.closeModal}
                title={m.options.closeModal}
                className="rounded p-1 text-neutral-500 hover:bg-neutral-100 hover:text-black"
                onClick={() => setShowAdd(false)}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
            <div className="space-y-3 text-sm">
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--vesper-text-dim)]">
                  {m.options.fieldName}
                </span>
                <input
                  className="w-full rounded-md border border-[var(--vesper-border)] px-3 py-2 outline-none focus:border-black"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder={m.options.siteNamePlaceholder}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--vesper-text-dim)]">
                  {m.options.fieldHost}
                </span>
                <input
                  className="w-full rounded-md border border-[var(--vesper-border)] px-3 py-2 font-mono outline-none focus:border-black"
                  value={draft.host}
                  onChange={(e) => {
                    setDraft({ ...draft, host: e.target.value });
                    if (addError) setAddError('');
                  }}
                  placeholder="*.example.com"
                  autoFocus
                />
                <span className="mt-1 block text-[11px] text-[var(--vesper-text-dim)]">
                  {m.options.hostWildcardHint}
                </span>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--vesper-text-dim)]">
                    {m.options.fieldCategory}
                  </span>
                  <select
                    className="w-full rounded-md border border-[var(--vesper-border)] bg-white px-2 py-2"
                    value={draft.category}
                    onChange={(e) =>
                      setDraft({ ...draft, category: e.target.value as SiteCategory })
                    }
                  >
                    {SITE_CATEGORY_ORDER.map((c) => (
                      <option key={c} value={c}>
                        {m.options.categoryNames[c]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs text-[var(--vesper-text-dim)]">
                    {m.options.siteColMode}
                  </span>
                  <select
                    className="w-full rounded-md border border-[var(--vesper-border)] bg-white px-2 py-2"
                    value={draft.mode}
                    onChange={(e) => setDraft({ ...draft, mode: e.target.value as SiteMode })}
                  >
                    <option value="preview">{m.options.modePreview}</option>
                    <option value="auto">{m.options.modeAuto}</option>
                    <option value="warn-only">{m.options.modeWarnOnly}</option>
                  </select>
                </label>
              </div>
              <label className="block">
                <span className="mb-1 block text-xs text-[var(--vesper-text-dim)]">
                  {m.options.bindScheme}
                </span>
                <select
                  className="w-full rounded-md border border-[var(--vesper-border)] bg-white px-2 py-2"
                  value={draft.schemeId}
                  onChange={(e) => setDraft({ ...draft, schemeId: e.target.value })}
                >
                  <option value="">{m.options.followActive}</option>
                  {schemes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {schemeDisplayName(s)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {addError && <div className="mt-3 text-xs text-red-600">{addError}</div>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-md border border-[var(--vesper-border)] px-4 py-2 text-sm hover:border-black"
                onClick={() => setShowAdd(false)}
              >
                {m.common.cancel}
              </button>
              <button
                type="button"
                className="rounded-md bg-black px-4 py-2 text-sm font-medium text-white hover:brightness-150"
                onClick={submitAdd}
              >
                {m.common.add}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
