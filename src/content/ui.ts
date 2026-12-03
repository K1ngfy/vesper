/**
 * 注入 UI（文档 4.6）：Shadow DOM 渲染，与宿主页面样式完全隔离。
 * 不用 React，保持 content script 轻量；品牌色：极简黑白。
 *
 * 护栏：
 * - 所有根节点带 data-vesper-ui 标记，粘贴监听器据此跳过自身 UI；
 * - **禁止 innerHTML 拼接**：主流 AI 站点启用 Trusted Types CSP
 *   （require-trusted-types-for 'script'），字符串赋给 innerHTML 会直接抛
 *   TrustedHTML 错误。一旦在 preview 里抛出，用户文本已被 preventDefault
 *   拦下却无处回填 —— 表现为"网页里粘不进去"。故全部改用 createElement +
 *   textContent 构建。
 */
import type { DesensitizeResult, Rule } from '../core/types';
import { createVesperLogoSvg } from '../brand';
import { getTranslator, subscribeLocale } from '../i18n';
import { RedactionReview } from '../core/redaction-review';
import { mountReviewControls } from '../ui/review-controls';

const HOST_ID = 'vesper-shadow-host';
let root: ShadowRoot | undefined;
let activePreview: HTMLDialogElement | undefined;
let unsubscribePreviewLocale: (() => void) | undefined;
let dismissToast: (() => void) | undefined;

function ensureHost(): ShadowRoot {
  if (root?.host.isConnected) return root;
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.dataset.vesperUi = '1';
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;width:0;height:0;z-index:2147483647;';
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(BASE_STYLE);
  shadow.adoptedStyleSheets = [sheet];
  document.documentElement.appendChild(host);
  root = shadow;
  return shadow;
}

