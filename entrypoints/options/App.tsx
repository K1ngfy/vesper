/**
 * 配置页（VESPEER.md 4.4，T5）：方案管理 | 站点拦截 | 设置与数据。
 */
import { useEffect, useState } from 'react';
import { hasAvailableUpdate, isUpdateReadyToReload, type UpdateState } from '@/src/core/update';
import {
  getSettings,
  getUpdateState,
  SETTINGS_KEY,
  UPDATE_STATE_KEY,
  type Settings,
} from '@/src/storage';
import SchemesTab from '@/src/ui/options/SchemesTab';
import SitesTab from '@/src/ui/options/SitesTab';
import StatsTab from '@/src/ui/options/StatsTab';
import SettingsTab from '@/src/ui/options/SettingsTab';
import VesperLogo from '@/src/ui/VesperLogo';
import { useI18n } from '@/src/i18n';

type Tab = 'schemes' | 'sites' | 'stats' | 'settings';

export default function App() {
  const { m, text } = useI18n('optionsTitle');
  const [tab, setTab] = useState<Tab>(() => {
    if (location.hash === '#settings') return 'settings';
    if (location.hash === '#stats') return 'stats';
    return 'schemes';
  });
  const [enableStats, setEnableStats] = useState(false);
  const [updateState, setUpdateState] = useState<UpdateState | undefined>(undefined);
  const version = chrome.runtime.getManifest().version;
  const hasUpdate = hasAvailableUpdate(version, updateState);
  const updateReady = isUpdateReadyToReload(version, updateState);

  useEffect(() => {
    void Promise.all([getUpdateState(), getSettings()]).then(([u, s]) => {
      setUpdateState(u);
      setEnableStats(Boolean(s?.enableStats));
    });
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return;
      if (UPDATE_STATE_KEY in changes) {
        setUpdateState(changes[UPDATE_STATE_KEY]?.newValue as UpdateState | undefined);
      }
      if (SETTINGS_KEY in changes) {
        const next = changes[SETTINGS_KEY]?.newValue as Settings | undefined;
        setEnableStats(Boolean(next?.enableStats));
      }
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  const tabs: { id: Tab; label: string; showDot?: boolean }[] = [
    { id: 'schemes', label: m.options.tabSchemes },
    { id: 'sites', label: m.options.tabSites },
    ...(enableStats ? [{ id: 'stats' as const, label: m.options.tabStats }] : []),
    { id: 'settings', label: m.options.tabSettings, showDot: hasUpdate },
  ];

  return (
    <div className="mx-auto min-h-screen max-w-7xl p-6">
      <header className="mb-6 flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-2 text-2xl font-bold">
          <VesperLogo size={28} />
          <span>{m.appName}</span>
        </span>
        <span className="text-xs text-[var(--vesper-text-dim)]">{m.slogan}</span>
      </header>

      <nav className="mb-6 flex flex-wrap gap-2 border-b border-[var(--vesper-border)] pb-2">
        {tabs.map(({ id, label, showDot }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-t-md px-4 py-2 text-sm ${
              tab === id
                ? 'bg-[var(--vesper-accent)] font-medium text-white'
                : 'text-[var(--vesper-text-dim)] hover:text-[var(--vesper-text)]'
            }`}
          >
            <span>{label}</span>
            {showDot && (
              <span
                data-testid="options-update-dot"
                title={
                  updateState?.latestVersion
                    ? updateReady
                      ? text('options.updateReadyText', { version: updateState.latestVersion })
                      : text('options.updateAvailableText', { version: updateState.latestVersion })
                    : m.options.updateAvailableBadge
                }
                aria-label={m.options.updateAvailableBadge}
                className="inline-block h-2 w-2 shrink-0 rounded-full bg-red-500"
              />
            )}
          </button>
        ))}
      </nav>

      {tab === 'schemes' && <SchemesTab />}
      {tab === 'sites' && <SitesTab />}
      {tab === 'stats' && <StatsTab onGoSettings={() => setTab('settings')} />}
      {tab === 'settings' && <SettingsTab />}
    </div>
  );
}
