import { RedactionReview, REVIEW_PAGE_SIZE } from '../core/redaction-review';
import { t } from '../i18n';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const reviewStyles = `
  .review-tags, .review-pages { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .review-tags { max-height: 4.5rem; overflow: auto; flex: none; margin-bottom: 8px; }
  .review-controls button { font: inherit; color: inherit; cursor: pointer; }
  .review-controls button:disabled { cursor: default; opacity: .45; }
  .review-tag, .review-pages button { padding: 2px 8px; border: 1px solid #9ca3af; border-radius: 10px; background: transparent; }
  .review-tag[aria-pressed="false"] { opacity: .6; text-decoration: line-through; }
  .review-pages { flex: none; justify-content: center; padding: 6px 0 2px; }
  .review-rows { scrollbar-gutter: stable; padding-right: 4px; }
  .review-row { display: block; width: 100%; text-align: left; padding: 8px 14px 8px 4px; border: 0; border-bottom: 1px dashed #e5e5e5; background: transparent; }
  .review-choice { display: grid; grid-template-columns: var(--review-rule-col, 5rem) minmax(0, 1fr) 20px; align-items: center; column-gap: 12px; }
  .review-rule { min-width: 0; max-width: 100%; justify-self: start; text-align: left; color: #6b7280; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .review-diff { min-width: 0; justify-self: start; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; }
  .review-check { box-sizing: border-box; width: 18px; height: 18px; border-radius: 9999px; border: 1.5px solid #9ca3af; background: #ffffff; color: #ffffff; display: inline-flex; align-items: center; justify-content: center; justify-self: end; transition: background-color .15s ease, border-color .15s ease; }
  .review-check svg { opacity: 0; transition: opacity .12s ease; }
  .review-choice[aria-checked="true"] .review-check { background: #16a34a; border-color: #16a34a; }
  .review-choice[aria-checked="true"] .review-check svg { opacity: 1; }
  .review-choice:hover:not(:disabled)[aria-checked="false"] .review-check { border-color: #6b7280; }
  .review-choice:hover:not(:disabled)[aria-checked="true"] .review-check { background: #15803d; border-color: #15803d; }
  .review-row mark { background: #f3f4f6; color: #111; border-radius: 3px; padding: 0 3px; }
  .review-count { margin-left: 6px; font-size: 11px; color: #6b7280; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .review-row del, .review-diff > span { color: #6b7280; }
  .review-row:hover:not(:disabled), .review-tag:hover { background: #f3f4f6; }
  .review-row:focus-visible, .review-tag:focus-visible, .review-pages button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
`;

export function toggleLabel(enabled: boolean, subject: string): string {
  return `${enabled ? '撤销脱敏' : '恢复脱敏'} · ${subject}`;
}

function visualWidthEm(label: string): number {
  let width = 0;
  for (const ch of label) {
    width += /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1.05 : 0.62;
  }
  return width;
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
) {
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
  rows.setAttribute('aria-label', t.content.previewList);
  const maxRuleEm = review.rules.reduce((max, { name }) => Math.max(max, visualWidthEm(name)), 3.2);
  const ruleColEm = Math.min(8.5, Math.max(3.5, Math.ceil((maxRuleEm + 0.4) * 2) / 2));
  rows.style.setProperty('--review-rule-col', `${ruleColEm}em`);

  const pages = document.createElement('div');
  pages.className = 'review-pages';
  pages.setAttribute('aria-label', '分页');
  panel.append(tags, rows, pages);
  container.append(panel);

  let page = 0;
  const groups: { key: string; ids: number[]; hit: (typeof review.entries)[number]['hit'] }[] = [];
  const groupIndex = new Map<string, number>();
  for (const { id, hit } of review.entries) {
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
  const ruleNames = new Map(review.rules.map((rule) => [rule.id, rule.name]));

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

  const ruleButtons = review.rules.map(({ id, name, count }) => {
    const el = button(name, () => {
      review.toggleRule(id);
      refresh();
      onChange();
    });
    el.className = 'review-tag';
    tags.append(el);
    return { el, id, name, count };
  });
  const prev = button('上一页', () => navigate(page - 1));
  const next = button('下一页', () => navigate(page + 1));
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
    for (const { el, id, name, count } of ruleButtons) {
      const enabled = !review.disabledRules.has(id);
      el.textContent = `${name} × ${count} ${enabled ? '×' : '↶'}`;
      const label = toggleLabel(enabled, name);
      el.setAttribute('aria-pressed', String(enabled));
      el.setAttribute('aria-label', label);
      el.title = label;
    }
    const activeElement = (rows.getRootNode() as Document | ShadowRoot).activeElement;
    const focusId = activeElement instanceof HTMLElement ? activeElement.dataset.entry : undefined;
    const scroll = rows.scrollTop;
    const visible = groups.slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE);
    let focus: HTMLButtonElement | undefined;
    rows.replaceChildren(
      ...visible.map(({ ids, hit }) => {
        const primaryId = ids[0]!;
        const active = ids.map((id) => review.active.get(id)).find(Boolean);
        const ruleDisabled = review.disabledRules.has(hit.ruleId);
        const enabled = !ruleDisabled && ids.some((id) => !review.disabledEntries.has(id));
        const ruleName = hit.ruleName?.trim() || ruleNames.get(hit.ruleId) || t.options.ruleUnnamed;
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
        original.textContent = hit.original;
        diff.append(original);
        if (active) {
          const mark = document.createElement('mark');
          mark.textContent = active.map((part) => part.replaced || '∅').join(' · ');
          diff.append(' → ', mark);
        }
        if (ids.length > 1) {
          const count = document.createElement('span');
          count.className = 'review-count';
          count.textContent = `×${ids.length}`;
          diff.append(count);
        }

        row.append(rule, diff, createCheckCircle());
        if (row.dataset.entry === focusId) focus = row;
        return row;
      }),
    );
    focus?.focus({ preventScroll: true });
    rows.scrollTop = scroll;
    prev.disabled = page === 0;
    next.disabled = page + 1 === pageCount;
    status.textContent =
      groups.length === review.entries.length
        ? `共 ${review.entries.length} 条 · ${page + 1} / ${pageCount}`
        : `共 ${groups.length} 项（${review.entries.length} 处）· ${page + 1} / ${pageCount}`;
  }

  refresh();
  return refresh;
}
