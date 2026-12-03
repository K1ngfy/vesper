import { useLayoutEffect, type RefObject } from 'react';

export interface TextEdit {
  source: number;
  target: number;
  sourceLength: number;
  targetLength: number;
}

export function mapTextOffset(offset: number, edits: TextEdit[], reverse = false): number {
  const start = (edit: TextEdit) => (reverse ? edit.target : edit.source);
  let low = 0;
  let high = edits.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (start(edits[mid]!) <= offset) low = mid + 1;
    else high = mid;
  }
  const edit = edits[low - 1];
  if (!edit) return offset;
  const from = start(edit);
  const to = reverse ? edit.source : edit.target;
  const fromLength = reverse ? edit.targetLength : edit.sourceLength;
  const toLength = reverse ? edit.sourceLength : edit.targetLength;
  const delta = offset - from;
  return (
    to +
    (delta < fromLength
      ? Math.floor((delta * toLength) / fromLength)
      : toLength + delta - fromLength)
  );
}

/** Use actual wrapped-line positions on both sides, including a layout mirror for the textarea. */
export function useSyncScroll(
  input: RefObject<HTMLTextAreaElement | null>,
  output: RefObject<HTMLDivElement | null>,
  outputText: RefObject<HTMLDivElement | null>,
  text: string,
  edits: TextEdit[],
  enabled: boolean,
  layoutKey?: unknown,
): void {
  useLayoutEffect(() => {
    const left = input.current;
    const right = output.current;
    const rendered = outputText.current;
    if (!left || !right || !rendered || !enabled) return;
    const mirror = document.createElement('div');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.setAttribute('dir', left.getAttribute('dir') || 'auto');
    mirror.className = 'vesper-scroll-mirror';
    mirror.append(document.createTextNode(text), document.createTextNode('\u200b'));
    document.body.append(mirror);

    const range = document.createRange();
    function positions(element: HTMLElement) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          return node.parentElement?.closest('[data-vesper-fold-gap]')
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_ACCEPT;
        },
      });
      const nodes: { node: Text; start: number }[] = [];
      let size = 0;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (!node.length) continue;
        nodes.push({ node, start: size });
        size += node.length;
      }
      const length = Math.max(0, size - 1); // Trailing zero-width character represents the last line.
      function y(offset: number) {
        let lo = 0;
        let hi = nodes.length;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >>> 1;
          if (nodes[mid]!.start <= offset) lo = mid;
          else hi = mid;
        }
        const item = nodes[lo];
        if (!item) return 0;
        range.setStart(item.node, offset - item.start);
        range.setEnd(item.node, offset - item.start + 1);
        return range.getBoundingClientRect().top - element.getBoundingClientRect().top;
      }
      return { length, y };
    }

    const leftPositions = positions(mirror);
    const rightPositions = positions(rendered);
    let mirrorWidth = 0;
    let frame = 0;
    let source = left as HTMLElement;
    const expected = new WeakMap<HTMLElement, number>();
    function sync() {
      frame = 0;
      if (left!.clientWidth !== mirrorWidth) {
        mirrorWidth = left!.clientWidth;
        mirror.style.width = `${mirrorWidth}px`;
      }
      const reverse = source === right;
      const dest = reverse ? left! : right!;
      const from = reverse ? rightPositions : leftPositions;
      const to = reverse ? leftPositions : rightPositions;
      const baseline = from.y(0);
      const top = source.scrollTop;
      let target = 0;
      if (top > 0) {
        if (source.scrollHeight - source.clientHeight - top <= 1) {
          target = dest.scrollHeight - dest.clientHeight;
        } else {
          let lo = 0;
          let hi = from.length + 1;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (from.y(mid) - baseline < top - 1) lo = mid + 1;
            else hi = mid;
          }
          const offset = Math.min(lo, from.length);
          const mapped = Math.max(0, Math.min(to.length, mapTextOffset(offset, edits, reverse)));
          target = to.y(mapped) - to.y(0) + top - (from.y(offset) - baseline);
        }
      }
      target = Math.max(0, Math.min(target, dest.scrollHeight - dest.clientHeight));
      if (Math.abs(dest.scrollTop - target) > 1) {
        dest.scrollTop = target;
        expected.set(dest, dest.scrollTop);
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(sync);
    }
    function scroll(event: Event) {
      const pane = event.currentTarget as HTMLElement;
      const position = expected.get(pane);
      expected.delete(pane);
      if (position !== undefined && Math.abs(position - pane.scrollTop) <= 1) return;
      source = pane;
      schedule();
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(left);
    observer.observe(right);
    left.addEventListener('scroll', scroll, { passive: true });
    right.addEventListener('scroll', scroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      left.removeEventListener('scroll', scroll);
      right.removeEventListener('scroll', scroll);
      mirror.remove();
    };
  }, [input, output, outputText, text, edits, enabled, layoutKey]);
}
