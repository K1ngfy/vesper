import { RedactionReview, REVIEW_PAGE_SIZE } from '../core/redaction-review';
import { t } from '../i18n';

export const reviewStyles = `
  .review-tags, .review-pages { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  .review-tags { max-height: 4.5rem; overflow: auto; flex: none; }
  .review-controls button { font: inherit; color: inherit; cursor: pointer; }
  .review-controls button:disabled { cursor: default; opacity: .45; }
  .review-tag, .review-pages button { padding: 2px 7px; border: 1px solid #9ca3af; border-radius: 10px; background: transparent; }
  .review-tag[aria-pressed="false"] { opacity: .6; text-decoration: line-through; }
  .review-pages { flex: none; justify-content: center; padding: 5px 0; }
  .review-row { display: block; width: 100%; text-align: start; padding: 6px 2px; border: 0; border-bottom: 1px dashed #e5e5e5; background: transparent; white-space: pre-wrap; overflow-wrap: anywhere; }
  .review-choice { display: grid; grid-template-columns: minmax(0, 1fr) 1.1rem; align-items: center; gap: 8px; }
  .review-choice::after { content: ''; box-sizing: border-box; width: 1rem; height: 1rem; border: 1px solid currentColor; border-radius: 3px; text-align: center; line-height: 1rem; }
  .review-choice[aria-checked="true"]::after { content: '✓'; color: white; background: #111; border-color: #111; }
  .review-row mark { background: #f3f4f6; color: #111; }
  .review-row span, .review-row del { color: #6b7280; }
  .review-row:hover:not(:disabled), .review-tag:hover { background: #f3f4f6; }
  .review-row:focus-visible, .review-tag:focus-visible, .review-pages button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
`;

export function toggleLabel(enabled: boolean, subject: string): string {
  return `${enabled ? '撤销脱敏' : '恢复脱敏'} · ${subject}`;
}

/** Shared, dependency-free controls. The paste preview mounts this in a closed shadow tree. */
export function mountReviewControls(
  container: HTMLElement,
  review: RedactionReview,
  onChange: () => void,
  expandable = false,
) {
  const panel = document.createElement('div');
  const list = expandable ? document.createElement('details') : panel;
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
  if (expandable) {
    const summary = document.createElement('summary');
    summary.textContent = t.workbench.hitList;
    list.append(summary);
    panel.append(list);
  }
  const tags = document.createElement('div');
  tags.className = 'review-tags';
  const rows = document.createElement('div');
  rows.className = 'review-rows';
  rows.tabIndex = 0;
  rows.setAttribute('role', 'region');
  rows.setAttribute('aria-label', t.content.previewList);
  const pages = document.createElement('div');
  pages.className = 'review-pages';
  pages.setAttribute('aria-label', '分页');
  panel.prepend(tags);
  list.append(rows, pages);
  container.append(panel);

  let page = 0;
  const pageCount = Math.max(1, Math.ceil(review.entries.length / REVIEW_PAGE_SIZE));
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
    const visible = review.entries.slice(page * REVIEW_PAGE_SIZE, (page + 1) * REVIEW_PAGE_SIZE);
    let focus: HTMLButtonElement | undefined;
    rows.replaceChildren(
      ...visible.map(({ id, hit }) => {
        const active = review.active.get(id);
        const enabled = !review.disabledEntries.has(id) && !review.disabledRules.has(hit.ruleId);
        const row = button(toggleLabel(enabled, hit.ruleName), () => {
          review.toggleEntry(id);
          refresh();
          onChange();
        });
        row.className = 'review-row';
        row.dataset.entry = String(id);
        row.disabled = review.disabledRules.has(hit.ruleId);
        if (expandable) row.setAttribute('aria-pressed', String(enabled));
        else {
          row.classList.add('review-choice');
          row.setAttribute('role', 'checkbox');
          row.setAttribute('aria-checked', String(enabled));
        }
        const content = document.createElement('span');
        const rule = document.createElement('span');
        rule.textContent = expandable ? `${enabled ? '↶' : '↷'} ${hit.ruleName}` : hit.ruleName;
        const original = document.createElement(active ? 'del' : 'span');
        original.textContent = hit.original;
        content.append(rule, expandable ? document.createElement('br') : '　', original);
        if (active) {
          const mark = document.createElement('mark');
          mark.textContent = active.map((part) => part.replaced || '∅').join(' · ');
          content.append(' → ', mark);
        }
        row.append(content);
        if (row.dataset.entry === focusId) focus = row;
        return row;
      }),
    );
    focus?.focus({ preventScroll: true });
    rows.scrollTop = scroll;
    prev.disabled = page === 0;
    next.disabled = page + 1 === pageCount;
    status.textContent = `共 ${review.entries.length} 条 · ${page + 1} / ${pageCount}`;
  }

  refresh();
  return refresh;
}
