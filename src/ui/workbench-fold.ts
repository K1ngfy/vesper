import type { TextEdit } from './sync-scroll';
import { mapTextOffset } from './sync-scroll';

export interface OutputLine {
  index: number;
  start: number;
  end: number;
}

export interface FoldRange {
  start: number;
  end: number;
}

export interface FoldGroup {
  startLine: number;
  endLine: number;
  outputStart: number;
  outputEnd: number;
  displayStart: number;
}

export type FoldBlock = { type: 'group'; group: FoldGroup } | { type: 'gap'; hiddenLines: number };

export interface FoldPlan {
  blocks: FoldBlock[];
  groups: FoldGroup[];
  totalLines: number;
  changedLineCount: number;
  hiddenLineCount: number;
  hasFoldableLines: boolean;
  mapOutputToDisplay: (offset: number) => number;
  buildFoldedEdits: (fullEdits: readonly TextEdit[]) => TextEdit[];
}

/** 按换行符切分逻辑行，记录每行（不含换行符）在文本中的偏移范围。 */
export function splitOutputLines(text: string): OutputLine[] {
  const lines: OutputLine[] = [];
  let start = 0;
  let index = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines.push({ index, start, end: i });
      index++;
      start = i + 1;
    }
  }
  lines.push({ index, start, end: text.length });
  return lines;
}

/**
 * 基于已发生脱敏/撤销/还原的区间，生成工作台折叠展示计划及双栏滚动偏移映射。
 * 连续的变更行合并为一个展示分组，未变更行折叠为可点击展开的占位间隔。
 */
export function buildFoldPlan(output: string, changedRanges: readonly FoldRange[]): FoldPlan {
  const lines = splitOutputLines(output);
  const totalLines = lines.length;
  const identityPlan = (changedCount = 0): FoldPlan => {
    const group: FoldGroup = {
      startLine: 0,
      endLine: Math.max(0, totalLines - 1),
      outputStart: 0,
      outputEnd: output.length,
      displayStart: 0,
    };
    return {
      blocks: output.length > 0 ? [{ type: 'group', group }] : [],
      groups: output.length > 0 ? [group] : [],
      totalLines,
      changedLineCount: changedCount,
      hiddenLineCount: totalLines - changedCount,
      hasFoldableLines: false,
      mapOutputToDisplay: (offset) => offset,
      buildFoldedEdits: (fullEdits) => fullEdits.slice(),
    };
  };

  if (!output || !changedRanges.length) return identityPlan(0);

  const sortedRanges = changedRanges
    .map((r) => {
      const start = Math.max(0, Math.min(r.start, output.length));
      const end = Math.max(start + 1, Math.min(r.end, output.length + 1));
      return { start, end };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const changed = new Uint8Array(totalLines);
  let rangeIndex = 0;
  let activeRangeEnd = -1;
  for (let i = 0; i < totalLines; i++) {
    const line = lines[i]!;
    while (rangeIndex < sortedRanges.length && sortedRanges[rangeIndex]!.end <= line.start) {
      activeRangeEnd = Math.max(activeRangeEnd, sortedRanges[rangeIndex]!.end);
      rangeIndex++;
    }
    if (activeRangeEnd > line.start) {
      changed[i] = 1;
      continue;
    }
    while (rangeIndex < sortedRanges.length && sortedRanges[rangeIndex]!.start <= line.end) {
      activeRangeEnd = Math.max(activeRangeEnd, sortedRanges[rangeIndex]!.end);
      changed[i] = 1;
      if (sortedRanges[rangeIndex]!.end > line.end) break;
      rangeIndex++;
    }
  }

  let changedLineCount = 0;
  for (let i = 0; i < totalLines; i++) {
    if (changed[i]) changedLineCount++;
  }
  const hiddenLineCount = totalLines - changedLineCount;
  if (changedLineCount === 0 || hiddenLineCount === 0) return identityPlan(changedLineCount);

  const groups: FoldGroup[] = [];
  const blocks: FoldBlock[] = [];
  let displayCursor = 0;
  let cursorLine = 0;

  while (cursorLine < totalLines) {
    if (!changed[cursorLine]) {
      const gapStart = cursorLine;
      while (cursorLine < totalLines && !changed[cursorLine]) cursorLine++;
      blocks.push({ type: 'gap', hiddenLines: cursorLine - gapStart });
      continue;
    }
    const startLine = cursorLine;
    while (cursorLine + 1 < totalLines && changed[cursorLine + 1]) cursorLine++;
    const endLine = cursorLine;
    const outputStart = lines[startLine]!.start;
    const outputEnd = lines[endLine]!.end;
    const group: FoldGroup = {
      startLine,
      endLine,
      outputStart,
      outputEnd,
      displayStart: displayCursor,
    };
    groups.push(group);
    blocks.push({ type: 'group', group });
    displayCursor += outputEnd - outputStart;
    cursorLine++;
  }

  const mapOutputToDisplay = (offset: number): number => {
    let lo = 0;
    let hi = groups.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (groups[mid]!.outputStart <= offset) lo = mid + 1;
      else hi = mid;
    }
    const group = groups[lo - 1];
    if (!group) return 0;
    if (offset <= group.outputEnd) return group.displayStart + (offset - group.outputStart);
    return group.displayStart + (group.outputEnd - group.outputStart);
  };

  const buildFoldedEdits = (fullEdits: readonly TextEdit[]): TextEdit[] => {
    const foldedEdits: TextEdit[] = [];
    const pushGap = (outStart: number, outEnd: number, targetOffset: number) => {
      if (outEnd <= outStart) return;
      const srcStart = mapTextOffset(outStart, fullEdits as TextEdit[], true);
      const srcEnd = mapTextOffset(outEnd, fullEdits as TextEdit[], true);
      foldedEdits.push({
        source: srcStart,
        sourceLength: Math.max(0, srcEnd - srcStart),
        target: targetOffset,
        targetLength: 0,
      });
    };

    const first = groups[0]!;
    pushGap(0, first.outputStart, 0);

    let editIndex = 0;
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!;
      while (editIndex < fullEdits.length && fullEdits[editIndex]!.target < group.outputStart) {
        editIndex++;
      }
      while (editIndex < fullEdits.length && fullEdits[editIndex]!.target <= group.outputEnd) {
        const edit = fullEdits[editIndex]!;
        if (edit.target === group.outputEnd && edit.targetLength > 0) break;
        foldedEdits.push({
          source: edit.source,
          sourceLength: edit.sourceLength,
          target: group.displayStart + (edit.target - group.outputStart),
          targetLength: edit.targetLength,
        });
        editIndex++;
      }
      const next = groups[g + 1];
      if (next) {
        pushGap(group.outputEnd, next.outputStart, next.displayStart);
      }
    }

    const last = groups.at(-1)!;
    pushGap(last.outputEnd, output.length, displayCursor);

    foldedEdits.sort(
      (a, b) => a.source - b.source || a.target - b.target || a.targetLength - b.targetLength,
    );
    return foldedEdits;
  };

  return {
    blocks,
    groups,
    totalLines,
    changedLineCount,
    hiddenLineCount,
    hasFoldableLines: true,
    mapOutputToDisplay,
    buildFoldedEdits,
  };
}
