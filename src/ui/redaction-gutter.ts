import { useLayoutEffect, useState, type RefObject } from 'react';
import type { Hit } from '../core/types';

export interface GutterMarker {
  top: number;
  height: number;
}

/** 将同一视觉行的多个矩形去重合并，并保留行间微间距以便区分相邻脱敏行。 */
export function mergeLineRects(rects: readonly GutterMarker[]): GutterMarker[] {
  const valid = rects
    .filter((r) => Number.isFinite(r.top) && Number.isFinite(r.height) && r.height > 0)
    .sort((a, b) => a.top - b.top);
  if (!valid.length) return [];

  const bands: { top: number; bottom: number }[] = [];
  for (const rect of valid) {
    const bottom = rect.top + rect.height;
    const prev = bands.at(-1);
    if (prev) {
      const prevHeight = prev.bottom - prev.top;
      const sameLineThreshold = Math.max(4, Math.min(rect.height, prevHeight) * 0.5);
      if (Math.abs(rect.top - prev.top) < sameLineThreshold) {
        prev.top = Math.min(prev.top, rect.top);
        prev.bottom = Math.max(prev.bottom, bottom);
        continue;
      }
    }
    bands.push({ top: rect.top, bottom });
  }

  return bands.map(({ top, bottom }) => {
    const rawHeight = bottom - top;
    const inset = rawHeight > 12 ? 2 : rawHeight > 6 ? 1 : 0;
    return {
      top: Math.round(top + inset),
      height: Math.max(6, Math.round(rawHeight - inset * 2)),
    };
  });
}

function sameMarkers(a: readonly GutterMarker[], b: readonly GutterMarker[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.top !== b[i]!.top || a[i]!.height !== b[i]!.height) return false;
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

/** 测量结果文本中全部有效脱敏命中覆盖的视觉行位置（相对 gutter 顶部）。 */
export function measureRedactionMarkers(
  outputEl: HTMLElement,
  gutterEl: HTMLElement,
  outputText: string,
  hits: readonly Hit[],
): GutterMarker[] {
  if (!hits.length) return [];

  const walker = document.createTreeWalker(outputEl, NodeFilter.SHOW_TEXT);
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
  const raw: GutterMarker[] = [];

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

  let cachedSingleLineEnd = -1;
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]!;
    if (hit.index < cachedSingleLineEnd) continue;

    // 同一逻辑行存在多处命中且该行未折行时，仅测量一次以提升大文本多命中性能。
    const nextHit = hits[i + 1];
    if (nextHit) {
      const nextNewline = outputText.indexOf('\n', hit.index);
      const lineEnd = nextNewline === -1 ? outputText.length : nextNewline;
      if (nextHit.index < lineEnd && lineEnd > 0) {
        const lineStart = hit.index > 0 ? outputText.lastIndexOf('\n', hit.index - 1) + 1 : 0;
        const startRect = singleCharRect(lineStart);
        const endRect = singleCharRect(Math.max(lineStart, lineEnd - 1));
        if (
          startRect.height > 0 &&
          endRect.height > 0 &&
          Math.abs(startRect.top - endRect.top) < 4
        ) {
          raw.push({ top: startRect.top - gutterTop, height: startRect.height });
          cachedSingleLineEnd = lineEnd;
          continue;
        }
      }
    }

    const hitLen = hit.replaced.length;
    setCharRange(hit.index, hit.index + Math.max(1, hitLen));
    const rects = range.getClientRects();
    for (let r = 0; r < rects.length; r++) {
      const rect = rects[r]!;
      if (rect.height > 0) {
        raw.push({ top: rect.top - gutterTop, height: rect.height });
      }
    }
  }

  return mergeLineRects(raw);
}

/** 实时跟踪工作台脱敏结果区的脱敏行位置标记，响应文本编辑、撤销恢复及容器尺寸/换行变化。 */
export function useRedactionGutter(
  outputTextRef: RefObject<HTMLElement | null>,
  gutterRef: RefObject<HTMLElement | null>,
  outputText: string,
  hits: readonly Hit[] | undefined,
  revision: number,
  enabled: boolean,
): GutterMarker[] {
  const [markers, setMarkers] = useState<GutterMarker[]>([]);

  useLayoutEffect(() => {
    const outputEl = outputTextRef.current;
    const gutterEl = gutterRef.current;
    if (!enabled || !outputEl || !gutterEl || !hits?.length) {
      setMarkers((prev) => (prev.length ? [] : prev));
      return;
    }

    let frame = 0;
    const update = () => {
      frame = 0;
      const next = measureRedactionMarkers(outputEl, gutterEl, outputText, hits);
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
  }, [outputTextRef, gutterRef, outputText, hits, revision, enabled]);

  return markers;
}
