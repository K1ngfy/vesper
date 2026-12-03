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
import { desensitize, resolveRuleName } from '../core/engine';
import { createRestorer } from '../core/restore';
import type { DesensitizeResult, Rule, Scheme } from '../core/types';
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
import { useI18n } from '../i18n';
import { startEngineJob } from '../core/worker-job';
import VesperLogo from './VesperLogo';
import { RedactionReview, type ReviewSnapshot } from '../core/redaction-review';
import { WORKBENCH_SITE_KEY } from '../core/stats';
import AddRuleModal from './options/AddRuleModal';
import { toggleLabel } from './review-controls';
import { useRedactionGutter, type GutterSpan } from './redaction-gutter';
import { mapTextOffset, useSyncScroll } from './sync-scroll';
import { buildFoldPlan } from './workbench-fold';

const WORKER_THRESHOLD = 12 * 1024;
const HIGHLIGHT_LIMIT = 500;
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const FILE_EXTS = ['.txt', '.log', '.md', '.json', '.csv'];

type Mode = 'desensitize' | 'restore';

interface HighlightRegion {
  id: number;
  index: number;
  sourceIndex: number;
  text: string;
  original: string;
  ruleId: string;
  ruleName: string;
  enabled: boolean;
}

interface HoverActionState {
  id: number;
  enabled: boolean;
  ruleName: string;
  original: string;
  x: number;
  y: number;
  placement: 'top' | 'bottom';
}

type TempRuleModalState = { mode: 'add' } | { mode: 'edit'; rule: Rule } | null;

function PlusIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

function EditMicroIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function TrashMicroIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

function FoldIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {expanded ? (
        <>
          <path d="M5 3.5 8 6.5l3-3" />
          <path d="M5 12.5 8 9.5l3 3" />
        </>
      ) : (
        <>
          <path d="M5 6.5 8 3.5l3 3" />
          <path d="M5 9.5 8 12.5l3-3" />
        </>
      )}
    </svg>
  );
}

export interface WorkbenchAppProps {
  /** 布局方向：独立工作台默认左右分栏（horizontal），侧边栏采用上下分栏（vertical） */
  layout?: 'horizontal' | 'vertical';
}

