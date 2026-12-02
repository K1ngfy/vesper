/**
 * 工作台主组件（VESPEER.md 4.3 / 4.7，T6/T10）。
 * 同时被 workbench 页与 side panel 复用。
 *
 * 行为要点：
 * - 输入即脱敏（防抖 150ms）；大文本和自定义正则走 Web Worker。
 * - 结果区高亮被替换片段，悬停显示原值与命中规则名（原值仅本地显示）。
 * - 还原模式：可选会话范围或传统最近映射。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { desensitize } from '../core/engine';
import { createRestorer } from '../core/restore';
import type { DesensitizeResult, Scheme } from '../core/types';
import { commitStableResult, prepareStable, sendMessage, type PendingRestore } from '../messages';
import { createTokenAllocator, hasStableRules } from '../core/tokenization';
import { STABLE_VAULT_KEY, type ScopeList, type ScopeRestore } from '../storage/stable-vault';
import {
  getLatestMapping,
  LAST_MAPPING_KEY,
  MAPPING_HISTORY_KEY,
  type MappingRecord,
  type Settings,
} from '../storage';
import { t } from '../i18n';
import { startEngineJob } from '../core/worker-job';
import VesperLogo from './VesperLogo';
import { RedactionReview } from '../core/redaction-review';
import { WORKBENCH_SITE_KEY } from '../core/stats';
import { toggleLabel } from './review-controls';
import { useRedactionGutter } from './redaction-gutter';
import { mapTextOffset, useSyncScroll } from './sync-scroll';

const WORKER_THRESHOLD = 12 * 1024;
const HIGHLIGHT_LIMIT = 500;
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const FILE_EXTS = ['.txt', '.log', '.md', '.json', '.csv'];

type Mode = 'desensitize' | 'restore';

export interface WorkbenchAppProps {
  /** 布局方向：独立工作台默认左右分栏（horizontal），侧边栏采用上下分栏（vertical） */
  layout?: 'horizontal' | 'vertical';
}

