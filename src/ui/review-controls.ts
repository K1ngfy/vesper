import { RedactionReview, REVIEW_PAGE_SIZE } from '../core/redaction-review';
import type { Rule } from '../core/types';
import { getTranslator } from '../i18n';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const reviewStyles = `
  .review-tags, .review-pages { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .review-tags { max-height: 4.5rem; overflow: auto; flex: none; margin-bottom: 8px; }
  .review-controls button { font: inherit; color: inherit; cursor: pointer; }
  .review-controls button:disabled { cursor: default; opacity: .45; }
  .review-tag { display: inline-flex; align-items: center; gap: 6px; max-width: 16rem; padding-block: 2px; padding-inline: 9px 6px; border: 1px solid #86efac; border-radius: 9999px; background: #ecfdf5; color: #15803d; font-size: 12px; font-weight: 500; line-height: 1.4; transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
  .review-tag[aria-pressed="true"]:hover { background: #dcfce7; border-color: #4ade80; }
  .review-tag[aria-pressed="false"] { border-color: #d1d5db; background: #f3f4f6; color: #6b7280; }
  .review-tag[aria-pressed="false"]:hover { background: #e5e7eb; border-color: #9ca3af; color: #374151; }
  .review-tag-name { min-width: 0; max-width: 11rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .review-tag-count { flex: none; padding: 0 5px; border-radius: 9999px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; font-size: 11px; line-height: 1.4; background: rgba(21, 128, 61, 0.12); color: #166534; }
  .review-tag[aria-pressed="false"] .review-tag-count { background: rgba(107, 114, 128, 0.14); color: #6b7280; }
  .review-tag-action { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border-radius: 9999px; color: #16a34a; transition: background-color .15s ease, color .15s ease; }
  .review-tag[aria-pressed="true"]:hover .review-tag-action { background: rgba(21, 128, 61, 0.14); color: #15803d; }
  .review-tag[aria-pressed="false"] .review-tag-action { color: #6b7280; }
  .review-tag[aria-pressed="false"]:hover .review-tag-action { background: rgba(107, 114, 128, 0.14); color: #374151; }
  .review-pages button { padding: 2px 8px; border: 1px solid #9ca3af; border-radius: 10px; background: transparent; }
  .review-pages { flex: none; justify-content: center; padding: 6px 0 2px; }
  .review-rows { scrollbar-gutter: stable; padding-inline-end: 4px; }
  .review-row { display: block; width: 100%; text-align: start; padding-block: 8px; padding-inline: 4px 14px; border: 0; border-bottom: 1px dashed #e5e5e5; background: transparent; }
  .review-choice { display: grid; grid-template-columns: var(--review-rule-col, 5rem) minmax(0, 1fr) 20px; align-items: center; column-gap: 12px; }
  .review-rule { min-width: 0; max-width: 100%; justify-self: start; text-align: start; color: #6b7280; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .review-diff { min-width: 0; justify-self: start; text-align: start; white-space: pre-wrap; overflow-wrap: anywhere; }
  .review-diff del, .review-diff mark, .review-diff > span { unicode-bidi: isolate; }
  .review-check { box-sizing: border-box; width: 18px; height: 18px; border-radius: 9999px; border: 1.5px solid #9ca3af; background: #ffffff; color: #ffffff; display: inline-flex; align-items: center; justify-content: center; justify-self: end; transition: background-color .15s ease, border-color .15s ease; }
  .review-check svg { opacity: 0; transition: opacity .12s ease; }
  .review-choice[aria-checked="true"] .review-check { background: #16a34a; border-color: #16a34a; }
  .review-choice[aria-checked="true"] .review-check svg { opacity: 1; }
  .review-choice:hover:not(:disabled)[aria-checked="false"] .review-check { border-color: #6b7280; }
  .review-choice:hover:not(:disabled)[aria-checked="true"] .review-check { background: #15803d; border-color: #15803d; }
  .review-row mark { background: #f3f4f6; color: #111; border-radius: 3px; padding: 0 3px; }
  .review-count { margin-inline-start: 6px; font-size: 11px; color: #6b7280; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .review-row del, .review-diff > span { color: #6b7280; }
  .review-row:hover:not(:disabled), .review-pages button:hover:not(:disabled) { background: #f3f4f6; }
  .review-row:focus-visible, .review-tag:focus-visible, .review-pages button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
`;

export function toggleLabel(enabled: boolean, subject: string): string {
  return getTranslator().text(enabled ? 'content.toggleUndo' : 'content.toggleRestore', {
    subject,
  });
}

