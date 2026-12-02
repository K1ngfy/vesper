import { useLayoutEffect, useState, type RefObject } from 'react';

export type GutterEntryStatus = 'redacted' | 'revoked';
export type GutterMarkerStatus = GutterEntryStatus | 'mixed';

export interface GutterSpan {
  index: number;
  length: number;
  status: GutterEntryStatus;
}

export interface GutterMarker {
  top: number;
  height: number;
  status: GutterMarkerStatus;
}

export interface RawGutterRect {
  top: number;
  height: number;
  status?: GutterMarkerStatus;
}

function combineStatus(a: GutterMarkerStatus, b: GutterMarkerStatus): GutterMarkerStatus {
  return a === b ? a : 'mixed';
}

/** 将同一视觉行的多个矩形去重合并并聚合状态，保留行间微间距以区分相邻脱敏行。 */
export function mergeLineRects(rects: readonly RawGutterRect[]): GutterMarker[] {
  const valid = rects
    .filter((r) => Number.isFinite(r.top) && Number.isFinite(r.height) && r.height > 0)
    .map((r) => ({ top: r.top, height: r.height, status: r.status ?? 'redacted' }))
    .sort((a, b) => a.top - b.top);
  if (!valid.length) return [];

  const bands: { top: number; bottom: number; status: GutterMarkerStatus }[] = [];
  for (const rect of valid) {
    const bottom = rect.top + rect.height;
    const prev = bands.at(-1);
    if (prev) {
      const prevHeight = prev.bottom - prev.top;
      const sameLineThreshold = Math.max(4, Math.min(rect.height, prevHeight) * 0.5);
      if (Math.abs(rect.top - prev.top) < sameLineThreshold) {
        prev.top = Math.min(prev.top, rect.top);
        prev.bottom = Math.max(prev.bottom, bottom);
        prev.status = combineStatus(prev.status, rect.status);
        continue;
      }
    }
    bands.push({ top: rect.top, bottom, status: rect.status });
  }

  return bands.map(({ top, bottom, status }) => {
    const rawHeight = bottom - top;
    const inset = rawHeight > 12 ? 2 : rawHeight > 6 ? 1 : 0;
    return {
      top: Math.round(top + inset),
      height: Math.max(6, Math.round(rawHeight - inset * 2)),
      status,
    };
  });
}

function sameMarkers(a: readonly GutterMarker[], b: readonly GutterMarker[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.top !== b[i]!.top || a[i]!.height !== b[i]!.height || a[i]!.status !== b[i]!.status) {
      return false;
    }
  }
  return true;
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function findSegment(segments: readonly TextSegment[], offset: number): TextSegment {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid]!.end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return segments[lo]!;
}

/** 测量展示文本中所有脱敏/已撤销片段覆盖的视觉行位置及状态（相对 gutter 顶部）。 */
export function measureRedactionMarkers(
  outputEl: HTMLElement,
  gutterEl: HTMLElement,
  displayText: string,
  spans: readonly GutterSpan[],
): GutterMarker[] {
  if (!spans.length) return [];

  const walker = document.createTreeWalker(outputEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.parentElement?.closest('[data-vesper-fold-gap]')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const segments: TextSegment[] = [];
  let totalLength = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.length) continue;
    segments.push({ node, start: totalLength, end: totalLength + node.length });
    totalLength += node.length;
  }
  if (!segments.length || totalLength === 0) return [];

  const gutterTop = gutterEl.getBoundingClientRect().top;
  const range = document.createRange();
  const raw: RawGutterRect[] = [];

  const setCharRange = (startOffset: number, endOffset: number) => {
    const clampedStart = Math.max(0, Math.min(startOffset, totalLength - 1));
    const clampedEnd = Math.max(clampedStart + 1, Math.min(endOffset, totalLength));
    const startSeg = findSegment(segments, clampedStart);
    const endSeg = findSegment(segments, clampedEnd - 1);
    range.setStart(startSeg.node, clampedStart - startSeg.start);
    range.setEnd(endSeg.node, clampedEnd - endSeg.start);
  };

  const singleCharRect = (offset: number): DOMRect => {
    setCharRange(offset, offset + 1);
    return range.getBoundingClientRect();
  };

  let cachedLineEnd = -1;
  let cachedStatus: GutterEntryStatus | null = null;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]!;
    if (span.index < cachedLineEnd && span.status === cachedStatus) continue;

    // 同一逻辑行未折行且状态一致时，仅测量一次以提升大文本多命中性能。
    const nextSpan = spans[i + 1];
    if (nextSpan) {
      const nextNewline = displayText.indexOf('\n', span.index);
      const lineEnd = nextNewline === -1 ? displayText.length : nextNewline;
      if (nextSpan.index < lineEnd && lineEnd > 0) {
        const lineStart = span.index > 0 ? displayText.lastIndexOf('\n', span.index - 1) + 1 : 0;
        const startRect = singleCharRect(lineStart);
        const endRect = singleCharRect(Math.max(lineStart, lineEnd - 1));
        if (
          startRect.height > 0 &&
          endRect.height > 0 &&
          Math.abs(startRect.top - endRect.top) < 4
        ) {
          raw.push({
            top: startRect.top - gutterTop,
            height: startRect.height,
            status: span.status,
          });
          cachedLineEnd = lineEnd;
          cachedStatus = span.status;
          continue;
        }
      }
    }

    setCharRange(span.index, span.index + Math.max(1, span.length));
    const rects = range.getClientRects();
    for (let r = 0; r < rects.length; r++) {
      const rect = rects[r]!;
      if (rect.height > 0) {
        raw.push({
          top: rect.top - gutterTop,
          height: rect.height,
          status: span.status,
        });
      }
    }
  }

  return mergeLineRects(raw);
}

/** 实时跟踪工作台结果区的脱敏/撤销位置标记，响应内容编辑、折叠展开与容器尺寸变化。 */
export function useRedactionGutter(
  outputTextRef: RefObject<HTMLElement | null>,
  gutterRef: RefObject<HTMLElement | null>,
  displayText: string,
  spans: readonly GutterSpan[] | undefined,
  layoutKey: string | number,
  enabled: boolean,
): GutterMarker[] {
  const [markers, setMarkers] = useState<GutterMarker[]>([]);

  useLayoutEffect(() => {
    const outputEl = outputTextRef.current;
    const gutterEl = gutterRef.current;
    if (!enabled || !outputEl || !gutterEl || !spans?.length) {
      setMarkers((prev) => (prev.length ? [] : prev));
      return;
    }

    let frame = 0;
    const update = () => {
      frame = 0;
      const next = measureRedactionMarkers(outputEl, gutterEl, displayText, spans);
      setMarkers((prev) => (sameMarkers(prev, next) ? prev : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    const observer = new ResizeObserver(schedule);
    observer.observe(outputEl);
    if (outputEl.parentElement) observer.observe(outputEl.parentElement);

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [outputTextRef, gutterRef, displayText, spans, layoutKey, enabled]);

  return markers;
}