export default function WorkbenchApp({ layout = 'horizontal' }: WorkbenchAppProps = {}) {
  const { locale, m, text, pluralMessage, formatNumber, ruleDisplayName, schemeDisplayName } =
    useI18n(layout === 'vertical' ? 'sidepanelTitle' : 'workbenchTitle');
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
  const popoverRef = useRef<HTMLDivElement>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [folded, setFolded] = useState(true);
  const [hoverAction, setHoverAction] = useState<HoverActionState | null>(null);
  const [tempRules, setTempRules] = useState<Rule[]>([]);
  const [disabledTempIds, setDisabledTempIds] = useState<Set<string>>(() => new Set());
  const disabledTempIdsRef = useRef<Set<string>>(disabledTempIds);
  disabledTempIdsRef.current = disabledTempIds;
  const [tempModal, setTempModal] = useState<TempRuleModalState>(null);
  const reviewSnapshotRef = useRef<{
    input: string;
    schemeId: string;
    snapshot: ReviewSnapshot;
  } | null>(null);
  const lastTempRulesRef = useRef<Rule[]>(tempRules);

  const scheme = useMemo(
    () => schemes.find((s) => s.id === schemeId) ?? schemes[0],
    [schemes, schemeId],
  );

  const effectiveScheme = useMemo(() => {
    if (!scheme) return undefined;
    if (!tempRules.length) return scheme;
    return {
      ...scheme,
      enabled: scheme.enabled || tempRules.some((rule) => rule.enabled),
      rules: [...tempRules, ...(scheme.enabled ? scheme.rules : [])],
    };
  }, [scheme, tempRules]);

  const base =
    completed?.input === input && completed.scheme === effectiveScheme ? completed.result : null;
  const review = useMemo(() => {
    if (!base) return null;
    const saved =
      reviewSnapshotRef.current?.input === input &&
      reviewSnapshotRef.current.schemeId === (scheme?.id ?? '')
        ? reviewSnapshotRef.current.snapshot
        : null;
    const disabledRules = [...(saved?.disabledRules ?? []), ...disabledTempIdsRef.current];
    const snapshot: ReviewSnapshot | undefined =
      disabledRules.length || saved?.disabledEntryKeys.length
        ? { disabledRules, disabledEntryKeys: saved?.disabledEntryKeys ?? [] }
        : undefined;
    return new RedactionReview(input, base, snapshot);
  }, [base, input, scheme?.id]);
  const res = review?.result;
  const pending = Boolean(input && effectiveScheme && !res);
  const matchedRules = review?.visibleRules ?? [];

  const saveReviewSnapshot = useCallback(
    (currentReview: RedactionReview) => {
      reviewSnapshotRef.current = {
        input,
        schemeId: scheme?.id ?? '',
        snapshot: currentReview.exportSnapshot(),
      };
    },
    [input, scheme?.id],
  );

  const toggleTempRule = useCallback(
    (id: string) => {
      setHoverAction(null);
      if (review && review.rules.some((rule) => rule.id === id)) {
        review.toggleRule(id);
        saveReviewSnapshot(review);
        const isDisabled = review.disabledRules.has(id);
        setDisabledTempIds((prev) => {
          const next = new Set(prev);
          if (isDisabled) next.add(id);
          else next.delete(id);
          disabledTempIdsRef.current = next;
          return next;
        });
        setRevision((v) => v + 1);
        return;
      }
      setDisabledTempIds((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        disabledTempIdsRef.current = next;
        return next;
      });
    },
    [review, saveReviewSnapshot],
  );

  const deleteTempRule = useCallback((id: string) => {
    setHoverAction(null);
    setTempRules((prev) => prev.filter((rule) => rule.id !== id));
    setDisabledTempIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      disabledTempIdsRef.current = next;
      return next;
    });
    const current = reviewSnapshotRef.current;
    if (current) {
      reviewSnapshotRef.current = {
        ...current,
        snapshot: {
          disabledRules: current.snapshot.disabledRules.filter((ruleId) => ruleId !== id),
          disabledEntryKeys: current.snapshot.disabledEntryKeys.filter((key) => {
            try {
              return (JSON.parse(key) as [string])[0] !== id;
            } catch {
              return true;
            }
          }),
        },
      };
    }
  }, []);

  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimer.current != null) {
      window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  }, []);

  const scheduleHoverClose = useCallback(() => {
    cancelHoverClose();
    hoverCloseTimer.current = window.setTimeout(() => {
      hoverCloseTimer.current = null;
      setHoverAction(null);
    }, 160);
  }, [cancelHoverClose]);

  const openHoverAction = useCallback(
    (el: HTMLElement, entry: Pick<HighlightRegion, 'id' | 'enabled' | 'ruleName' | 'original'>) => {
      cancelHoverClose();
      const rect = el.getClientRects()[0] ?? el.getBoundingClientRect();
      const placement: 'top' | 'bottom' = rect.top < 56 ? 'bottom' : 'top';
      const x = Math.max(96, Math.min(window.innerWidth - 96, rect.left + rect.width / 2));
      const y = placement === 'top' ? rect.top - 6 : rect.bottom + 6;
      setHoverAction({
        id: entry.id,
        enabled: entry.enabled,
        ruleName: entry.ruleName,
        original: entry.original,
        x,
        y,
        placement,
      });
    },
    [cancelHoverClose],
  );

  useEffect(() => {
    setHoverAction(null);
    cancelHoverClose();
  }, [mode, input, scheme?.id, cancelHoverClose]);

  useEffect(() => {
    if (!hoverAction) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHoverAction(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hoverAction]);

  useEffect(() => cancelHoverClose, [cancelHoverClose]);

  useEffect(() => {
    if (layout === 'vertical') return;
    const query = window.matchMedia('(max-width: 560px)');
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, [layout]);

  useEffect(() => {
    if (!base?.hits.length || !res || !effectiveScheme || !scheme) return;
    if (hasStableRules(effectiveScheme) && !Object.keys(res.mapping).length) return;
    mappingRevision.current += 1;
    setLastMapping(res.mapping);
    void sendMessage({
      type: 'RECORD_MAPPING',
      schemeId: scheme.id,
      mapping: res.mapping,
    }).catch(() => {});
  }, [base, res, effectiveScheme, scheme]);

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
    if (!effectiveScheme || !input) {
      lastTempRulesRef.current = tempRules;
      if (!input) {
        reviewSnapshotRef.current = null;
        showNotice('');
      }
      return;
    }
    if (!effectiveScheme.enabled) {
      lastTempRulesRef.current = tempRules;
      setCompleted({
        input,
        scheme: effectiveScheme,
        result: { output: input, hits: [], mapping: {}, durationMs: 0 },
      });
      showNotice(m.workbench.schemeDisabledHint);
      return;
    }
    const tempChanged = lastTempRulesRef.current !== tempRules;
    lastTempRulesRef.current = tempRules;
    const delay = tempChanged ? 0 : 150;
    let cancelled = false;
    let job: ReturnType<typeof startEngineJob> | undefined;
    const timer = setTimeout(async () => {
      try {
        const asyncEngine =
          input.length >= WORKER_THRESHOLD ||
          effectiveScheme.rules.some((rule) => rule.enabled && rule.type === 'regex');
        const scope = hasStableRules(effectiveScheme)
          ? await prepareStable(effectiveScheme.id)
          : undefined;
        if (cancelled) return;
        if (asyncEngine) job = startEngineJob(input, effectiveScheme, false, true, scope?.entries);
        const result = job
          ? await job.result
          : desensitize(
              input,
              effectiveScheme,
              true,
              true,
              scope && createTokenAllocator(input, scope.entries),
            );
        if (cancelled) return;
        setCompleted({ input, scheme: effectiveScheme, result, scopeId: scope?.id });
        showNotice('');
      } catch {
        if (!cancelled) showNotice(m.workbench.desensitizeFailed);
      }
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      job?.cancel();
    };
  }, [input, effectiveScheme, tempRules, mode, scopeRevision]);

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
      if (restoreRequest.current === request) showNotice(m.workbench.scopeRestoreFailed, 3000);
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
      showNotice(m.workbench.scopeNewFailed, 3000);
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
      showNotice(m.workbench.scopeClearFailed, 3000);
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
      showNotice(m.workbench.scopeSaveFailed, 3000);
      setCompleted(null);
      setScopeRevision((value) => value + 1);
    } finally {
      setCopyBusy(false);
    }
  }

  async function copyText(str: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(str);
      showNotice(m.common.copied, 1500);
      return true;
    } catch {
      showNotice(m.common.copyFailed, 2000);
      return false;
    }
  }

  function importFile(file: File) {
    const okExt = FILE_EXTS.some((ext) => file.name.toLowerCase().endsWith(ext));
    if (!okExt) {
      showNotice(m.workbench.fileTypeUnsupported);
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      showNotice(m.workbench.fileTooLarge);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setInput(String(reader.result ?? ''));
    reader.onerror = () => showNotice(m.workbench.fileReadFailed);
    reader.readAsText(file);
  }

  const ruleById = useMemo(() => {
    const active =
      schemes.find((s) => s.id === schemeId) ?? schemes.find((s) => s.isDefault) ?? schemes[0];
    return new Map(
      [...(completed?.scheme.rules ?? []), ...(active?.rules ?? []), ...tempRules].map((r) => [
        r.id,
        r,
      ]),
    );
  }, [completed?.scheme.rules, schemes, schemeId, tempRules]);

  const desensitizeRegions = useMemo(() => {
    if (!review) {
      return { allSpans: [] as GutterSpan[], marks: [] as HighlightRegion[] };
    }
    const resolveHitName = (ruleId: string, fallback?: string) => {
      const def = ruleById.get(ruleId);
      return def ? ruleDisplayName(def) : fallback?.trim() || m.options.ruleUnnamed;
    };
    const ids = new Map<number, number>();
    for (const [id, hits] of review.active) {
      for (const hit of hits) ids.set(hit.sourceIndex, id);
    }
    const allRegions: HighlightRegion[] = review.result.hits.flatMap((hit) =>
      hit.replaced
        ? [
            {
              id: ids.get(hit.sourceIndex)!,
              index: hit.index,
              sourceIndex: hit.sourceIndex,
              text: hit.replaced,
              original: hit.original,
              ruleId: hit.ruleId,
              ruleName: resolveHitName(hit.ruleId, hit.ruleName),
              enabled: true,
            },
          ]
        : [],
    );
    if (review.disabledEntries.size) {
      const activeEdits = review.result.hits.map((hit) => ({
        source: hit.sourceIndex,
        target: hit.index,
        sourceLength: hit.original.length,
        targetLength: hit.replaced.length,
      }));
      let activeIndex = 0;
      let prevDisabledSourceEnd = 0;
      for (const { id, hit } of review.visibleEntries) {
        if (!review.disabledEntries.has(id) || review.disabledRules.has(hit.ruleId)) continue;
        while (
          activeEdits[activeIndex] &&
          activeEdits[activeIndex]!.source + activeEdits[activeIndex]!.sourceLength <=
            hit.sourceIndex
        ) {
          activeIndex++;
        }
        if (
          activeEdits[activeIndex] &&
          activeEdits[activeIndex]!.source < hit.sourceIndex + hit.original.length
        ) {
          continue;
        }
        if (hit.sourceIndex < prevDisabledSourceEnd) continue;
        prevDisabledSourceEnd = hit.sourceIndex + hit.original.length;
        allRegions.push({
          id,
          index: mapTextOffset(hit.sourceIndex, activeEdits),
          sourceIndex: hit.sourceIndex,
          text: hit.original,
          original: hit.original,
          ruleId: hit.ruleId,
          ruleName: resolveHitName(hit.ruleId, hit.ruleName),
          enabled: false,
        });
      }
      allRegions.sort((a, b) => a.index - b.index);
    }
    const allSpans: GutterSpan[] = allRegions.map((region) => ({
      index: region.index,
      length: region.text.length,
      status: region.enabled ? 'redacted' : 'revoked',
    }));
    return { allSpans, marks: allRegions.slice(0, HIGHLIGHT_LIMIT) };
  }, [review, revision, ruleById, ruleDisplayName, m.options.ruleUnnamed]);

  const activeCountByRule = useMemo(() => {
    const counts = new Map<string, number>();
    if (!review) return counts;
    for (const { id, hit } of review.visibleEntries) {
      if (review.active.has(id)) {
        counts.set(hit.ruleId, (counts.get(hit.ruleId) ?? 0) + 1);
      }
    }
    return counts;
  }, [review, revision]);

  const fullOutput = mode === 'desensitize' ? (res?.output ?? '') : restoreOutput;

  // 还原模式下命中的敏感原文以红色标记提示风险位置
  const gutterBaseSpans = useMemo<GutterSpan[]>(() => {
    if (mode === 'desensitize') return desensitizeRegions.allSpans;
    return restoreResult.marks.map((mark) => ({
      index: mark.index,
      length: mark.length,
      status: 'redacted' as const,
    }));
  }, [mode, desensitizeRegions.allSpans, restoreResult.marks]);

  const foldPlan = useMemo(
    () =>
      buildFoldPlan(
        fullOutput,
        gutterBaseSpans.map((span) => ({
          start: span.index,
          end: span.index + Math.max(1, span.length),
        })),
      ),
    [fullOutput, gutterBaseSpans],
  );
  const isFolded = folded && foldPlan.hasFoldableLines;

  const displayText = useMemo(() => {
    if (!isFolded) return fullOutput;
    return foldPlan.groups.map((g) => fullOutput.slice(g.outputStart, g.outputEnd)).join('');
  }, [isFolded, fullOutput, foldPlan]);

  const displaySpans = useMemo(() => {
    if (!isFolded) return gutterBaseSpans;
    return gutterBaseSpans.map((span) => ({
      ...span,
      index: foldPlan.mapOutputToDisplay(span.index),
    }));
  }, [isFolded, gutterBaseSpans, foldPlan]);

  const renderDesensitizeSlice = useCallback(
    (sliceStart: number, sliceEnd: number) => {
      if (sliceEnd <= sliceStart) return null;
      const parts: React.ReactNode[] = [];
      let cursor = sliceStart;
      for (const hit of desensitizeRegions.marks) {
        const hitEnd = hit.index + hit.text.length;
        if (hitEnd <= sliceStart) continue;
        if (hit.index >= sliceEnd) break;
        const start = Math.max(sliceStart, hit.index);
        const end = Math.min(sliceEnd, hitEnd);
        if (start > cursor) parts.push(fullOutput.slice(cursor, start));
        const label = toggleLabel(hit.enabled, hit.ruleName);
        parts.push(
          <mark
            key={`${hit.sourceIndex}-${start}`}
            data-entry-id={hit.id}
            className={`vesper-mark vesper-mark-interactive ${hit.enabled ? 'vesper-mark-safe' : 'vesper-mark-excluded'}`}
            tabIndex={0}
            aria-label={label}
            onMouseEnter={(event) => openHoverAction(event.currentTarget, hit)}
            onMouseLeave={scheduleHoverClose}
            onFocus={(event) => openHoverAction(event.currentTarget, hit)}
            onBlur={(event) => {
              if (popoverRef.current?.contains(event.relatedTarget as Node | null)) return;
              scheduleHoverClose();
            }}
          >
            {fullOutput.slice(start, end)}
          </mark>,
        );
        cursor = end;
      }
      if (cursor < sliceEnd) parts.push(fullOutput.slice(cursor, sliceEnd));
      return parts;
    },
    [desensitizeRegions.marks, fullOutput, openHoverAction, scheduleHoverClose, locale],
  );

  const renderRestoreSlice = useCallback(
    (sliceStart: number, sliceEnd: number) => {
      if (sliceEnd <= sliceStart) return null;
      const parts: React.ReactNode[] = [];
      let cursor = sliceStart;
      for (const mark of restoreResult.marks.slice(0, HIGHLIGHT_LIMIT)) {
        const markEnd = mark.index + mark.length;
        if (markEnd <= sliceStart) continue;
        if (mark.index >= sliceEnd) break;
        const start = Math.max(sliceStart, mark.index);
        const end = Math.min(sliceEnd, markEnd);
        if (start > cursor) parts.push(fullOutput.slice(cursor, start));
        parts.push(
          <mark
            key={`${mark.index}-${start}`}
            className="vesper-mark vesper-mark-restore"
            title={mark.placeholder}
          >
            {fullOutput.slice(start, end)}
          </mark>,
        );
        cursor = end;
      }
      if (cursor < sliceEnd) parts.push(fullOutput.slice(cursor, sliceEnd));
      return parts;
    },
    [restoreResult.marks, fullOutput],
  );

  const highlighted = useMemo(() => {
    if (!review) return null;
    if (!isFolded) return renderDesensitizeSlice(0, fullOutput.length);
    return foldPlan.blocks.map((block, idx) =>
      block.type === 'gap' ? (
        <button
          key={`gap-${idx}`}
          type="button"
          data-vesper-fold-gap="1"
          data-testid="fold-gap"
          className="vesper-fold-gap"
          onClick={() => {
            setHoverAction(null);
            setFolded(false);
          }}
        >
          ··· {pluralMessage(m.workbench.foldedGap, block.hiddenLines)} ···
        </button>
      ) : (
        <div key={`grp-${block.group.startLine}`} className="vesper-fold-group">
          {renderDesensitizeSlice(block.group.outputStart, block.group.outputEnd)}
        </div>
      ),
    );
  }, [
    review,
    isFolded,
    fullOutput.length,
    foldPlan.blocks,
    renderDesensitizeSlice,
    pluralMessage,
    m.workbench.foldedGap,
  ]);

  const restoredHighlighted = useMemo(() => {
    if (!isFolded) return renderRestoreSlice(0, fullOutput.length);
    return foldPlan.blocks.map((block, idx) =>
      block.type === 'gap' ? (
        <button
          key={`rgap-${idx}`}
          type="button"
          data-vesper-fold-gap="1"
          data-testid="fold-gap"
          className="vesper-fold-gap"
          onClick={() => setFolded(false)}
        >
          ··· {pluralMessage(m.workbench.foldedGap, block.hiddenLines)} ···
        </button>
      ) : (
        <div key={`rgrp-${block.group.startLine}`} className="vesper-fold-group">
          {renderRestoreSlice(block.group.outputStart, block.group.outputEnd)}
        </div>
      ),
    );
  }, [
    isFolded,
    fullOutput.length,
    foldPlan.blocks,
    renderRestoreSlice,
    pluralMessage,
    m.workbench.foldedGap,
  ]);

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
  const displayEdits = useMemo(
    () => (isFolded ? foldPlan.buildFoldedEdits(edits) : edits),
    [isFolded, foldPlan, edits],
  );
  useSyncScroll(
    inputRef,
    resultRef,
    resultTextRef,
    mode === 'restore' ? restoreInput : input,
    displayEdits,
    mode === 'restore' || Boolean(res),
    `${mode}:${isFolded}`,
  );
  const gutterMarkers = useRedactionGutter(
    resultTextRef,
    gutterRef,
    displayText,
    displaySpans,
    `${mode}:${revision}:${isFolded ? 'folded' : 'expanded'}`,
    mode === 'restore' ? Boolean(restoreOutput && gutterBaseSpans.length) : Boolean(res),
  );

  const mappingSize = useMemo(() => Object.keys(lastMapping).length, [lastMapping]);

  const tempRuleIdSet = useMemo(() => new Set(tempRules.map((rule) => rule.id)), [tempRules]);
  const matchedById = useMemo(
    () => new Map(matchedRules.map((rule) => [rule.id, rule])),
    [matchedRules],
  );
  const regularMatchedRules = useMemo(
    () => matchedRules.filter((rule) => !tempRuleIdSet.has(rule.id)),
    [matchedRules, tempRuleIdSet],
  );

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
        {m.workbench.desensitizeMode}
      </button>
      <button
        className={`rounded-md px-3 py-1 ${mode === 'restore' ? 'bg-[var(--vesper-accent)] text-white' : 'border border-[var(--vesper-border)]'}`}
        aria-pressed={mode === 'restore'}
        onClick={() => setMode('restore')}
      >
        {m.workbench.restoreMode}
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
          <span>{m.appName}</span>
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
              {schemeDisplayName(s)}
              {s.isDefault ? ` (${m.common.defaultTag})` : ''}
              {!s.enabled ? ` (${m.common.disabled})` : ''}
            </option>
          ))}
        </select>
      </header>

      {mode === 'desensitize' ? (
        <>
          {(tempRules.length > 0 || (review && regularMatchedRules.length > 0)) && (
            <div
              data-testid="workbench-rule-bar"
              role="region"
              aria-label={m.workbench.matchedRules}
              className="vesper-rule-bar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--vesper-border)] bg-neutral-50/70 px-3 py-1.5 text-xs"
            >
              <span className="shrink-0 text-[11px] font-medium text-[var(--vesper-text-dim)]">
                {m.workbench.matchedRules}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {tempRules.map((tempRule) => {
                  const matched = matchedById.get(tempRule.id);
                  const totalCount = matched?.count ?? 0;
                  const enabled =
                    review && matched
                      ? !review.disabledRules.has(tempRule.id)
                      : !disabledTempIds.has(tempRule.id);
                  const activeCount = activeCountByRule.get(tempRule.id) ?? 0;
                  const name = ruleDisplayName(tempRule);
                  const hint = text(
                    enabled ? 'workbench.ruleChipDisableHint' : 'workbench.ruleChipEnableHint',
                    { name },
                  );
                  const countText =
                    totalCount > 0 && enabled && activeCount < totalCount
                      ? `${formatNumber(activeCount)}/${formatNumber(totalCount)}`
                      : formatNumber(totalCount);
                  return (
                    <div
                      key={tempRule.id}
                      data-testid="temp-rule-chip"
                      data-rule-id={tempRule.id}
                      data-active={String(enabled)}
                      className="vesper-temp-chip-wrap"
                    >
                      <button
                        type="button"
                        className="review-tag vesper-rule-chip vesper-rule-chip-temp"
                        aria-pressed={enabled}
                        aria-label={hint}
                        title={hint}
                        onClick={() => toggleTempRule(tempRule.id)}
                      >
                        <span className="vesper-rule-chip-temp-tag">
                          {m.workbench.tempRuleBadge}
                        </span>
                        <span className="vesper-rule-chip-name">{name}</span>
                        <span className="vesper-rule-chip-count">{countText}</span>
                      </button>
                      <span className="vesper-temp-chip-actions">
                        <button
                          type="button"
                          data-testid="temp-rule-edit"
                          className="vesper-temp-chip-action"
                          title={m.workbench.editTempRule}
                          aria-label={`${m.workbench.editTempRule} · ${name}`}
                          onClick={() => {
                            setHoverAction(null);
                            setTempModal({ mode: 'edit', rule: tempRule });
                          }}
                        >
                          <EditMicroIcon />
                        </button>
                        <button
                          type="button"
                          data-testid="temp-rule-delete"
                          className="vesper-temp-chip-action vesper-temp-chip-action-danger"
                          title={m.workbench.deleteTempRule}
                          aria-label={`${m.workbench.deleteTempRule} · ${name}`}
                          onClick={() => deleteTempRule(tempRule.id)}
                        >
                          <TrashMicroIcon />
                        </button>
                      </span>
                    </div>
                  );
                })}
                {review &&
                  regularMatchedRules.map((rule) => {
                    const def = ruleById.get(rule.id);
                    const displayRuleName = def ? ruleDisplayName(def) : rule.name;
                    const enabled = !review.disabledRules.has(rule.id);
                    const activeCount = activeCountByRule.get(rule.id) ?? 0;
                    const hint = text(
                      enabled ? 'workbench.ruleChipDisableHint' : 'workbench.ruleChipEnableHint',
                      { name: displayRuleName },
                    );
                    const countText =
                      enabled && activeCount < rule.count
                        ? `${formatNumber(activeCount)}/${formatNumber(rule.count)}`
                        : formatNumber(rule.count);
                    return (
                      <button
                        key={rule.id}
                        type="button"
                        className="review-tag vesper-rule-chip"
                        aria-pressed={enabled}
                        aria-label={hint}
                        title={hint}
                        onClick={() => {
                          setHoverAction(null);
                          review.toggleRule(rule.id);
                          saveReviewSnapshot(review);
                          setRevision((v) => v + 1);
                        }}
                      >
                        <span className="vesper-rule-chip-name">{displayRuleName}</span>
                        <span className="vesper-rule-chip-count">{countText}</span>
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
                <span>{m.workbench.original}</span>
                <label className="ms-auto cursor-pointer rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)]">
                  {m.workbench.importFile}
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
                  {m.common.clear}
                </button>
              </div>
              <textarea
                ref={inputRef}
                dir="auto"
                className="vesper-scroll-text min-h-0 flex-1 resize-none bg-transparent p-3 outline-none"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={m.workbench.inputPlaceholder}
              />
            </div>

            {modeSwitch}
            {/* 脱敏结果 + 左侧脱敏位置指示栏 */}
            <div
              data-testid="workbench-pane-output"
              className={`flex min-w-0 flex-col ${isVertical ? 'min-h-0 flex-1' : 'flex-1'}`}
            >
              <div className="flex items-stretch border-b border-[var(--vesper-border)] text-xs text-[var(--vesper-text-dim)]">
                <div className="vesper-gutter-head">
                  <button
                    type="button"
                    data-testid="workbench-fold-toggle"
                    className="vesper-fold-toggle"
                    aria-expanded={!folded}
                    aria-label={folded ? m.workbench.expandAll : m.workbench.foldUnchanged}
                    title={
                      isFolded
                        ? pluralMessage(m.workbench.expandAllHint, foldPlan.hiddenLineCount)
                        : folded
                          ? m.workbench.expandAll
                          : m.workbench.foldUnchanged
                    }
                    disabled={!foldPlan.hasFoldableLines}
                    onClick={() => {
                      setHoverAction(null);
                      setFolded((prev) => !prev);
                    }}
                  >
                    <FoldIcon expanded={!folded} />
                  </button>
                </div>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 px-2.5 py-2">
                  <span>{m.workbench.result}</span>
                  {isFolded && (
                    <span
                      data-testid="workbench-fold-badge"
                      className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600"
                    >
                      {text('workbench.foldedSummary', {
                        shown: foldPlan.changedLineCount,
                        total: foldPlan.totalLines,
                      })}
                    </span>
                  )}
                  {pending && <span>{m.workbench.processing}</span>}
                  {res?.hits.some((hit) => hit.stable) && (
                    <span>{m.workbench.scopeSavedOnCopy}</span>
                  )}
                  <button
                    className="ms-auto rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)] disabled:opacity-50"
                    disabled={!res || copyBusy}
                    onClick={() => void copyRedactedResult()}
                  >
                    {m.workbench.copyResult}
                  </button>
                </div>
              </div>
              <div className="relative flex min-h-0 flex-1 flex-col">
                <div
                  ref={resultRef}
                  className="min-h-0 flex-1 overflow-auto"
                  onScroll={() => {
                    if (hoverAction) setHoverAction(null);
                  }}
                >
                  <div className="relative flex min-h-full">
                    <div
                      ref={gutterRef}
                      data-testid="workbench-redaction-gutter"
                      aria-hidden="true"
                      className="vesper-gutter pb-8"
                    >
                      {gutterMarkers.map((marker) => (
                        <span
                          key={`${marker.top}-${marker.height}-${marker.status}`}
                          data-testid="gutter-marker"
                          data-status={marker.status}
                          className="vesper-gutter-marker"
                          style={{ top: `${Math.round(marker.top + marker.height / 2)}px` }}
                        />
                      ))}
                    </div>
                    <div className="min-w-0 flex-1 pt-3 pe-3 pb-8 ps-2.5">
                      <div
                        ref={resultTextRef}
                        dir="auto"
                        className="vesper-scroll-text whitespace-pre-wrap"
                      >
                        {highlighted}
                        <span aria-hidden="true" className="select-none">
                          {'\u200b'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="vesper-gutter-foot">
                  <button
                    type="button"
                    data-testid="workbench-add-temp-rule"
                    className="vesper-gutter-add"
                    title={m.workbench.addTempRule}
                    aria-label={m.workbench.addTempRule}
                    onClick={() => {
                      setHoverAction(null);
                      setTempModal({ mode: 'add' });
                    }}
                  >
                    <PlusIcon />
                  </button>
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
            dir="auto"
            className={`vesper-scroll-text resize-none bg-transparent p-3 outline-none ${
              isVertical ? 'min-h-0 w-full flex-1' : 'min-w-0 flex-1'
            }`}
            value={restoreInput}
            onChange={(e) => {
              resetScopedResult();
              setRestoreInput(e.target.value);
            }}
            placeholder={m.workbench.restorePlaceholder}
          />
          {modeSwitch}
          <div
            data-testid="workbench-pane-output"
            className={`flex min-w-0 flex-col ${isVertical ? 'min-h-0 flex-1' : 'flex-1'}`}
          >
            <div className="flex items-stretch border-b border-[var(--vesper-border)] text-xs text-[var(--vesper-text-dim)]">
              <div className="vesper-gutter-head">
                <button
                  type="button"
                  data-testid="workbench-fold-toggle"
                  className="vesper-fold-toggle"
                  aria-expanded={!folded}
                  aria-label={folded ? m.workbench.expandAll : m.workbench.foldUnchanged}
                  title={
                    isFolded
                      ? pluralMessage(m.workbench.expandAllHint, foldPlan.hiddenLineCount)
                      : folded
                        ? m.workbench.expandAll
                        : m.workbench.foldUnchanged
                  }
                  disabled={!foldPlan.hasFoldableLines}
                  onClick={() => setFolded((prev) => !prev)}
                >
                  <FoldIcon expanded={!folded} />
                </button>
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 px-2.5 py-2">
                <select
                  aria-label={m.workbench.scopeLabel}
                  className="max-w-full rounded border border-[var(--vesper-border)] px-1 py-0.5"
                  value={scopeSelection}
                  onChange={(event) => {
                    resetScopedResult();
                    setScopeSelection(event.target.value);
                  }}
                >
                  <option value="legacy">{m.workbench.scopeLegacy}</option>
                  <option value="current">{m.workbench.scopeCurrentPage}</option>
                  <option value="own">{m.workbench.scopeOwn}</option>
                  {selectedId === scopeSelection && !selectedScope && (
                    <option value={scopeSelection}>{m.workbench.scopeExpired}</option>
                  )}
                  <optgroup label={m.workbench.scopeHistorical}>
                    {scopeList.scopes
                      .filter((scope) => scope.count || scope.id === selectedId)
                      .map((scope) => {
                        const label =
                          scope.surface === 'page'
                            ? scope.origin
                            : scope.surface === 'workbench'
                              ? m.workbench.scopeWorkbench
                              : m.workbench.scopeSidepanel;
                        const time = new Date(scope.expiresAt).toLocaleTimeString(locale);
                        const foundScheme = schemes.find((s) => s.id === scope.schemeId);
                        const name = foundScheme ? schemeDisplayName(foundScheme) : undefined;
                        return (
                          <option key={scope.id} value={scope.id}>
                            {[label, name, time, formatNumber(scope.count)]
                              .filter(Boolean)
                              .join(' · ')}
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
                  {m.workbench.scopeNew}
                </button>
                {!legacyRestore && (
                  <>
                    <button
                      className="rounded border px-2 py-0.5 disabled:opacity-50"
                      disabled={!selectedScope}
                      onClick={() => void clearScope()}
                    >
                      {m.workbench.scopeClear}
                    </button>
                    <button
                      className="rounded border px-2 py-0.5 disabled:opacity-50"
                      disabled={!selectedScope || !restoreInput || scopeBusy}
                      onClick={() => void restoreSelectedScope()}
                    >
                      {m.workbench.scopeRestore}
                    </button>
                  </>
                )}
                <span>
                  {legacyRestore
                    ? mappingSize > 0
                      ? pluralMessage(m.workbench.mappingCount, mappingSize)
                      : m.workbench.restoreEmpty
                    : selectedScope && pluralMessage(m.workbench.mappingCount, selectedScope.count)}
                </span>
                {isFolded && (
                  <span
                    data-testid="workbench-fold-badge"
                    className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] text-neutral-600"
                  >
                    {text('workbench.foldedSummary', {
                      shown: foldPlan.changedLineCount,
                      total: foldPlan.totalLines,
                    })}
                  </span>
                )}
                <button
                  className="ms-auto rounded border border-[var(--vesper-border)] px-2 py-0.5 hover:border-[var(--vesper-accent)]"
                  disabled={
                    !restoreInput || (!legacyRestore && (!selectedResponse || scopeExpired))
                  }
                  onClick={() => copyText(restoreOutput)}
                >
                  {m.common.copy}
                </button>
              </div>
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
                      key={`${marker.top}-${marker.height}-${marker.status}`}
                      data-testid="gutter-marker"
                      data-status={marker.status}
                      className="vesper-gutter-marker"
                      style={{ top: `${marker.top}px`, height: `${marker.height}px` }}
                    />
                  ))}
                </div>
                <div className="min-w-0 flex-1 py-3 pe-3 ps-2.5">
                  <div
                    ref={resultTextRef}
                    dir="auto"
                    className="vesper-scroll-text whitespace-pre-wrap"
                  >
                    {restoredHighlighted}
                    <span aria-hidden="true" className="select-none">
                      {'\u200b'}
                    </span>
                  </div>
                  {legacyRestore &&
                  (mappingSize === 0 || (restoreInput && !restoreResult.marks.length)) ? (
                    <p className="mt-3 text-xs text-[var(--vesper-text-dim)]">
                      {mappingSize === 0
                        ? m.workbench.restoreNoMappingHint
                        : m.workbench.restoreNoMatch}
                    </p>
                  ) : null}
                  {!legacyRestore && (
                    <p role="status" className="mt-3 text-xs text-[var(--vesper-text-dim)]">
                      {scopeLoadFailed
                        ? m.workbench.scopeLoadFailed
                        : scopeExpired
                          ? m.workbench.scopeExpired
                          : !selectedScope
                            ? m.workbench.scopeUnavailable
                            : selectedResponse?.result.unmatched
                              ? pluralMessage(
                                  m.workbench.scopeUnmatched,
                                  selectedResponse.result.unmatched,
                                )
                              : selectedResponse && !selectedResponse.result.matched
                                ? m.workbench.restoreNoMatch
                                : ''}
                    </p>
                  )}
                </div>
              </div>
            </div>
            <div className="px-3 py-1 text-[10px] text-[var(--vesper-text-dim)]">
              {legacyRestore ? m.workbench.noMapping : m.workbench.scopeIdle}
            </div>
          </div>
        </div>
      )}

      {/* 悬停脱敏条目时的浮动操作标签 */}
      {mode === 'desensitize' && hoverAction && review && (
        <div
          ref={popoverRef}
          data-testid="mark-hover-popover"
          data-placement={hoverAction.placement}
          className="vesper-hover-popover"
          style={{ left: `${hoverAction.x}px`, top: `${hoverAction.y}px` }}
          onMouseEnter={cancelHoverClose}
          onMouseLeave={scheduleHoverClose}
        >
          <span className="vesper-hover-popover-meta">
            {hoverAction.ruleName}
            {hoverAction.enabled && hoverAction.original
              ? ` · ${hoverAction.original.length > 20 ? `${hoverAction.original.slice(0, 20)}…` : hoverAction.original}`
              : ''}
          </span>
          <button
            type="button"
            data-testid="mark-hover-action"
            data-action={hoverAction.enabled ? 'undo' : 'restore'}
            className="vesper-hover-popover-btn"
            onClick={() => {
              review.toggleEntry(hoverAction.id);
              saveReviewSnapshot(review);
              setRevision((v) => v + 1);
              setHoverAction(null);
            }}
          >
            {hoverAction.enabled ? m.workbench.undoRedaction : m.workbench.restoreRedaction}
          </button>
        </div>
      )}

      {/* 临时脱敏规则新建/编辑弹窗（仅当前会话有效） */}
      {tempModal != null && (
        <AddRuleModal
          initialType={tempModal.mode === 'add' ? 'keyword' : undefined}
          initialRule={tempModal.mode === 'edit' ? tempModal.rule : undefined}
          title={
            tempModal.mode === 'edit' ? m.workbench.editTempRuleTitle : m.workbench.addTempRuleTitle
          }
          subtitle={m.workbench.tempRuleSessionHint}
          showTest={false}
          onDelete={
            tempModal.mode === 'edit'
              ? () => {
                  deleteTempRule(tempModal.rule.id);
                  setTempModal(null);
                }
              : undefined
          }
          onCancel={() => setTempModal(null)}
          onConfirm={(rule) => {
            if (tempModal.mode === 'add') {
              setTempRules((prev) => [...prev, { ...rule, enabled: true }]);
            } else {
              setTempRules((prev) => prev.map((item) => (item.id === rule.id ? rule : item)));
            }
            setTempModal(null);
          }}
        />
      )}

      {/* 底部状态条 */}
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--vesper-border)] px-4 py-1.5 text-xs text-[var(--vesper-text-dim)]">
        {mode === 'desensitize' ? (
          <>
            <span>
              {m.workbench.chars} {formatNumber(input.length)}
            </span>
            <span>
              {m.workbench.hits} {formatNumber(review?.active.size ?? 0)}
            </span>
            <span>
              {m.workbench.duration} {formatNumber(res?.durationMs ?? 0)}ms
            </span>
          </>
        ) : (
          <>
            <span>
              {m.workbench.chars} {formatNumber(restoreInput.length)}
            </span>
            <span>
              {m.workbench.restoredHits} {formatNumber(restoreResult.marks.length)}
            </span>
          </>
        )}
        <span className="ms-auto text-[var(--vesper-accent)]">{notice}</span>
      </footer>
    </div>
  );
}