export default function WorkbenchApp({ layout = 'horizontal' }: WorkbenchAppProps = {}) {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 560px)').matches);
  const isVertical = layout === 'vertical' || narrow;
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [schemeId, setSchemeId] = useState('');
  const [input, setInput] = useState('');
  const [completed, setCompleted] = useState<{
    input: string;
    scheme: Scheme;
    result: DesensitizeResult;
    scopeId?: string;
  } | null>(null);
  const [mode, setMode] = useState<Mode>('desensitize');
  const [restoreInput, setRestoreInput] = useState('');
  const [scopeSelection, setScopeSelection] = useState('legacy');
  const [scopeList, setScopeList] = useState<ScopeList>({ scopes: [] });
  const [scopeLoadFailed, setScopeLoadFailed] = useState(false);
  const [scopedResult, setScopedResult] = useState<{
    id: string;
    text: string;
    response: ScopeRestore;
  }>();
  const restoreRequest = useRef(0);
  const [scopeBusy, setScopeBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [scopeRevision, setScopeRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const [lastMapping, setLastMapping] = useState<Record<string, string>>({});
  const mappingRevision = useRef(0);
  const noticeTimer = useRef<number | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const resultTextRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);

  const scheme = useMemo(
    () => schemes.find((s) => s.id === schemeId) ?? schemes[0],
    [schemes, schemeId],
  );

  const base = completed?.input === input && completed.scheme === scheme ? completed.result : null;
  const review = useMemo(() => (base ? new RedactionReview(input, base) : null), [base, input]);
  const res = review?.result;
  const pending = Boolean(input && scheme && !res);
  const matchedRules = review?.rules ?? [];

  useEffect(() => {
    if (layout === 'vertical') return;
    const query = window.matchMedia('(max-width: 560px)');
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, [layout]);

  useEffect(() => {
    if (!base?.hits.length || !res || !scheme) return;
    if (hasStableRules(scheme) && !Object.keys(res.mapping).length) return;
    mappingRevision.current += 1;
    setLastMapping(res.mapping);
    void sendMessage({
      type: 'RECORD_MAPPING',
      schemeId: scheme.id,
      mapping: res.mapping,
    }).catch(() => {});
  }, [base, res, scheme]);

  function showNotice(message: string, durationMs = 0) {
    if (noticeTimer.current != null) {
      window.clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
    setNotice(message);
    if (durationMs > 0) {
      noticeTimer.current = window.setTimeout(() => {
        noticeTimer.current = null;
        setNotice('');
      }, durationMs);
    }
  }

  useEffect(() => {
    return () => {
      if (noticeTimer.current != null) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  const receiveRestore = useCallback((pending: PendingRestore) => {
    setRestoreInput(pending.text);
    setScopeSelection(pending.scopeId ?? 'current');
    setScopedResult(undefined);
    setScopeBusy(false);
    restoreRequest.current += 1;
    setMode('restore');
  }, []);

  // 订阅先于读取，防止启动时较旧的读取结果覆盖网页刚写入的最新映射；同时实时同步方案与设置变更。
  useEffect(() => {
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local') {
        const history = changes[MAPPING_HISTORY_KEY];
        if (history && history.newValue === undefined) {
          const rev = ++mappingRevision.current;
          void getLatestMapping()
            .then((record) => {
              if (rev === mappingRevision.current) setLastMapping(record?.mapping ?? {});
            })
            .catch(() => {});
        }
        const schemesChange = changes['vesper:schemes'];
        if (schemesChange && Array.isArray(schemesChange.newValue)) {
          const nextList = schemesChange.newValue as Scheme[];
          setSchemes(nextList);
          setSchemeId((current) =>
            nextList.some((s) => s.id === current)
              ? current
              : (nextList.find((s) => s.isDefault)?.id ?? nextList[0]?.id ?? ''),
          );
        }
        const settingsChange = changes['vesper:settings'];
        if (settingsChange?.newValue) {
          const prevActive = (settingsChange.oldValue as Settings | undefined)?.activeSchemeId;
          const nextActive = (settingsChange.newValue as Settings).activeSchemeId;
          if (nextActive && nextActive !== prevActive) setSchemeId(nextActive);
        }
        return;
      }
      if (area !== 'session') return;
      const pendingChange = changes['vesper:pendingInput'];
      if (
        typeof pendingChange?.newValue === 'string' &&
        pendingChange.newValue &&
        location.pathname.endsWith('/workbench.html')
      ) {
        setMode('desensitize');
        setInput(pendingChange.newValue);
        void chrome.storage.session.remove('vesper:pendingInput').catch(() => {});
      }
      const pendingRestore = changes['vesper:pendingRestore']?.newValue as
        PendingRestore | undefined;
      if (pendingRestore?.text && location.pathname === '/workbench.html') {
        receiveRestore(pendingRestore);
        void chrome.storage.session.remove('vesper:pendingRestore').catch(() => {});
      }
      const change = changes[LAST_MAPPING_KEY];
      if (!change) return;
      mappingRevision.current += 1;
      setLastMapping((change.newValue as MappingRecord | undefined)?.mapping ?? {});
    };
    chrome.storage.onChanged.addListener(onChange);
    const revision = ++mappingRevision.current;
    void getLatestMapping()
      .then((record) => {
        if (revision === mappingRevision.current) setLastMapping(record?.mapping ?? {});
      })
      .catch(() => {});
    return () => {
      mappingRevision.current += 1;
      chrome.storage.onChanged.removeListener(onChange);
    };
  }, [receiveRestore]);

  // 初始化：取方案列表和右键菜单带入的文本。
  useEffect(() => {
    void (async () => {
      const list = await sendMessage({ type: 'GET_SCHEMES' });
      setSchemes(list);
      const active = await sendMessage({ type: 'GET_ACTIVE_SCHEME' });
      if (active) setSchemeId(active.id);
      if (location.pathname !== '/workbench.html') return;
      const pending = await chrome.storage.session.get([
        'vesper:pendingInput',
        'vesper:pendingRestore',
      ]);
      const text = pending['vesper:pendingInput'];
      if (typeof text === 'string' && text) {
        setInput(text);
        await chrome.storage.session.remove('vesper:pendingInput');
      }
      const restore = pending['vesper:pendingRestore'] as PendingRestore | undefined;
      if (restore?.text) {
        receiveRestore(restore);
        await chrome.storage.session.remove('vesper:pendingRestore');
      }
    })();
  }, [receiveRestore]);

  useEffect(() => {
    if (mode !== 'desensitize') return;
    if (!scheme || !input) {
      if (!input) showNotice('');
      return;
    }
    if (!scheme.enabled) {
      setCompleted({
        input,
        scheme,
        result: { output: input, hits: [], mapping: {}, durationMs: 0 },
      });
      showNotice(t.workbench.schemeDisabledHint);
      return;
    }
    let cancelled = false;
    let job: ReturnType<typeof startEngineJob> | undefined;
    const timer = setTimeout(async () => {
      try {
        const asyncEngine =
          input.length >= WORKER_THRESHOLD ||
          scheme.rules.some((rule) => rule.enabled && rule.type === 'regex');
        const scope = hasStableRules(scheme) ? await prepareStable(scheme.id) : undefined;
        if (cancelled) return;
        if (asyncEngine) job = startEngineJob(input, scheme, false, true, scope?.entries);
        const result = job
          ? await job.result
          : desensitize(
              input,
              scheme,
              true,
              true,
              scope && createTokenAllocator(input, scope.entries),
            );
        if (cancelled) return;
        setCompleted({ input, scheme, result, scopeId: scope?.id });
        showNotice('');
      } catch {
        if (!cancelled) showNotice('脱敏未完成，请检查规则或缩短文本后重试。');
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      job?.cancel();
    };
  }, [input, scheme, mode, scopeRevision]);

  useEffect(() => {
    if (mode !== 'restore') return;
    let alive = true;
    let request = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const id = ++request;
      clearTimeout(expiry);
      void sendMessage({ type: 'LIST_RESTORE_SCOPES', schemeId })
        .then((list) => {
          if (!alive || id !== request) return;
          if (!list) throw new Error('scope-list-unavailable');
          setScopeLoadFailed(false);
          setScopeList(list);
          const firstExpiry = Math.min(...list.scopes.map((scope) => scope.expiresAt));
          if (Number.isFinite(firstExpiry))
            expiry = setTimeout(refresh, Math.max(0, firstExpiry - Date.now()) + 5);
        })
        .catch(() => {
          if (alive && id === request) setScopeLoadFailed(true);
        });
    };
    const onSessionChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (
        area === 'session' &&
        (changes[STABLE_VAULT_KEY] ||
          changes['vesper:workbenchSource'] ||
          changes['vesper:sidepanelSource'])
      )
        refresh();
    };
    refresh();
    chrome.storage.onChanged.addListener(onSessionChange);
    chrome.tabs.onActivated.addListener(refresh);
    const onTabUpdate = (_id: number, change: chrome.tabs.OnUpdatedInfo) => {
      if (change.status === 'complete' || change.url) refresh();
    };
    chrome.tabs.onUpdated.addListener(onTabUpdate);
    return () => {
      alive = false;
      clearTimeout(expiry);
      chrome.storage.onChanged.removeListener(onSessionChange);
      chrome.tabs.onActivated.removeListener(refresh);
      chrome.tabs.onUpdated.removeListener(onTabUpdate);
    };
  }, [mode, schemeId, scopeRevision]);

  const legacyRestore = scopeSelection === 'legacy';
  const selectedId =
    scopeSelection === 'current'
      ? scopeList.pageId
      : scopeSelection === 'own'
        ? scopeList.ownId
        : legacyRestore
          ? undefined
          : scopeSelection;
  const selectedScope = scopeList.scopes.find((item) => item.id === selectedId);
  const selectedResponse =
    scopedResult &&
    (!selectedId || scopedResult.id === selectedId) &&
    scopedResult.text === restoreInput
      ? scopedResult.response
      : undefined;
  const scopeExpired =
    Boolean((selectedId || selectedResponse) && !selectedScope) ||
    selectedResponse?.status === 'expired';
  const restoreText = useMemo(
    () => (mode === 'restore' && legacyRestore ? createRestorer(lastMapping) : null),
    [mode, legacyRestore, lastMapping],
  );
  const restoreResult = useMemo(
    () =>
      restoreText?.(restoreInput) ??
      (selectedScope && !scopeExpired ? selectedResponse?.result : undefined) ?? {
        output: '',
        marks: [],
      },
    [restoreText, restoreInput, selectedResponse, selectedScope, scopeExpired],
  );
  const restoreOutput = restoreResult.output;

  function resetScopedResult() {
    restoreRequest.current += 1;
    setScopedResult(undefined);
    setScopeBusy(false);
  }

  async function restoreSelectedScope() {
    if (!selectedScope || !restoreInput) return;
    const id = selectedScope.id;
    const text = restoreInput;
    const request = ++restoreRequest.current;
    setScopeBusy(true);
    try {
      const response = await sendMessage({ type: 'RESTORE_SCOPE', scopeId: id, text });
      if (!response) throw new Error('scope-restore-unavailable');
      if (restoreRequest.current === request) setScopedResult({ id, text, response });
    } catch {
      if (restoreRequest.current === request) showNotice(t.workbench.scopeRestoreFailed, 3000);
    } finally {
      if (restoreRequest.current === request) setScopeBusy(false);
    }
  }

  async function newScope() {
    resetScopedResult();
    try {
      const pageScopeId = scopeSelection === 'current' ? selectedScope?.id : undefined;
      const id = await sendMessage({ type: 'NEW_RESTORE_SCOPE', schemeId, pageScopeId });
      if (!id) throw new Error('scope-new-unavailable');
      setCompleted(null);
      setScopeSelection(pageScopeId ? 'current' : 'own');
      setScopeRevision((value) => value + 1);
    } catch {
      showNotice(t.workbench.scopeNewFailed, 3000);
    }
  }

  async function clearScope() {
    if (!selectedScope) return;
    const id = selectedScope.id;
    resetScopedResult();
    setScopeSelection(id);
    try {
      if (!(await sendMessage({ type: 'CLEAR_RESTORE_SCOPE', scopeId: id })))
        throw new Error('scope-clear-unavailable');
      setCompleted(null);
      setScopeRevision((value) => value + 1);
    } catch {
      showNotice(t.workbench.scopeClearFailed, 3000);
    }
  }

  async function copyRedactedResult() {
    if (!res || !scheme) return;
    setCopyBusy(true);
    try {
      const output = completed?.scopeId
        ? await commitStableResult(input, res, scheme.id, completed.scopeId)
        : res.output;
      const ok = await copyText(output);
      if (ok && res.hits.length > 0) {
        const ruleHitCounts: Record<string, number> = {};
        for (const hit of res.hits) {
          ruleHitCounts[hit.ruleId] = (ruleHitCounts[hit.ruleId] ?? 0) + 1;
        }
        void sendMessage({
          type: 'RECORD_STATS',
          schemeId: scheme.id,
          site: WORKBENCH_SITE_KEY,
          ruleHitCounts,
        }).catch(() => {});
      }
    } catch {
      showNotice(t.workbench.scopeSaveFailed, 3000);
      setCompleted(null);
      setScopeRevision((value) => value + 1);
    } finally {
      setCopyBusy(false);
    }
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      showNotice(t.common.copied, 1500);
      return true;
    } catch {
      showNotice('复制失败', 2000);
      return false;
    }
  }

  function importFile(file: File) {
    const okExt = FILE_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext));
    if (!okExt) {
      showNotice(t.workbench.fileTypeUnsupported);
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      showNotice(t.workbench.fileTooLarge);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setInput(String(reader.result ?? ''));
    reader.onerror = () => showNotice('读取文件失败');
    reader.readAsText(file);
  }

  const highlighted = useMemo(() => {
    if (!review) return null;
    const { output } = review.result;
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    const ids = new Map<number, number>();
    for (const [id, hits] of review.active) {
      for (const hit of hits) ids.set(hit.sourceIndex, id);
    }
    const regions = review.result.hits
      .slice(0, HIGHLIGHT_LIMIT)
      .flatMap((hit) =>
        hit.replaced
          ? [{ ...hit, text: hit.replaced, id: ids.get(hit.sourceIndex)!, enabled: true }]
          : [],
      );
    if (review.disabledEntries.size) {
      const edits = review.result.hits.map((hit) => ({
        source: hit.sourceIndex,
        target: hit.index,
        sourceLength: hit.original.length,
        targetLength: hit.replaced.length,
      }));
      let activeIndex = 0;
      for (const { id, hit, primary } of review.entries.slice(0, HIGHLIGHT_LIMIT)) {
        if (!primary || !review.disabledEntries.has(id) || review.disabledRules.has(hit.ruleId))
          continue;
        while (
          edits[activeIndex] &&
          edits[activeIndex]!.source + edits[activeIndex]!.sourceLength <= hit.sourceIndex
        )
          activeIndex++;
        if (
          edits[activeIndex] &&
          edits[activeIndex]!.source < hit.sourceIndex + hit.original.length
        )
          continue;
        regions.push({
          ...hit,
          id,
          index: mapTextOffset(hit.sourceIndex, edits),
          text: hit.original,
          enabled: false,
        });
      }
      regions.sort((a, b) => a.index - b.index);
    }
    for (const hit of regions) {
      parts.push(output.slice(cursor, hit.index));
      const toggle = () => {
        review.toggleEntry(hit.id);
        setRevision((v) => v + 1);
      };
      const ruleName = hit.ruleName?.trim() || t.options.ruleUnnamed;
      parts.push(
        <mark
          key={hit.sourceIndex}
          className={`vesper-mark ${hit.enabled ? 'vesper-mark-safe' : 'vesper-mark-excluded'}`}
          role="button"
          tabIndex={0}
          aria-label={toggleLabel(hit.enabled, ruleName)}
          title={
            hit.enabled
              ? `${toggleLabel(true, ruleName)}\n${hit.original}`
              : toggleLabel(false, ruleName)
          }
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              toggle();
            }
          }}
        >
          {hit.text}
        </mark>,
      );
      cursor = hit.index + hit.text.length;
    }
    parts.push(output.slice(cursor));
    return parts;
  }, [review, revision]);

  const restoredHighlighted = useMemo(() => {
    const { output, marks } = restoreResult;
    const parts: React.ReactNode[] = [];
    let cursor = 0;
    for (const mark of marks.slice(0, HIGHLIGHT_LIMIT)) {
      parts.push(output.slice(cursor, mark.index));
      parts.push(
        <mark key={mark.index} className="vesper-mark vesper-mark-restore" title={mark.placeholder}>
          {mark.original}
        </mark>,
      );
      cursor = mark.index + mark.length;
    }
    parts.push(output.slice(cursor));
    return parts;
  }, [restoreResult]);

  const edits = useMemo(() => {
    if (mode === 'desensitize') {
      return (res?.hits ?? []).map((hit) => ({
        source: hit.sourceIndex,
        target: hit.index,
        sourceLength: hit.original.length,
        targetLength: hit.replaced.length,
      }));
    }
    let delta = 0;
    return restoreResult.marks.map((mark) => {
      const source = mark.index - delta;
      delta += mark.length - mark.placeholder.length;
      return {
        source,
        target: mark.index,
        sourceLength: mark.placeholder.length,
        targetLength: mark.length,
      };
    });
  }, [mode, res, restoreResult]);
  useSyncScroll(
    inputRef,
    resultRef,
    resultTextRef,
    mode === 'restore' ? restoreInput : input,
    edits,
    mode === 'restore' || Boolean(res),
  );
  const gutterMarkers = useRedactionGutter(
    resultTextRef,
    gutterRef,
    res?.output ?? '',
    res?.hits,
    revision,
    mode === 'desensitize' && Boolean(res),
  );

  const mappingSize = useMemo(() => Object.keys(lastMapping).length, [lastMapping]);

  const modeSwitch = (
    <div
      data-testid="workbench-mode-switch"
      className={`flex shrink-0 justify-center gap-1 border-[var(--vesper-border)] p-1 text-sm ${isVertical ? 'border-y' : 'flex-col border-x'}`}
    >
      <button
        className={`rounded-md px-3 py-1 ${mode === 'desensitize' ? 'bg-[var(--vesper-accent)] text-white' : 'border border-[var(--vesper-border)]'}`}
        aria-pressed={mode === 'desensitize'}
        onClick={() => setMode('desensitize')}
      >
        {t.workbench.desensitizeMode}
      </button>
      <button
        className={`rounded-md px-3 py-1 ${mode === 'restore' ? 'bg-[var(--vesper-accent)] text-white' : 'border border-[var(--vesper-border)]'}`}
        aria-pressed={mode === 'restore'}
        onClick={() => setMode('restore')}
      >
        {t.workbench.restoreMode}
      </button>
    </div>
  );

  return (
    <div className="flex h-screen flex-col">
      {/* 顶部：品牌 + 方案选择 */}
      <header
        className={`flex items-center border-b border-[var(--vesper-border)] ${
          isVertical ? 'flex-wrap gap-2 px-3 py-2.5' : 'gap-4 px-4 py-3'
        }`}
      >
        <span className="inline-flex shrink-0 items-center gap-1.5 text-lg font-bold">
          <VesperLogo size={22} />
          <span>{t.appName}</span>
        </span>
        <select
          className={`rounded-md border border-[var(--vesper-border)] bg-[#ffffff] px-2 py-1 text-sm ${
            isVertical ? 'min-w-0 max-w-[150px] flex-1 truncate' : ''
          }`}
          value={scheme?.id ?? ''}
          onChange={(e) => {
            setSchemeId(e.target.value);
            void sendMessage({ type: 'SET_ACTIVE_SCHEME', schemeId: e.target.value });
          }}
        >
          {schemes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.isDefault ? `（${t.common.defaultTag}）` : ''}
              {!s.enabled ? `（${t.common.disabled}）` : ''}
            </option>
          ))}
        </select>
      </header>

      {mode === 'desensitize' ? (
        <>
          {review && matchedRules.length > 0 && (
            <div
              data-testid="workbench-rule-bar"
              role="region"
              aria-label={t.workbench.matchedRules}
              className="vesper-rule-bar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--vesper-border)] bg-neutral-50/70 px-3 py-1.5 text-xs"
            >
              <span className="shrink-0 text-[11px] font-medium text-[var(--vesper-text-dim)]">
                {t.workbench.matchedRules}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {matchedRules.map((rule) => {
                  const enabled = !review.disabledRules.has(rule.id);
                  const label = toggleLabel(enabled, rule.name);
                  return (
                    <button
                      key={rule.id}
                      type="button"
                      className="review-tag vesper-rule-chip"
                      aria-pressed={enabled}
                      aria-label={label}
                      title={label}
                      onClick={() => {
                        review.toggleRule(rule.id);
                        setRevision((v) => v + 1);
                      }}
                    >
                      <span className="vesper-rule-chip-name">{rule.name}</span>
                      <span className="vesper-rule-chip-count">× {rule.count}</span>
                      <span className="vesper-rule-chip-close" aria-hidden="true">
                        {enabled ? '×' : '↶'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div
            data-testid="workbench-split"
            className={`flex min-h-0 flex-1 ${isVertical ? 'flex-col' : 'flex-row'}`}
          >
            {/* 原文输入区 */}
            <div
              data-testid="workbench-pane-input"
              className={`flex flex-col ${
                isVertical ? 'min-h-0 flex-1' : 'min-w-0 flex-1'
              } ${dragOver ? 'bg-[#f3f4f6]' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDragOver(false);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const f = e.dataTransfer.files?.[0];
                if (f) importFile(f);
              }}
            >
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--vesper-text-dim)]">
                <span>{t.workbench.original}</span>
                <label className="ml-auto cursor-pointer rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)]">
                  {t.workbench.importFile}
                  <input
                    type="file"
                    className="hidden"
                    accept=".txt,.log,.md,.json,.csv"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) importFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  className="rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)]"
                  onClick={() => setInput('')}
                >
                  {t.common.clear}
                </button>
              </div>
              <textarea
                ref={inputRef}
                className="vesper-scroll-text min-h-0 flex-1 resize-none bg-transparent p-3 outline-none"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="粘贴或拖入文本…"
              />
            </div>

            {modeSwitch}
            {/* 脱敏结果 + 左侧脱敏位置指示栏 */}
            <div
              data-testid="workbench-pane-output"
              className={`flex min-w-0 flex-col ${isVertical ? 'min-h-0 flex-1' : 'flex-1'}`}
            >
              <div className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--vesper-text-dim)]">
                <span>{t.workbench.result}</span>
                {pending && <span>{t.workbench.processing}</span>}
                {res?.hits.some((hit) => hit.stable) && <span>{t.workbench.scopeSavedOnCopy}</span>}
                <button
                  className="ml-auto rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)] disabled:opacity-50"
                  disabled={!res || copyBusy}
                  onClick={() => void copyRedactedResult()}
                >
                  {t.workbench.copyResult}
                </button>
              </div>
              <div ref={resultRef} className="min-h-0 flex-1 overflow-auto">
                <div className="relative flex min-h-full">
                  <div
                    ref={gutterRef}
                    data-testid="workbench-redaction-gutter"
                    aria-hidden="true"
                    className="vesper-gutter"
                  >
                    {gutterMarkers.map((marker) => (
                      <span
                        key={`${marker.top}-${marker.height}`}
                        data-testid="gutter-marker"
                        className="vesper-gutter-marker"
                        style={{ top: `${marker.top}px`, height: `${marker.height}px` }}
                      />
                    ))}
                  </div>
                  <div className="min-w-0 flex-1 py-3 pr-3 pl-2.5">
                    <div ref={resultTextRef} className="vesper-scroll-text whitespace-pre-wrap">
                      {highlighted}
                      <span aria-hidden="true" className="select-none">
                        {'\u200b'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* 还原模式（4.7） */
        <div
          data-testid="workbench-split"
          className={`flex min-h-0 flex-1 ${isVertical ? 'flex-col' : 'flex-row'}`}
        >
          <textarea
            data-testid="workbench-pane-input"
            ref={inputRef}
            className={`vesper-scroll-text resize-none bg-transparent p-3 outline-none ${
              isVertical ? 'min-h-0 w-full flex-1' : 'min-w-0 flex-1'
            }`}
            value={restoreInput}
            onChange={(e) => {
              resetScopedResult();
              setRestoreInput(e.target.value);
            }}
            placeholder={t.workbench.restorePlaceholder}
          />
          {modeSwitch}
          <div
            data-testid="workbench-pane-output"
            className={`flex min-w-0 flex-col ${isVertical ? 'min-h-0 flex-1' : 'flex-1'}`}
          >
            <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs text-[var(--vesper-text-dim)]">
              <select
                aria-label={t.workbench.scopeLabel}
                className="max-w-full rounded border border-[var(--vesper-border)] px-1 py-0.5"
                value={scopeSelection}
                onChange={(event) => {
                  resetScopedResult();
                  setScopeSelection(event.target.value);
                }}
              >
                <option value="legacy">{t.workbench.scopeLegacy}</option>
                <option value="current">{t.workbench.scopeCurrentPage}</option>
                <option value="own">{t.workbench.scopeOwn}</option>
                {selectedId === scopeSelection && !selectedScope && (
                  <option value={scopeSelection}>{t.workbench.scopeExpired}</option>
                )}
                <optgroup label={t.workbench.scopeHistorical}>
                  {scopeList.scopes
                    .filter((scope) => scope.count || scope.id === selectedId)
                    .map((scope) => {
                      const label =
                        scope.surface === 'page'
                          ? scope.origin
                          : scope.surface === 'workbench'
                            ? t.workbench.scopeWorkbench
                            : t.workbench.scopeSidepanel;
                      const time = new Date(scope.expiresAt).toLocaleTimeString();
                      const name = schemes.find((scheme) => scheme.id === scope.schemeId)?.name;
                      return (
                        <option key={scope.id} value={scope.id}>
                          {[label, name, time, scope.count].filter(Boolean).join(' · ')}
                        </option>
                      );
                    })}
                </optgroup>
              </select>
              <button
                className="rounded border px-2 py-0.5"
                disabled={!schemeId || (scopeSelection === 'current' && !selectedScope)}
                onClick={() => void newScope()}
              >
                {t.workbench.scopeNew}
              </button>
              {!legacyRestore && (
                <>
                  <button
                    className="rounded border px-2 py-0.5 disabled:opacity-50"
                    disabled={!selectedScope}
                    onClick={() => void clearScope()}
                  >
                    {t.workbench.scopeClear}
                  </button>
                  <button
                    className="rounded border px-2 py-0.5 disabled:opacity-50"
                    disabled={!selectedScope || !restoreInput || scopeBusy}
                    onClick={() => void restoreSelectedScope()}
                  >
                    {t.workbench.scopeRestore}
                  </button>
                </>
              )}
              <span>
                {legacyRestore
                  ? mappingSize > 0
                    ? t.workbench.mappingCount(mappingSize)
                    : t.workbench.restoreEmpty
                  : selectedScope && t.workbench.mappingCount(selectedScope.count)}
              </span>
              <button
                className="ml-auto rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)]"
                disabled={!restoreInput || (!legacyRestore && (!selectedResponse || scopeExpired))}
                onClick={() => copyText(restoreOutput)}
              >
                {t.common.copy}
              </button>
            </div>
            <div ref={resultRef} className="min-h-0 flex-1 overflow-auto p-3">
              <div ref={resultTextRef} className="vesper-scroll-text whitespace-pre-wrap">
                {restoredHighlighted}
                <span aria-hidden="true" className="select-none">
                  {'\u200b'}
                </span>
              </div>
              {legacyRestore &&
              (mappingSize === 0 || (restoreInput && !restoreResult.marks.length)) ? (
                <p className="mt-3 text-xs text-[var(--vesper-text-dim)]">
                  {mappingSize === 0
                    ? t.workbench.restoreNoMappingHint
                    : t.workbench.restoreNoMatch}
                </p>
              ) : null}
              {!legacyRestore && (
                <p role="status" className="mt-3 text-xs text-[var(--vesper-text-dim)]">
                  {scopeLoadFailed
                    ? t.workbench.scopeLoadFailed
                    : scopeExpired
                      ? t.workbench.scopeExpired
                      : !selectedScope
                        ? t.workbench.scopeUnavailable
                        : selectedResponse?.result.unmatched
                          ? t.workbench.scopeUnmatched(selectedResponse.result.unmatched)
                          : selectedResponse && !selectedResponse.result.matched
                            ? t.workbench.restoreNoMatch
                            : ''}
                </p>
              )}
            </div>
            <div className="px-3 py-1 text-[10px] text-[var(--vesper-text-dim)]">
              {legacyRestore ? t.workbench.noMapping : t.workbench.scopeIdle}
            </div>
          </div>
        </div>
      )}

      {/* 底部状态条 */}
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--vesper-border)] px-4 py-1.5 text-xs text-[var(--vesper-text-dim)]">
        {mode === 'desensitize' ? (
          <>
            <span>
              {t.workbench.chars} {input.length}
            </span>
            <span>
              {t.workbench.hits} {review?.active.size ?? 0}
            </span>
            <span>
              {t.workbench.duration} {res?.durationMs ?? 0}ms
            </span>
          </>
        ) : (
          <>
            <span>
              {t.workbench.chars} {restoreInput.length}
            </span>
            <span>
              {t.workbench.restoredHits} {restoreResult.marks.length}
            </span>
          </>
        )}
        <span className="ml-auto text-[var(--vesper-accent)]">{notice}</span>
      </footer>
    </div>
  );
}
