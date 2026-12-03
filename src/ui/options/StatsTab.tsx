/**
 * 脱敏统计看板 Tab（高级功能，默认关闭）：
 * - 仅展示本机最近 7 天 / 30 天匿名聚合统计，零外部图表依赖。
 * - 不记录任何敏感原文、自定义规则名称或精确时间戳事件流。
 */
import { useEffect, useMemo, useState } from 'react';
import { getDetector } from '../../core/detectors';
import {
  aggregateStats,
  createEmptyStatsStore,
  CUSTOM_RULE_KEY,
  WORKBENCH_SITE_KEY,
  type StatsStore,
} from '../../core/stats';
import {
  clearStats,
  ensureSeeded,
  getSettings,
  getStats,
  SETTINGS_KEY,
  STATS_KEY,
  type Settings,
} from '../../storage';
import { useI18n } from '../../i18n';

interface Props {
  onGoSettings?: () => void;
}

export default function StatsTab({ onGoSettings }: Props) {
  const { m, text, pluralMessage, formatNumber, formatShortDate, detectorName, siteDisplayName } =
    useI18n();
  const [rangeDays, setRangeDays] = useState<7 | 30>(7);
  const [store, setStore] = useState<StatsStore>(createEmptyStatsStore);
  const [enabled, setEnabled] = useState<boolean | null>(null);

  function formatRuleLabel(key: string): string {
    if (key === CUSTOM_RULE_KEY) return m.options.statsCustomRuleLabel;
    return detectorName(key) ?? getDetector(key)?.name ?? m.options.statsCustomRuleLabel;
  }

  function formatSiteDisplay(site: string): { primary: string; secondary?: string } {
    if (site === WORKBENCH_SITE_KEY) return { primary: m.options.statsWorkbenchLabel };
    const display = siteDisplayName(site);
    if (display && display.toLowerCase() !== site.toLowerCase()) {
      return { primary: display, secondary: site };
    }
    return { primary: site };
  }

  useEffect(() => {
    void ensureSeeded()
      .then(() => Promise.all([getSettings(), getStats()]))
      .then(([s, st]) => {
        setEnabled(Boolean(s?.enableStats));
        setStore(st);
      });

    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return;
      if (STATS_KEY in changes) {
        setStore(
          (changes[STATS_KEY]?.newValue as StatsStore | undefined) ?? createEmptyStatsStore(),
        );
      }
      if (SETTINGS_KEY in changes) {
        const nextSettings = changes[SETTINGS_KEY]?.newValue as Settings | undefined;
        setEnabled(Boolean(nextSettings?.enableStats));
      }
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  const data = useMemo(() => aggregateStats(store, rangeDays), [store, rangeDays]);
  const maxDaily = useMemo(
    () => Math.max(1, ...data.series.map((p) => p.redactions)),
    [data.series],
  );
  const hasAnyData = Object.keys(store.days).length > 0;

  async function onClearStats() {
    if (!window.confirm(m.options.statsClearConfirm)) return;
    await clearStats();
    setStore(createEmptyStatsStore());
  }

  if (enabled === false) {
    return (
      <div className="max-w-2xl rounded-lg border border-[var(--vesper-border)] bg-white p-6 text-sm">
        <p className="text-[var(--vesper-text-dim)]">{m.options.statsDisabledHint}</p>
        {onGoSettings && (
          <button
            type="button"
            onClick={onGoSettings}
            className="mt-4 rounded-md bg-[var(--vesper-accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
          >
            {m.options.statsGoSettings}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-5">
      {/* 顶部控制栏：时间范围切换 + 清空统计 */}
      <div className="flex items-center justify-between gap-3">
        <div
          className="inline-flex rounded-md border border-[var(--vesper-border)] bg-white p-0.5 text-xs"
          role="group"
        >
          {([7, 30] as const).map((days) => (
            <button
              key={days}
              type="button"
              data-testid={`stats-range-${days}`}
              onClick={() => setRangeDays(days)}
              className={`rounded px-3 py-1 transition-colors ${
                rangeDays === days
                  ? 'bg-[var(--vesper-accent)] font-medium text-white'
                  : 'text-[var(--vesper-text-dim)] hover:text-[var(--vesper-text)]'
              }`}
            >
              {days === 7 ? m.options.statsRange7 : m.options.statsRange30}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-testid="stats-clear-btn"
          disabled={!hasAnyData}
          onClick={() => void onClearStats()}
          className="rounded-md border border-[var(--vesper-border)] bg-white px-3 py-1 text-xs text-[var(--vesper-text-dim)] transition-colors hover:border-black hover:text-[var(--vesper-text)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {m.options.statsClearBtn}
        </button>
      </div>

      {/* 总览 KPI */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-lg border border-[var(--vesper-border)] bg-white px-4 py-3">
          <div className="text-[11px] text-[var(--vesper-text-dim)]">
            {m.options.statsTotalRedactions}
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-2xl font-semibold tracking-tight">
              {formatNumber(data.totalRedactions)}
            </span>
            <span className="text-xs text-[var(--vesper-text-dim)]">
              {pluralMessage(m.options.statsUnitTimes, data.totalRedactions)}
            </span>
          </div>
        </div>
        <div className="rounded-lg border border-[var(--vesper-border)] bg-white px-4 py-3">
          <div className="text-[11px] text-[var(--vesper-text-dim)]">
            {m.options.statsTotalHits}
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-2xl font-semibold tracking-tight">
              {formatNumber(data.totalHits)}
            </span>
            <span className="text-xs text-[var(--vesper-text-dim)]">
              {pluralMessage(m.options.statsUnitHits, data.totalHits)}
            </span>
          </div>
        </div>
        <div className="rounded-lg border border-[var(--vesper-border)] bg-white px-4 py-3">
          <div className="text-[11px] text-[var(--vesper-text-dim)]">
            {m.options.statsActiveDays}
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-2xl font-semibold tracking-tight">
              {formatNumber(data.activeDays)}
            </span>
            <span className="text-xs text-[var(--vesper-text-dim)]">
              / {formatNumber(data.rangeDays)}{' '}
              {pluralMessage(m.options.statsUnitDays, data.rangeDays)}
            </span>
          </div>
        </div>
      </div>

      {/* 每日柱状图 */}
      <section className="rounded-lg border border-[var(--vesper-border)] bg-white p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm font-medium">{m.options.statsDailyTrend}</span>
          {data.totalRedactions === 0 && (
            <span className="text-[11px] text-[var(--vesper-text-dim)]">
              {m.options.statsEmptySection}
            </span>
          )}
        </div>

        <div
          className={`flex h-36 items-end ${rangeDays === 7 ? 'gap-3' : 'gap-1'}`}
          role="img"
          aria-label={m.options.statsDailyTrend}
        >
          {data.series.map((point) => {
            const pct =
              point.redactions > 0
                ? Math.max(8, Math.round((point.redactions / maxDaily) * 100))
                : 2;
            return (
              <div
                key={point.date}
                title={text('options.statsBarTooltip', {
                  date: formatShortDate(point.date),
                  redactions: point.redactions,
                  redactionsUnit: pluralMessage(m.options.statsUnitTimes, point.redactions),
                  hits: point.hits,
                  hitsUnit: pluralMessage(m.options.statsUnitHits, point.hits),
                })}
                className="group flex h-full flex-1 flex-col items-center justify-end"
              >
                {rangeDays === 7 && point.redactions > 0 && (
                  <span className="mb-1 text-[10px] tabular-nums text-[var(--vesper-text-dim)]">
                    {formatNumber(point.redactions)}
                  </span>
                )}
                <div className="flex w-full flex-1 items-end">
                  <div
                    style={{ height: `${pct}%` }}
                    className={`w-full rounded-t transition-opacity ${
                      point.redactions > 0
                        ? 'bg-neutral-900 group-hover:opacity-75'
                        : 'bg-neutral-200'
                    }`}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* X 轴日期刻度 */}
        {rangeDays === 7 ? (
          <div className="mt-2 flex gap-3 text-center text-[10px] tabular-nums text-[var(--vesper-text-dim)]">
            {data.series.map((point) => (
              <span key={point.date} className="flex-1">
                {formatShortDate(point.date)}
              </span>
            ))}
          </div>
        ) : (
          <div className="mt-2 flex justify-between text-[10px] tabular-nums text-[var(--vesper-text-dim)]">
            <span>{data.series[0] ? formatShortDate(data.series[0].date) : ''}</span>
            <span>
              {data.series[Math.floor(data.series.length / 2)]
                ? formatShortDate(data.series[Math.floor(data.series.length / 2)]!.date)
                : ''}
            </span>
            <span>
              {data.series[data.series.length - 1]
                ? formatShortDate(data.series[data.series.length - 1]!.date)
                : ''}
            </span>
          </div>
        )}
      </section>

      {/* 规则排行 & 站点分布 */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="rounded-lg border border-[var(--vesper-border)] bg-white p-4">
          <div className="mb-3 text-sm font-medium">{m.options.statsTopRules}</div>
          {data.topRules.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--vesper-text-dim)]">
              {m.options.statsEmptySection}
            </div>
          ) : (
            <ul className="space-y-2.5">
              {data.topRules.map((item) => (
                <li key={item.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium">{formatRuleLabel(item.key)}</span>
                    <span className="shrink-0 tabular-nums text-[var(--vesper-text-dim)]">
                      {formatNumber(item.count)}{' '}
                      {pluralMessage(m.options.statsUnitHits, item.count)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
                    <div
                      style={{ width: `${Math.max(4, Math.round(item.ratio * 100))}%` }}
                      className="h-full rounded-full bg-neutral-900"
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-[var(--vesper-border)] bg-white p-4">
          <div className="mb-3 text-sm font-medium">{m.options.statsTopSites}</div>
          {data.topSites.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--vesper-text-dim)]">
              {m.options.statsEmptySection}
            </div>
          ) : (
            <ul className="space-y-2.5">
              {data.topSites.map((item) => {
                const display = formatSiteDisplay(item.key);
                return (
                  <li key={item.key} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="min-w-0 truncate">
                        <span className="font-medium">{display.primary}</span>
                        {display.secondary && (
                          <span className="ms-1.5 font-mono text-[10px] text-[var(--vesper-text-dim)]">
                            {display.secondary}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 tabular-nums text-[var(--vesper-text-dim)]">
                        {formatNumber(item.count)}{' '}
                        {pluralMessage(m.options.statsUnitTimes, item.count)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
                      <div
                        style={{ width: `${Math.max(4, Math.round(item.ratio * 100))}%` }}
                        className="h-full rounded-full bg-neutral-900"
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {!hasAnyData && (
        <div className="rounded-lg border border-dashed border-[var(--vesper-border)] bg-white px-4 py-3 text-xs text-[var(--vesper-text-dim)]">
          {m.options.statsEmpty}
        </div>
      )}

      <p className="px-1 text-[11px] leading-relaxed text-[var(--vesper-text-dim)]">
        {m.options.statsPrivacyNote}
      </p>
    </div>
  );
}
