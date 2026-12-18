// Spans of a text that several patterns match, for marking it once in the rule editor's checks.
import { matchRanges } from '@cujuju/solidjs-pattern-workshop/engine';

/** Spans each pattern marks at most; bounds a pattern that matches every character. */
const MAX_MARKS_PER_PATTERN = 50;

/** [start, end) spans any of `patterns` matches in `text`, sorted, with overlaps joined. */
export function textMarks(patterns: readonly RegExp[], text: string): [number, number][] {
  const spans = patterns.flatMap((re) => matchRanges(re, text, MAX_MARKS_PER_PATTERN)).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of spans) {
    const last = out.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}