const BASE_STYLE = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  /* Minimal black & white: white panel, black text/border, black buttons */
  .panel {
    background: #ffffff; color: #111111;
    border: 1px solid #111111;
    border-radius: 8px; box-shadow: 0 12px 40px rgba(0,0,0,.18);
  }
  .btn {
    border: 1px solid #111111; border-radius: 6px; padding: 8px 14px; font-size: 13px;
    cursor: pointer; color: #ffffff; background: #111111;
  }
  .btn:hover { background: #333333; }
  .btn.ghost { background: #ffffff; border: 1px solid #9ca3af; color: #111111; }
  .btn.danger { background: #ffffff; border: 1px solid #111111; color: #111111; }

  .dialog { width: min(560px, 90vw); max-height: 80vh; overflow: auto; padding: 20px; margin: auto; }
  .dialog::backdrop { background: rgba(0,0,0,.45); }
  .preview[open] { display: flex; flex-direction: column; overflow: hidden; }
  .processing { width: min(260px, 90vw); padding: 24px; text-align: center; font-size: 14px; }
  .spinner {
    width: 26px; height: 26px; margin: 0 auto 12px; border: 2px solid #e5e5e5;
    border-top-color: #111111; border-radius: 50%; animation: spin .8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
  .title { flex: none; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 16px; font-weight: 600; margin-bottom: 4px; }
  .title .hint { font-size: 12px; color: #6b7280; font-weight: 400; margin-left: 2px; }
  .rows { display: flex; flex-direction: column; min-height: 0; margin: 12px 0; }
  .footer { flex: none; display: grid; gap: 12px; border-top: 1px solid #e5e5e5; padding-top: 12px; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: flex-end; }

  @keyframes toast-enter {
    from { opacity: 0.08; transform: translate3d(14px, -6px, 0) scale(0.975); }
    to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
  }
  @keyframes toast-progress {
    from { transform: scaleX(1); }
    to { transform: scaleX(0); }
  }
  .toast {
    position: fixed; top: 20px; right: 20px; z-index: 2147483647;
    min-width: 300px; max-width: min(420px, calc(100vw - 32px));
    padding: 13px 14px 15px;
    display: flex; gap: 12px; align-items: flex-start;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(18px) saturate(180%);
    -webkit-backdrop-filter: blur(18px) saturate(180%);
    color: #0f172a;
    border: 1px solid rgba(15, 23, 42, 0.1);
    border-radius: 14px;
    box-shadow:
      0 20px 45px -12px rgba(15, 23, 42, 0.2),
      0 4px 14px -2px rgba(15, 23, 42, 0.08),
      inset 0 1px 0 rgba(255, 255, 255, 0.9);
    overflow: hidden;
    animation: toast-enter .22s cubic-bezier(0.16, 1, 0.3, 1);
    --toast-accent: #10b981;
    --toast-badge-bg: #ecfdf5;
    --toast-badge-border: #d1fae5;
    --toast-kicker: #047857;
  }
  .toast[data-variant="warning"] {
    --toast-accent: #f59e0b;
    --toast-badge-bg: #fffbeb;
    --toast-badge-border: #fde68a;
    --toast-kicker: #b45309;
  }
  .toast[data-variant="error"] {
    --toast-accent: #ef4444;
    --toast-badge-bg: #fef2f2;
    --toast-badge-border: #fecaca;
    --toast-kicker: #b91c1c;
  }
  .toast[data-variant="info"] {
    --toast-accent: #3b82f6;
    --toast-badge-bg: #eff6ff;
    --toast-badge-border: #dbeafe;
    --toast-kicker: #1d4ed8;
  }
  .toast-badge {
    position: relative; flex: none;
    width: 36px; height: 36px; border-radius: 10px;
    background: var(--toast-badge-bg);
    border: 1px solid var(--toast-badge-border);
    color: #111827;
    display: inline-flex; align-items: center; justify-content: center;
  }
  .toast-dot {
    position: absolute; right: -2px; bottom: -2px;
    width: 10px; height: 10px; border-radius: 999px;
    background: var(--toast-accent);
    border: 2px solid #ffffff;
  }
  .toast-dot.pulse {
    background: #ffffff;
    border: 2px solid #cbd5e1;
    border-top-color: var(--toast-accent);
    animation: spin .85s linear infinite;
  }
  .toast-body {
    flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px;
    padding-top: 1px;
  }
  .toast-kicker {
    font-size: 11px; font-weight: 600; line-height: 1.2;
    letter-spacing: 0.02em; color: var(--toast-kicker);
  }
  .toast-msg {
    font-size: 13px; font-weight: 500; line-height: 1.45;
    color: #0f172a; overflow-wrap: anywhere;
  }
  .toast-controls {
    flex: none; display: inline-flex; align-items: center; gap: 6px;
    margin-left: 2px; align-self: center;
  }
  .toast-undo {
    border: 1px solid #111827; border-radius: 8px;
    padding: 5px 11px; font-size: 12px; font-weight: 500; line-height: 1.2;
    cursor: pointer; background: #111827; color: #ffffff;
    transition: background-color .15s ease, border-color .15s ease;
  }
  .toast-undo:hover { background: #334155; border-color: #334155; }
  .toast-close {
    width: 26px; height: 26px; padding: 0; border: none; border-radius: 7px;
    background: transparent; color: #94a3b8; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    transition: background-color .15s ease, color .15s ease;
  }
  .toast-close:hover { background: rgba(15, 23, 42, 0.06); color: #0f172a; }
  .toast-bar {
    position: absolute; left: 0; right: 0; bottom: 0; height: 2.5px;
    background: var(--toast-accent); opacity: 0.85;
    transform-origin: left center;
    animation: toast-progress var(--toast-duration, 10000ms) linear forwards;
  }
  .toast[data-paused="1"] .toast-bar { animation-play-state: paused; }
  @media (prefers-reduced-motion: reduce) {
    .toast { animation: none; }
    .toast-bar { animation: none; }
    .toast-dot.pulse { animation: none; }
  }
`;

function makeButton(label: string, act: string, cls: string): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.dataset.act = act;
  btn.textContent = label;
  return btn;
}

export function showProcessing(): () => void {
  const shadow = ensureHost();
  dismissToast?.();
  const { m, dir, locale } = getTranslator();
  const dialog = document.createElement('dialog');
  dialog.className = 'panel dialog processing';
  dialog.dir = dir;
  dialog.lang = locale;
  dialog.setAttribute('aria-label', m.content.processing);
  for (const type of ['cancel', 'paste', 'drop', 'wheel']) {
    dialog.addEventListener(type, (event) => event.preventDefault(), { passive: false });
  }

  const spinner = document.createElement('div');
  spinner.className = 'spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  status.textContent = m.content.processing;
  dialog.append(spinner, status);
  shadow.appendChild(dialog);
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  try {
    dialog.showModal();
  } catch (error) {
    close();
    throw error;
  }
  return close;
}

export interface PreviewActions {
  onConfirm: (result: DesensitizeResult) => void;
  onPasteOriginal: () => void;
  onCancel: () => void;
  /** 是否显示可折叠的「脱敏结果 / 原文」对照预览框（由设置控制，默认关） */
  showTextPreview?: boolean;
  /** Current scheme rules so built-in names update dynamically across languages */
  rules?: readonly Rule[];
}

const PREVIEW_CHAR_LIMIT = 4096;
const AUTO_EXPAND_MAX_CHARS = 300;
const AUTO_EXPAND_MAX_LINES = 4;

function appendHighlightedText(
  container: HTMLElement,
  text: string,
  spans: { start: number; end: number; title: string }[],
  markClass: string,
): void {
  container.textContent = '';
  const limit = Math.min(text.length, PREVIEW_CHAR_LIMIT);
  let cursor = 0;
  for (const span of spans) {
    if (span.start >= limit) break;
    const start = Math.max(cursor, span.start);
    const end = Math.min(limit, span.end);
    if (start > cursor) {
      container.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    if (end > start) {
      const mark = document.createElement('mark');
      mark.className = markClass;
      mark.title = span.title;
      mark.textContent = text.slice(start, end);
      container.appendChild(mark);
      cursor = end;
    }
  }
  if (cursor < limit) {
    container.appendChild(document.createTextNode(text.slice(cursor, limit)));
  }
  if (text.length > PREVIEW_CHAR_LIMIT) {
    const tr = getTranslator();
    const note = document.createElement('div');
    note.className = 'pv-truncated';
    note.textContent = tr.text('content.previewTruncated', {
      kb: Math.round(PREVIEW_CHAR_LIMIT / 1024),
    });
    container.appendChild(note);
  }
}

/** 预览弹窗：命中 diff（原文删除线 / 结果高亮）+ 三个操作按钮 */
export function showPreview(
  original: string,
  res: DesensitizeResult,
  actions: PreviewActions,
): void {
  const shadow = ensureHost();
  closePreview();
  dismissToast?.();

  const initialTr = getTranslator();
  const rulesById = new Map((actions.rules ?? []).map((r) => [r.id, r]));

  const dialog = document.createElement('dialog');
  dialog.className = 'panel dialog preview';
  dialog.dir = initialTr.dir;
  dialog.lang = initialTr.locale;
  dialog.setAttribute('aria-label', initialTr.m.content.previewTitle);

  const review = new RedactionReview(original, res);
  const title = document.createElement('div');
  title.className = 'title';
  title.appendChild(createVesperLogoSvg(18));
  const titleText = document.createTextNode(initialTr.m.content.previewTitle);
  title.appendChild(titleText);
  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.setAttribute('aria-live', 'polite');
  let renderTextPreview: (() => void) | undefined;
  const updateHint = () => {
    const tr = getTranslator();
    hint.textContent =
      review.result === res
        ? tr.pluralMessage(tr.m.content.previewHint, review.active.size)
        : tr.pluralMessage(tr.m.content.previewRedactedCount, review.active.size);
    renderTextPreview?.();
  };
  updateHint();
  title.appendChild(hint);

  const rows = document.createElement('div');
  rows.className = 'rows';
  rows.dir = initialTr.dir;
  // Keep originals and edit controls outside the page-accessible shadow tree.
  const details = rows.attachShadow({ mode: 'closed' });
  const controls = document.createElement('div');
  controls.dir = initialTr.dir;
  controls.style.cssText = 'min-height:0;display:flex;flex-direction:column;font-size:13px;';
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .review-controls { min-height: 0; display: flex; flex-direction: column; user-select: none; }
    .review-rows { min-height: 0; overflow: auto; overscroll-behavior: contain; }
    .pv-box { flex: none; margin-top: 10px; border: 1px solid #e5e5e5; border-radius: 6px; background: #fafafa; overflow: hidden; }
    .pv-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; font-size: 12px; color: #525252; user-select: none; }
    .pv-head-left { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; background: none; border: none; padding: 0; font: inherit; color: inherit; }
    .pv-head-left:hover { color: #111111; }
    .pv-tabs { display: inline-flex; align-items: center; gap: 4px; }
    .pv-tab { border: 1px solid #d4d4d4; border-radius: 4px; background: #ffffff; color: #525252; padding: 2px 7px; font-size: 11px; cursor: pointer; }
    .pv-tab[aria-pressed="true"] { border-color: #111111; background: #111111; color: #ffffff; }
    .pv-body { border-top: 1px solid #e5e5e5; background: #ffffff; padding: 8px 10px; max-height: 180px; overflow: auto; overscroll-behavior: contain; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; unicode-bidi: plaintext; text-align: start; color: #111111; }
    .pv-body.compact { max-height: 68px; overflow: hidden; -webkit-mask-image: linear-gradient(to bottom, #000 58%, transparent 100%); mask-image: linear-gradient(to bottom, #000 58%, transparent 100%); cursor: pointer; }
    .pv-mark-redacted { background: #dbeafe; color: #1e3a8a; border-radius: 3px; padding: 0 2px; unicode-bidi: isolate; }
    .pv-mark-original { background: #fee2e2; color: #991b1b; border-radius: 3px; padding: 0 2px; unicode-bidi: isolate; }
    .pv-truncated { margin-top: 6px; font-size: 11px; color: #6b7280; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; }
  `);
  details.adoptedStyleSheets = [sheet];
  details.append(controls);
  const refreshReview = mountReviewControls(controls, review, updateHint, actions.rules);

  let redactedTab: HTMLButtonElement | undefined;
  let originalTab: HTMLButtonElement | undefined;
  let box: HTMLDivElement | undefined;

  if (actions.showTextPreview) {
    const lineCount = original.split('\n').length;
    const isLong = original.length > AUTO_EXPAND_MAX_CHARS || lineCount > AUTO_EXPAND_MAX_LINES;
    let expanded = !isLong;
    let mode: 'redacted' | 'original' = 'redacted';

    box = document.createElement('div');
    box.className = 'pv-box';
    box.dir = initialTr.dir;

    const head = document.createElement('div');
    head.className = 'pv-head';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'pv-head-left';

    const tabs = document.createElement('div');
    tabs.className = 'pv-tabs';

    redactedTab = document.createElement('button');
    redactedTab.type = 'button';
    redactedTab.className = 'pv-tab';
    redactedTab.textContent = initialTr.m.content.previewTabRedacted;

    originalTab = document.createElement('button');
    originalTab.type = 'button';
    originalTab.className = 'pv-tab';
    originalTab.textContent = initialTr.m.content.previewTabOriginal;

    tabs.append(redactedTab, originalTab);
    head.append(toggleBtn, tabs);

    const body = document.createElement('div');
    body.className = 'pv-body';
    body.dir = 'auto';

    box.append(head, body);
    details.append(box);

    renderTextPreview = () => {
      const tr = getTranslator();
      const charSummary = tr.pluralMessage(tr.m.content.previewCharsSummary, original.length);
      toggleBtn.textContent = isLong
        ? `${expanded ? '▾' : '▸'} ${tr.m.content.previewTextLabel} (${charSummary} · ${expanded ? tr.m.content.previewCollapse : tr.m.content.previewExpand})`
        : `${tr.m.content.previewTextLabel} (${charSummary})`;
      toggleBtn.style.cursor = isLong ? 'pointer' : 'default';
      body.className = isLong && !expanded ? 'pv-body compact' : 'pv-body';
      redactedTab?.setAttribute('aria-pressed', String(mode === 'redacted'));
      originalTab?.setAttribute('aria-pressed', String(mode === 'original'));

      const resolveHitRuleName = (ruleId: string, fallback: string) => {
        const def = rulesById.get(ruleId);
        return def ? tr.ruleDisplayName(def) : fallback;
      };

      const currentRes = review.result;
      if (mode === 'redacted') {
        const spans = currentRes.hits
          .map((h) => ({
            start: h.index,
            end: h.index + h.replaced.length,
            title: `${resolveHitRuleName(h.ruleId, h.ruleName)}: ${h.original}`,
          }))
          .sort((a, b) => a.start - b.start);
        appendHighlightedText(body, currentRes.output, spans, 'pv-mark-redacted');
      } else {
        const spans = currentRes.hits
          .map((h) => ({
            start: h.sourceIndex,
            end: h.sourceIndex + h.original.length,
            title: `${resolveHitRuleName(h.ruleId, h.ruleName)} → ${h.replaced}`,
          }))
          .sort((a, b) => a.start - b.start);
        appendHighlightedText(body, original, spans, 'pv-mark-original');
      }
    };

    toggleBtn.addEventListener('click', () => {
      if (!isLong) return;
      expanded = !expanded;
      renderTextPreview?.();
    });
    body.addEventListener('click', () => {
      if (isLong && !expanded) {
        expanded = true;
        renderTextPreview?.();
      }
    });
    redactedTab.addEventListener('click', () => {
      mode = 'redacted';
      renderTextPreview?.();
    });
    originalTab.addEventListener('click', () => {
      mode = 'original';
      renderTextPreview?.();
    });

    renderTextPreview();
  }

  const footer = document.createElement('div');
  footer.className = 'footer';

  const actionBar = document.createElement('div');
  actionBar.className = 'actions';
  const cancelBtn = makeButton(initialTr.m.content.btnCancel, 'cancel', 'btn ghost');
  const originalBtn = makeButton(initialTr.m.content.btnPasteOriginal, 'original', 'btn danger');
  const confirmBtn = makeButton(initialTr.m.content.btnDesensitizedPaste, 'confirm', 'btn');
  actionBar.append(cancelBtn, originalBtn, confirmBtn);
  footer.appendChild(actionBar);

  confirmBtn.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    closePreview();
    actions.onConfirm(review.result);
  });
  originalBtn.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    if (window.confirm(getTranslator().m.content.pasteOriginalConfirm)) {
      closePreview();
      actions.onPasteOriginal();
    }
  });
  const cancel = () => {
    closePreview();
    actions.onCancel();
  };
  cancelBtn.addEventListener('click', cancel);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    cancel();
  });

  unsubscribePreviewLocale = subscribeLocale(() => {
    const tr = getTranslator();
    dialog.dir = tr.dir;
    dialog.lang = tr.locale;
    dialog.setAttribute('aria-label', tr.m.content.previewTitle);
    titleText.textContent = tr.m.content.previewTitle;
    rows.dir = tr.dir;
    controls.dir = tr.dir;
    if (box) box.dir = tr.dir;
    if (redactedTab) redactedTab.textContent = tr.m.content.previewTabRedacted;
    if (originalTab) originalTab.textContent = tr.m.content.previewTabOriginal;
    cancelBtn.textContent = tr.m.content.btnCancel;
    originalBtn.textContent = tr.m.content.btnPasteOriginal;
    confirmBtn.textContent = tr.m.content.btnDesensitizedPaste;
    updateHint();
    refreshReview();
  });

  shadow.appendChild(dialog);
  activePreview = dialog;
  try {
    // 先对空 dialog 调用 showModal() 再挂载含按钮的子节点，避免 Chromium 在跨源 iframe 中
    // 执行 dialog 隐式 autofocus 时报 "Blocked autofocusing on a <button> element in a cross-origin subframe."
    dialog.showModal();
    dialog.append(title, rows, footer);
    cancelBtn.focus({ preventScroll: true });
  } catch (error) {
    closePreview();
    throw error;
  }
}

