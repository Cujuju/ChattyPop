// The phone composer's self-check (#52): what counts as its parts disagreeing, and the mark that reports it.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/state/ui', () => ({ inCompanion: true }));
vi.mock('@/state/composer', () => ({ composerFocus: () => 0 }));
vi.mock('@/state/ownMessages', () => ({ editingId: () => null }));
// A variable path keeps the renderer module out of the tests' node type-check.
const effectsPath = '../src/renderer/src/panels/chat/compose/composerEffects.ts';
interface ComposerState { field: string; draft: string; sendShown: boolean; sendDue: boolean; placeholder: boolean; composing: boolean }
const { composerDesync, MARK_NAME_CHARACTERS } = (await import(effectsPath)) as {
  composerDesync(state: ComposerState): { pattern: string; mark: string } | null;
  MARK_NAME_CHARACTERS: number;
};

const TEXT = 'So no change in pricing. Bummer.';
/** A phone composer holding TEXT, every part agreeing. */
const HEALTHY: ComposerState = { field: TEXT, draft: TEXT, sendShown: true, sendDue: true, placeholder: false, composing: false };
const EMPTY: ComposerState = { field: '', draft: '', sendShown: false, sendDue: false, placeholder: true, composing: false };
/** Longer than any draft Discord takes. */
const OVERLONG = 'x'.repeat(100_000);

describe('composerDesync', () => {
  it('finds nothing while the field, the draft, Send and the placeholder agree', () => {
    expect(composerDesync(HEALTHY)).toBeNull();
    expect(composerDesync(EMPTY)).toBeNull();
  });

  it('names Send missing over a draft that has the text', () => {
    expect(composerDesync({ ...HEALTHY, sendShown: false })).toEqual({
      pattern: 'eq=1 send=0 due=1 ph=0 ime=0',
      mark: `cp:composer:desync f=${TEXT.length} d=${TEXT.length} eq=1 send=0 due=1 ph=0 ime=0`,
    });
  });

  it('names text the draft never received, and a composition left open', () => {
    expect(composerDesync({ ...EMPTY, field: TEXT, composing: true })?.mark).toBe(`cp:composer:desync f=${TEXT.length} d=0 eq=0 send=0 due=0 ph=1 ime=1`);
  });

  it('names a placeholder that disagrees with the draft', () => {
    expect(composerDesync({ ...HEALTHY, placeholder: true })?.pattern).toBe('eq=1 send=1 due=1 ph=1 ime=0');
    expect(composerDesync({ ...EMPTY, placeholder: false })?.pattern).toBe('eq=1 send=0 due=0 ph=0 ime=0');
  });

  it('keeps one pattern per kind of disagreement, whatever the lengths', () => {
    expect(composerDesync({ ...HEALTHY, sendShown: false })?.pattern).toBe(composerDesync({ ...HEALTHY, field: 'a', draft: 'a', sendShown: false })?.pattern);
  });

  it('keeps its mark within what the diagnostics path accepts', () => {
    const mark = composerDesync({ field: OVERLONG, draft: `${OVERLONG}y`, sendShown: false, sendDue: true, placeholder: false, composing: true })!.mark;
    expect(mark.length).toBeLessThanOrEqual(MARK_NAME_CHARACTERS);
    expect(mark.startsWith('cp:')).toBe(true);
  });
});