function visualWidthEm(label: string): number {
  let width = 0;
  for (const ch of label) {
    width += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1.05 : 0.62;
  }
  return width;
}

function createTagActionIcon(enabled: boolean): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = 'review-tag-action';
  wrap.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('fill', 'none');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    enabled ? 'M4.5 4.5l7 7M11.5 4.5l-7 7' : 'M3.5 6h6a3.5 3.5 0 1 1 0 7H6.5M5.5 3.8 3.2 6l2.3 2.2',
  );
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.7');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  wrap.appendChild(svg);
  return wrap;
}

function createCheckCircle(): HTMLSpanElement {
  const circle = document.createElement('span');
  circle.className = 'review-check';
  circle.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('fill', 'none');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M3.5 8.2l3 3L12.5 5');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  circle.appendChild(svg);
  return circle;
}

/** Shared, dependency-free controls. The paste preview mounts this in a closed shadow tree. */
export function mountReviewControls(
  container: HTMLElement,
  review: RedactionReview,
  onChange: () => void,
  rules?: readonly Rule[],
) {
  const tr0 = getTranslator();
  const panel = document.createElement('div');
  panel.className = 'review-controls';
  const root = container.getRootNode();
  container.replaceChildren();
  if (root instanceof ShadowRoot) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(reviewStyles);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } else {
    const style = document.createElement('style');
    style.textContent = reviewStyles;
    container.append(style);
  }
  const tags = document.createElement('div');
  tags.className = 'review-tags';
  const rows = document.createElement('div');
  rows.className = 'review-rows';
  rows.tabIndex = 0;
  rows.setAttribute('role', 'region');
  rows.setAttribute('aria-label', tr0.m.content.previewList);
  const pages = document.createElement('div');
  pages.className = 'review-pages';
  pages.setAttribute('aria-label', tr0.m.content.paginationLabel);
  panel.append(tags, rows, pages);
  container.append(panel);

  let page = 0;
  const allRuleNames = new Map(review.rules.map((rule) => [rule.id, rule.name]));
  const rulesById = new Map((rules ?? []).map((rule) => [rule.id, rule]));

  function button(label: string, action: () => void) {
    const el = document.createElement('button');
    el.type = 'button';
    el.title = label;
    el.setAttribute('aria-label', label);
    el.addEventListener('click', (event) => {
      if (event.isTrusted) action();
    });
    return el;
  }

  const prev = button(tr0.m.content.prevPage, () => navigate(page - 1));
  const next = button(tr0.m.content.nextPage, () => navigate(page + 1));
  prev.textContent = '‹';
  next.textContent = '›';
  const status = document.createElement('span');
  status.setAttribute('aria-live', 'polite');
  pages.append(prev, status, next);

  function navigate(destination: number) {
    page = destination;
    refresh();
    rows.scrollTop = 0;
    if (prev.disabled) next.focus();
    else if (next.disabled) prev.focus();
  }

  function refresh() {
    const tr = getTranslator();
    rows.setAttribute('aria-label', tr.m.content.previewList);
    pages.setAttribute('aria-label', tr.m.content.paginationLabel);
    prev.title = tr.m.content.prevPage;
    prev.setAttribute('aria-label', tr.m.content.prevPage);
    next.title = tr.m.content.nextPage;
    next.setAttribute('aria-label', tr.m.content.nextPage);

    const activeElement = (panel.getRootNode() as Document | ShadowRoot).activeElement;
    const focusEntryId =
      activeElement instanceof HTMLElement ? activeElement.dataset.entry : undefined;
    const focusRuleId =
      activeElement instanceof HTMLElement ? activeElement.dataset.rule : undefined;

    const resolveRuleLabel = (id: string, fallback?: string): string => {
      const def = rulesById.get(id);
      if (def) return tr.ruleDisplayName(def);
      return fallback?.trim() || allRuleNames.get(id) || tr.m.options.ruleUnnamed;
    };

    const resolvedVisibleRules = review.visibleRules.map((rule) => ({
      ...rule,
      displayName: resolveRuleLabel(rule.id, rule.name),
    }));

    const maxRuleEm = resolvedVisibleRules.reduce(
      (max, { displayName }) => Math.max(max, visualWidthEm(displayName)),
      3.2,
    );
    const ruleColEm = Math.min(10, Math.max(3.5, Math.ceil((maxRuleEm + 0.4) * 2) / 2));
    rows.style.setProperty('--review-rule-col', `${ruleColEm}em`);

    let focusTag: HTMLButtonElement | undefined;
    tags.replaceChildren(
      ...resolvedVisibleRules.map(({ id, displayName, count }) => {
        const enabled = !review.disabledRules.has(id);
        const label = toggleLabel(enabled, displayName);
        const el = button(label, () => {
          review.toggleRule(id);
          refresh();
          onChange();
        });
        el.className = 'review-tag';
        el.dataset.rule = id;
        const nameEl = document.createElement('span');
        nameEl.className = 'review-tag-name';
        nameEl.textContent = displayName;
        const countEl = document.createElement('span');
        countEl.className = 'review-tag-count';
        countEl.textContent = tr.formatNumber(count);
        el.append(nameEl, countEl, createTagActionIcon(enabled));
        el.setAttribute('aria-pressed', String(enabled));
        if (id === focusRuleId) focusTag = el;
        return el;
      }),
    );

    const ruleNames = new Map(resolvedVisibleRules.map((rule) => [rule.id, rule.displayName]));
    const visibleEntries = review.visibleEntries;
    const groups: { key: string; ids: number[]; hit: (typeof visibleEntries)[number]['hit'] }[] =
      [];
    const groupIndex = new Map<string, number>();
    for (const { id, hit } of visibleEntries) {
      const key = `${hit.ruleId}\0${hit.original}\0${hit.replaced}`;
      const existing = groupIndex.get(key);
      if (existing !== undefined) {
        groups[existing]!.ids.push(id);
      } else {
        groupIndex.set(key, groups.length);
        groups.push({ key, ids: [id], hit });
      }
    }
    const pageCount = Math.max(1, Math.ceil(groups.length / REVIEW_PAGE_SIZE));
    page = Math.min(page, pageCount - 1);
    const scroll = rows.scrollTop;
    const visible = groups.slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE);
    let focusRow: HTMLButtonElement | undefined;
    rows.replaceChildren(
      ...visible.map(({ ids, hit }) => {
        const primaryId = ids[0]!;
        const active = ids.map((id) => review.active.get(id)).find(Boolean);
        const ruleDisabled = review.disabledRules.has(hit.ruleId);
        const enabled = !ruleDisabled && ids.some((id) => !review.disabledEntries.has(id));
        const ruleName = ruleNames.get(hit.ruleId) || resolveRuleLabel(hit.ruleId, hit.ruleName);
        const row = button(toggleLabel(enabled, ruleName), () => {
          for (const id of ids) {
            const entryEnabled = !review.disabledEntries.has(id);
            if (entryEnabled === enabled) review.toggleEntry(id);
          }
          refresh();
          onChange();
        });
        row.className = 'review-row review-choice';
        row.dataset.entry = String(primaryId);
        row.disabled = ruleDisabled;
        row.setAttribute('role', 'checkbox');
        row.setAttribute('aria-checked', String(enabled));

        const rule = document.createElement('span');
        rule.className = 'review-rule';
        rule.textContent = ruleName;

        const diff = document.createElement('span');
        diff.className = 'review-diff';
        const original = document.createElement(active ? 'del' : 'span');
        const origBdi = document.createElement('bdi');
        origBdi.textContent = hit.original;
        original.append(origBdi);
        diff.append(original);
        if (active) {
          const mark = document.createElement('mark');
          const markBdi = document.createElement('bdi');
          markBdi.textContent = active.map((part) => part.replaced || '∅').join(' · ');
          mark.append(markBdi);
          diff.append(' → ', mark);
        }
        if (ids.length > 1) {
          const count = document.createElement('span');
          count.className = 'review-count';
          count.textContent = `×${tr.formatNumber(ids.length)}`;
          diff.append(count);
        }

        row.append(rule, diff, createCheckCircle());
        if (row.dataset.entry === focusEntryId) focusRow = row;
        return row;
      }),
    );
    focusTag?.focus({ preventScroll: true });
    focusRow?.focus({ preventScroll: true });
    rows.scrollTop = scroll;
    prev.disabled = page === 0;
    next.disabled = page + 1 === pageCount;
    status.textContent =
      groups.length === visibleEntries.length
        ? tr.text('content.pageSummarySingle', {
            total: visibleEntries.length,
            page: page + 1,
            pageCount,
          })
        : tr.text('content.pageSummaryGrouped', {
            groups: groups.length,
            total: visibleEntries.length,
            page: page + 1,
            pageCount,
          });
  }

  refresh();
  return refresh;
}
