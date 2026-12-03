/**
 * 设置与数据 Tab（文档 4.4）：总开关、导入/导出（含敏感提醒）、
 * 映射保留开关（默认关 + 风险提示）、一键清除、关于与隐私声明。
 */
import { useEffect, useRef, useState } from 'react';
import {
  GITHUB_REPO_URL,
  hasAvailableUpdate,
  isUpdateReadyToReload,
  type UpdateState,
} from '../../core/update';
import { sendMessage } from '../../messages';
import {
  clearAll,
  clearMappingCache,
  clearStats,
  ensureSeeded,
  exportAll,
  getMappingCacheBytes,
  getSettings,
  getStatsBytes,
  getUpdateState,
  importAll,
  UPDATE_STATE_KEY,
  updateSettings,
  validateImport,
  type ExportBundle,
  type Settings,
} from '../../storage';
import { LOCALE_LIST, useI18n, type LocaleCode } from '../../i18n';
import Toggle from '../Toggle';

export default function SettingsTab() {
  const { m, locale, setLocale, text } = useI18n();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [updateState, setUpdateState] = useState<UpdateState | undefined>(undefined);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState('');
  const [clearedCache, setClearedCache] = useState(false);
  const [cacheBytes, setCacheBytes] = useState(0);
  const [clearedStats, setClearedStats] = useState(false);
  const [statsBytes, setStatsBytes] = useState(0);
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const clearCacheTimerRef = useRef<number | undefined>(undefined);
  const clearStatsTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    void ensureSeeded()
      .then(() =>
        Promise.all([getSettings(), getUpdateState(), getMappingCacheBytes(), getStatsBytes()]),
      )
      .then(([s, u, bytes, sBytes]) => {
        if (s) setSettings(s);
        setUpdateState(u);
        setCacheBytes(bytes);
        setStatsBytes(sBytes);
      });
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && UPDATE_STATE_KEY in changes) {
        setUpdateState(changes[UPDATE_STATE_KEY]?.newValue as UpdateState | undefined);
      }
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => {
      window.clearTimeout(clearCacheTimerRef.current);
      window.clearTimeout(clearStatsTimerRef.current);
      chrome.storage.onChanged.removeListener(onChange);
    };
  }, []);

  async function update(patch: Partial<Settings>) {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    await updateSettings(patch);
  }

  async function onExport() {
    if (!window.confirm(m.options.exportWarn)) return;
    const bundle = await exportAll();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vesper-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function onImportFile(file: File) {
    try {
      const data: unknown = JSON.parse(await file.text());
      const err = validateImport(data, locale);
      if (err) {
        setNotice(`${m.options.importInvalid}${err}`);
        return;
      }
      await importAll(data as ExportBundle);
      await sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
      setNotice(m.options.importSuccess);
      const s = await getSettings();
      if (s) setSettings(s);
    } catch {
      setNotice(`${m.options.importInvalid}${m.options.importJsonFailed}`);
    }
  }

  async function onClearAll() {
    if (!window.confirm(m.options.clearAllConfirm)) return;
    if (!window.confirm(m.options.clearAllConfirm)) return; // 二次确认
    await clearAll();
    const perms = await chrome.permissions.getAll().catch(() => ({ origins: [] as string[] }));
    const optionalOrigins = (perms.origins ?? []).filter((o) => /^(?:\*|https?):\/\//.test(o));
    if (optionalOrigins.length > 0) {
      await chrome.permissions.remove({ origins: optionalOrigins }).catch(() => {});
    }
    await sendMessage({ type: 'REFRESH_SITE_REGISTRATIONS' });
    const s = await getSettings();
    if (s) setSettings(s);
    setNotice(m.options.clearedAndReset);
  }

  async function onTogglePersistMappings(checked: boolean) {
    if (checked && !window.confirm(m.options.persistMappingsRisk)) return;
    await update({
      persistMappings: checked,
      ...(checked ? { persistMappingsUsed: true } : {}),
    });
    setCacheBytes(await getMappingCacheBytes());
  }

  async function onClearMappingCache() {
    await clearMappingCache();
    setCacheBytes(0);
    setClearedCache(true);
    window.clearTimeout(clearCacheTimerRef.current);
    clearCacheTimerRef.current = window.setTimeout(() => setClearedCache(false), 2000);
  }

  async function onToggleEnableStats(checked: boolean) {
    await update({
      enableStats: checked,
      ...(checked ? { statsUsed: true } : {}),
    });
    setStatsBytes(await getStatsBytes());
  }

  async function onClearStatsData() {
    await clearStats();
    setStatsBytes(0);
    setClearedStats(true);
    window.clearTimeout(clearStatsTimerRef.current);
    clearStatsTimerRef.current = window.setTimeout(() => setClearedStats(false), 2000);
  }

  function formatCacheSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  async function onCheckUpdate() {
    setCheckingUpdate(true);
    setUpdateMsg('');
    try {
      const next = await sendMessage({ type: 'CHECK_UPDATE' });
      setUpdateState(next);
      if (hasAvailableUpdate(version, next) && next?.latestVersion) {
        setUpdateMsg(
          isUpdateReadyToReload(version, next)
            ? text('options.updateReadyText', { version: next.latestVersion })
            : text('options.updateDownloadingText', { version: next.latestVersion }),
        );
      } else if (next?.status === 'throttled') {
        setUpdateMsg(m.options.updateThrottled);
      } else if (next?.status === 'unsupported') {
        setUpdateMsg(m.options.updateUnsupported);
      } else {
        setUpdateMsg(text('options.upToDate', { version }));
      }
    } catch {
      setUpdateMsg(text('options.checkUpdateFailed', { error: m.common.unknownError }));
    } finally {
      setCheckingUpdate(false);
    }
  }

  const version = chrome.runtime.getManifest().version;
  const hasUpdate = hasAvailableUpdate(version, updateState);
  const updateReady = isUpdateReadyToReload(version, updateState);

  return (
    <div className="max-w-2xl space-y-5">
      {/* 分组一：基础设置 */}
      <section className="space-y-2">
        <div className="px-1 text-xs font-medium text-[var(--vesper-text-dim)]">
          {m.options.basicSettings}
        </div>
        <div className="divide-y divide-[var(--vesper-border)] rounded-lg border border-[var(--vesper-border)] bg-white text-sm">
          <label className="flex items-center justify-between px-4 py-3">
            <span className="font-medium">{m.popup.globalSwitch}</span>
            <Toggle
              checked={settings?.globalEnabled ?? true}
              onChange={(v) => void update({ globalEnabled: v })}
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
            <label htmlFor="settings-language-select" className="min-w-0 flex-1">
              <span className="font-medium">{m.options.language}</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--vesper-text-dim)]">
                {m.options.languageDesc}
              </span>
            </label>
            <select
              id="settings-language-select"
              data-testid="settings-language-select"
              value={locale}
              onChange={(e) => {
                const nextLocale = e.target.value as LocaleCode;
                setSettings((prev) => (prev ? { ...prev, locale: nextLocale } : prev));
                void setLocale(nextLocale);
              }}
              className="shrink-0 rounded-md border border-[var(--vesper-border)] bg-white px-2.5 py-1.5 text-sm outline-none focus:border-black"
            >
              {LOCALE_LIST.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.nativeName}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* 分组二：高级功能 */}
      <section className="space-y-2">
        <div className="px-1 text-xs font-medium text-[var(--vesper-text-dim)]">
          {m.options.advancedFeatures}
        </div>
        <div className="divide-y divide-[var(--vesper-border)] rounded-lg border border-[var(--vesper-border)] bg-white text-sm">
          <div className="flex items-stretch justify-between gap-4 px-4 py-3">
            <label className="min-w-0 flex-1 cursor-pointer">
              <span className="font-medium">{m.options.persistMappings}</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--vesper-text-dim)]">
                {m.options.persistMappingsDesc}
              </span>
            </label>
            <div className="flex shrink-0 flex-col items-end justify-between gap-2">
              <Toggle
                checked={settings?.persistMappings ?? false}
                onChange={(v) => void onTogglePersistMappings(v)}
              />
              {Boolean(settings?.persistMappingsUsed) && !(settings?.persistMappings ?? false) && (
                <button
                  type="button"
                  data-testid="clear-mapping-cache"
                  onClick={() => void onClearMappingCache()}
                  className="whitespace-nowrap text-[10px] font-normal text-red-500/75 transition-colors hover:text-red-600 hover:underline"
                >
                  {clearedCache
                    ? m.options.clearedMappingCache
                    : `${m.options.clearMappingCache} (${formatCacheSize(cacheBytes)})`}
                </button>
              )}
            </div>
          </div>

          <label className="flex items-start justify-between gap-4 px-4 py-3">
            <span>
              <span className="font-medium">{m.options.showPasteTextPreview}</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--vesper-text-dim)]">
                {m.options.showPasteTextPreviewDesc}
              </span>
            </span>
            <Toggle
              checked={settings?.showPasteTextPreview ?? false}
              onChange={(v) => void update({ showPasteTextPreview: v })}
            />
          </label>

          <div className="flex items-stretch justify-between gap-4 px-4 py-3">
            <label className="min-w-0 flex-1 cursor-pointer">
              <span className="font-medium">{m.options.enableStats}</span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-[var(--vesper-text-dim)]">
                {m.options.enableStatsDesc}
              </span>
            </label>
            <div className="flex shrink-0 flex-col items-end justify-between gap-2">
              <Toggle
                checked={settings?.enableStats ?? false}
                onChange={(v) => void onToggleEnableStats(v)}
              />
              {Boolean(settings?.statsUsed) && !(settings?.enableStats ?? false) && (
                <button
                  type="button"
                  data-testid="clear-stats-data"
                  onClick={() => void onClearStatsData()}
                  className="whitespace-nowrap text-[10px] font-normal text-red-500/75 transition-colors hover:text-red-600 hover:underline"
                >
                  {clearedStats
                    ? m.options.clearedStatsData
                    : `${m.options.clearStatsData} (${formatCacheSize(statsBytes)})`}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="flex flex-wrap gap-3">
        <button
          className="rounded-md border border-[var(--vesper-border)] px-4 py-2 text-sm hover:border-[var(--vesper-accent)]"
          onClick={() => void onExport()}
        >
          {m.common.export} JSON
        </button>
        <button
          className="rounded-md border border-[var(--vesper-border)] px-4 py-2 text-sm hover:border-[var(--vesper-accent)]"
          onClick={() => fileRef.current?.click()}
        >
          {m.common.import} JSON
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onImportFile(f);
            e.target.value = '';
          }}
        />
        <button
          className="ms-auto rounded-md border border-neutral-300 px-4 py-2 text-sm text-neutral-500 hover:border-black"
          onClick={() => void onClearAll()}
        >
          {m.options.clearAll}
        </button>
      </section>

      {notice && <div className="text-sm text-neutral-600">{notice}</div>}

      <section className="rounded-lg border border-[var(--vesper-border)] bg-[#ffffff] p-4 text-sm">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-medium">{m.options.about}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => void onCheckUpdate()}
              className="rounded-md border border-[var(--vesper-border)] bg-white px-2.5 py-1 text-xs text-[var(--vesper-text)] transition-colors hover:border-black disabled:cursor-wait disabled:opacity-60"
            >
              {checkingUpdate ? m.options.checkingUpdate : m.options.checkUpdate}
            </button>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={m.options.githubRepo}
              title={GITHUB_REPO_URL}
              className="inline-flex items-center justify-center rounded-md p-1 text-[var(--vesper-text-dim)] transition-colors hover:bg-neutral-100 hover:text-[var(--vesper-accent)]"
            >
              <svg
                viewBox="0 0 24 24"
                width={18}
                height={18}
                fill="currentColor"
                aria-hidden="true"
                focusable="false"
              >
                <path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.438 9.8 8.205 11.387.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.745.083-.73.083-.73 1.205.085 1.838 1.238 1.838 1.238 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.295 24 17.798 24 12.5 24 5.87 18.627.5 12 .5z" />
              </svg>
            </a>
          </div>
        </div>
        {hasUpdate && updateState?.latestVersion && (
          <div
            data-testid="update-available-banner"
            className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-900"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span className="inline-block h-2 w-2 rounded-full bg-red-500" />
              {updateReady
                ? text('options.updateReadyText', { version: updateState.latestVersion })
                : text('options.updateDownloadingText', { version: updateState.latestVersion })}
            </span>
            {updateReady && (
              <button
                type="button"
                data-testid="settings-reload-extension"
                onClick={() => chrome.runtime.reload()}
                className="rounded bg-black px-2.5 py-1 font-medium text-white hover:bg-neutral-800"
              >
                {m.options.restartToUpdate}
              </button>
            )}
          </div>
        )}
        {updateMsg && !hasUpdate && (
          <div className="mb-2 text-xs text-[var(--vesper-text-dim)]">{updateMsg}</div>
        )}
        <div className="space-y-1 text-xs text-[var(--vesper-text-dim)]">
          <div>
            {m.appName} v{version} · {m.slogan}
          </div>
          <div>{m.options.updateStoreHint}</div>
          <div>{m.options.privacy}</div>
        </div>
      </section>
    </div>
  );
}
