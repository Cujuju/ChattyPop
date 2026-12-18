// A typed message tried against a draft rule's Message text matches, combined any or all as the rule combines them.
import { prepareText, type TextMatch } from '@cujuju/solidjs-pattern-workshop/engine';
import type { RuleSpec } from '@shared/rules';
import { textMarks } from '@shared/textMarks';

export interface SampleResult {
  /** [start, end) spans of the message the matching patterns found. */
  marks: [number, number][];
  summary: string;
}

/** The verdict on `text`; matches other than Message text, and filters, need a real message, so the archive check covers them. */
export function trySample(spec: RuleSpec, text: string, now = Date.now()): SampleResult {
  const texts = spec.match.filter((p) => p.type === 'text');
  if (!texts.length) return { marks: [], summary: 'Add a Message text match to try a message.' };
  let tried;
  try {
    tried = texts.map((p) => {
      const prepared = prepareText(p.config as TextMatch);
      return { prepared, hit: !prepared.check(text, now).reason };
    });
  } catch {
    return { marks: [], summary: 'Fix the pattern to try a message.' };
  }
  const hits = tried.filter((t) => t.hit);
  const marks = textMarks(
    hits.map((t) => t.prepared.re),
    text,
  );
  const untried = spec.match.length > texts.length || spec.narrow.length > 0;
  const holds = spec.matchAll ? hits.length === tried.length : hits.length > 0;
  if (!holds) {
    const othersMayHold = !spec.matchAll && spec.match.length > texts.length;
    return { marks, summary: othersMayHold ? 'No Message text match. Check the archive to test the other matches.' : 'No match.' };
  }
  const verdict = hits.some((t) => t.prepared.intent) ? 'Matches; Jev checks the meaning when the rule runs.' : 'Matches.';
  return { marks, summary: untried ? `${verdict} Check the archive to test the other conditions too.` : verdict };
}