export function closePreview(): void {
  unsubscribePreviewLocale?.();
  unsubscribePreviewLocale = undefined;
  activePreview?.close();
  activePreview?.remove();
  activePreview = undefined;
}

export type ToastVariant = 'success' | 'warning' | 'error' | 'info';

export const DEFAULT_TOAST_DURATION_MS = 10_000;

export interface ToastActions {
  onUndo?: () => void;
  onDismiss?: () => void;
  persistent?: boolean;
  variant?: ToastVariant;
  durationMs?: number;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createCloseIconSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  svg.appendChild(path);
  return svg;
}

function getToastKickerText(variant: ToastVariant, persistent?: boolean): string {
  const { m } = getTranslator();
  if (persistent) return m.content.toastKickerLoading;
  switch (variant) {
    case 'warning':
      return m.content.toastKickerWarn;
    case 'error':
      return m.content.toastKickerError;
    case 'info':
      return m.content.toastKickerInfo;
    case 'success':
    default:
      return m.content.toastKickerSuccess;
  }
}

/** Toast：右上角精致通知卡片，默认 10 秒自动消失（悬停暂停倒计时），可带撤销与手动关闭 */
export function showToast(message: string, actions: ToastActions = {}): () => void {
  const shadow = ensureHost();
  dismissToast?.();

  const { m, dir, locale } = getTranslator();
  const variant: ToastVariant = actions.variant ?? 'success';
  const duration = actions.durationMs ?? DEFAULT_TOAST_DURATION_MS;

  const toast = document.createElement('div');
  toast.setAttribute('data-vesper-ui', '1');
  toast.dir = dir;
  toast.lang = locale;
  toast.dataset.variant = variant;
  toast.className = 'toast';
  toast.style.setProperty('--toast-duration', `${duration}ms`);

  const badge = document.createElement('div');
  badge.className = 'toast-badge';
  badge.setAttribute('aria-hidden', 'true');
  const dot = document.createElement('span');
  dot.className = actions.persistent ? 'toast-dot pulse' : 'toast-dot';
  badge.append(createVesperLogoSvg(18), dot);

  const body = document.createElement('div');
  body.className = 'toast-body';

  const kicker = document.createElement('span');
  kicker.className = 'toast-kicker';
  kicker.setAttribute('aria-hidden', 'true');
  kicker.textContent = getToastKickerText(variant, actions.persistent);

  const text = document.createElement('span');
  text.className = 'toast-msg';
  text.setAttribute('role', 'status');
  text.textContent = message;

  body.append(kicker, text);
  toast.append(badge, body);

  if (actions.onUndo || !actions.persistent) {
    const controls = document.createElement('div');
    controls.className = 'toast-controls';

    if (actions.onUndo) {
      const undo = makeButton(m.content.undo, 'undo', 'toast-undo');
      undo.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        try {
          actions.onUndo!();
        } finally {
          dismiss();
        }
      });
      controls.appendChild(undo);
    }

    if (!actions.persistent) {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'toast-close';
      closeBtn.dataset.act = 'dismiss';
      closeBtn.setAttribute('aria-label', m.content.toastClose);
      closeBtn.appendChild(createCloseIconSvg());
      closeBtn.addEventListener('click', () => dismiss());
      controls.appendChild(closeBtn);
    }

    toast.appendChild(controls);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = duration;
  let startedAt = performance.now();

  if (!actions.persistent) {
    const bar = document.createElement('div');
    bar.className = 'toast-bar';
    bar.setAttribute('aria-hidden', 'true');
    toast.appendChild(bar);

    timer = setTimeout(dismiss, remaining);

    const pauseTimer = () => {
      if (toast.dataset.paused === '1') return;
      toast.dataset.paused = '1';
      clearTimeout(timer);
      remaining = Math.max(400, remaining - (performance.now() - startedAt));
    };
    const resumeTimer = () => {
      if (toast.dataset.paused !== '1') return;
      delete toast.dataset.paused;
      startedAt = performance.now();
      timer = setTimeout(dismiss, remaining);
    };
    toast.addEventListener('mouseenter', pauseTimer);
    toast.addEventListener('mouseleave', resumeTimer);
    toast.addEventListener('focusin', pauseTimer);
    toast.addEventListener('focusout', (e) => {
      if (!toast.contains(e.relatedTarget as Node | null)) resumeTimer();
    });
  }

  shadow.appendChild(toast);
  dismissToast = dismiss;
  return dismiss;

  function dismiss() {
    if (dismissToast !== dismiss) return;
    clearTimeout(timer);
    toast.remove();
    actions.onDismiss?.();
    dismissToast = undefined;
  }
}

/** 判断事件目标是否在 Vesper 自身 UI 内（护栏） */
export function isOwnUI(el: EventTarget | null): boolean {
  return el === root?.host || (el instanceof Node && Boolean(root?.contains(el)));
}
