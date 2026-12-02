import { describe, expect, it } from 'vitest';
import { mapTextOffset, type TextEdit } from '../src/ui/sync-scroll';
import { buildFoldPlan, splitOutputLines } from '../src/ui/workbench-fold';

describe('workbench fold plan', () => {
  it('splits lines accurately including trailing newline', () => {
    expect(splitOutputLines('a\nbc\n')).toEqual([
      { index: 0, start: 0, end: 1 },
      { index: 1, start: 2, end: 4 },
      { index: 2, start: 5, end: 5 },
    ]);
  });

  it('disables folding when no lines are changed or all lines are changed', () => {
    const text = 'line0\nline1';
    const none = buildFoldPlan(text, []);
    expect(none.hasFoldableLines).toBe(false);
    expect(none.changedLineCount).toBe(0);

    const all = buildFoldPlan(text, [
      { start: 0, end: 5 },
      { start: 6, end: 11 },
    ]);
    expect(all.hasFoldableLines).toBe(false);
    expect(all.changedLineCount).toBe(2);
    expect(all.hiddenLineCount).toBe(0);
  });

  it('folds leading, inner, and trailing unchanged lines into contiguous groups and gaps', () => {
    const lines = [
      'L0 plain',
      'L1 [EMAIL_1]',
      'L2 [PHONE_1]',
      'L3 plain',
      'L4 plain',
      'L5 [IP_1]',
      'L6 plain',
    ];
    const output = lines.join('\n');
    const ranges = [
      { start: output.indexOf('[EMAIL_1]'), end: output.indexOf('[EMAIL_1]') + 9 },
      { start: output.indexOf('[PHONE_1]'), end: output.indexOf('[PHONE_1]') + 9 },
      { start: output.indexOf('[IP_1]'), end: output.indexOf('[IP_1]') + 6 },
    ];
    const plan = buildFoldPlan(output, ranges);

    expect(plan.hasFoldableLines).toBe(true);
    expect(plan.totalLines).toBe(7);
    expect(plan.changedLineCount).toBe(3);
    expect(plan.hiddenLineCount).toBe(4);
    expect(plan.blocks).toEqual([
      { type: 'gap', hiddenLines: 1 },
      {
        type: 'group',
        group: {
          startLine: 1,
          endLine: 2,
          outputStart: 9,
          outputEnd: 34,
          displayStart: 0,
        },
      },
      { type: 'gap', hiddenLines: 2 },
      {
        type: 'group',
        group: {
          startLine: 5,
          endLine: 5,
          outputStart: 53,
          outputEnd: 62,
          displayStart: 25,
        },
      },
      { type: 'gap', hiddenLines: 1 },
    ]);

    const ipOffset = output.indexOf('[IP_1]');
    expect(plan.mapOutputToDisplay(ipOffset)).toBe(25 + (ipOffset - 53));
  });

  it('keeps multi-line matches inside a single group without splitting', () => {
    const output = 'header\n-----BEGIN KEY-----\nabc\n-----END KEY-----\nfooter';
    const start = output.indexOf('-----BEGIN KEY-----');
    const end = output.indexOf('-----END KEY-----') + '-----END KEY-----'.length;
    const plan = buildFoldPlan(output, [{ start, end }]);

    expect(plan.hasFoldableLines).toBe(true);
    expect(plan.changedLineCount).toBe(3);
    expect(plan.hiddenLineCount).toBe(2);
    expect(plan.groups).toHaveLength(1);
    expect(output.slice(plan.groups[0]!.outputStart, plan.groups[0]!.outputEnd)).toBe(
      '-----BEGIN KEY-----\nabc\n-----END KEY-----',
    );
  });

  it('builds bidirectional folded scroll edits matching source and display offsets', () => {
    const source = [
      'intro line unchanged',
      'email: alice@example.com end',
      'middle unchanged A',
      'middle unchanged B',
      'ip: 10.20.30.40',
      'trailing unchanged',
    ].join('\n');
    const output = source
      .replace('alice@example.com', '[EMAIL_1]')
      .replace('10.20.30.40', '[IP_1]');

    const emailSrc = source.indexOf('alice@example.com');
    const emailOut = output.indexOf('[EMAIL_1]');
    const ipSrc = source.indexOf('10.20.30.40');
    const ipOut = output.indexOf('[IP_1]');

    const fullEdits: TextEdit[] = [
      { source: emailSrc, target: emailOut, sourceLength: 17, targetLength: 9 },
      { source: ipSrc, target: ipOut, sourceLength: 11, targetLength: 6 },
    ];

    const plan = buildFoldPlan(output, [
      { start: emailOut, end: emailOut + 9 },
      { start: ipOut, end: ipOut + 6 },
    ]);
    const foldedEdits = plan.buildFoldedEdits(fullEdits);

    // Group 0 starts at "email: [EMAIL_1] end" (display 0), Group 1 starts at "ip: [IP_1]" (display 20).
    expect(mapTextOffset(source.indexOf('email:'), foldedEdits)).toBe(0);
    expect(mapTextOffset(emailSrc, foldedEdits)).toBe(plan.mapOutputToDisplay(emailOut));
    expect(mapTextOffset(plan.mapOutputToDisplay(emailOut), foldedEdits, true)).toBe(emailSrc);

    expect(mapTextOffset(source.indexOf('ip:'), foldedEdits)).toBe(plan.groups[1]!.displayStart);
    expect(mapTextOffset(ipSrc, foldedEdits)).toBe(plan.mapOutputToDisplay(ipOut));
    expect(mapTextOffset(plan.mapOutputToDisplay(ipOut), foldedEdits, true)).toBe(ipSrc);
  });
});
