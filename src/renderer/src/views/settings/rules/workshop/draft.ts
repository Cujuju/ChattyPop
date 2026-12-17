import { createMemo, createSignal } from 'solid-js';
import { batchWrites } from '@plugin-sdk/renderer/containment';
import { guidedSource, textOf, workshop, workshopRegex, type Block, type Workshop } from '@shared/guidedPattern';
import { prepareText } from '@shared/patternMatch';
import { compileKeywordPattern, type TextMatch } from '@shared/keywordPattern';
import { errorText } from '@/ui/format';
import { reorder, replaceText } from './editing';
import { preset, suggestions, type Panel, type Example } from './examples';

const undoLimit = 50;
type Draft = {
  pattern: Workshop;
  previous?: Workshop['manual'];
  selected: number;
  panel: Panel;
  examples?: Example[];
  customExamples?: boolean;
  demo?: number;
  message: string;
};

function start(value: TextMatch, manual: boolean): Draft {
  const s = value.workshop ? { ...value.workshop } : workshop();
  if (!value.workshop && value.pattern.trim()) {
    if (manual || value.spec || value.pattern.startsWith('/')) {
      let re: RegExp;
      try {
        re = compileKeywordPattern(value.pattern);
      } catch {
        return { pattern: { ...s, manual: { body: value.pattern, flags: 'iu' } }, message: '', selected: 0, panel: 'block' };
      }
      s.manual = { body: re.source, flags: re.flags };
    } else {
      const words = value.pattern
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (words.length) s.parts = [{ kind: 'list', text: words[0]!, words, gap: '' }];
      s.whole = true;
    }
  }
  const previous = s.manual;
  if (!manual) delete s.manual;
  if (!manual && !s.parts.length && !s.manual) return { ...preset(0), previous, demo: 0, message: 'please tell me more' };
  if (manual && !s.manual) s.manual = { body: s.parts.length ? guidedSource(s) : '', flags: s.flags };
  return {
    pattern: s,
    previous,
    selected: Math.max(
      0,
      s.parts.findIndex((p) => p.kind !== 'fixed'),
    ),
    panel: 'block',
    message: textOf(s.parts),
  };
}

export function createWorkshopDraft(value: TextMatch, manual: boolean) {
  const original = start(value, manual);
  const [draft, setDraft] = createSignal(original);
  const [history, setHistory] = createSignal<Draft[]>([]);
  const [panel, setPanel] = createSignal<Panel>('block');
  const [hover, point] = createSignal(-1);
  const [selection, setSelection] = createSignal<[number, number]>([0, 0]);
  const [full, setFull] = createSignal(false);
  const [notice, setNotice] = createSignal('');
  const s = () => draft().pattern;
  const index = () => draft().selected;
  const examples = createMemo(() => draft().examples ?? suggestions(s().parts));
  let savedManual = original.previous;
  const result = createMemo(() => {
    try {
      const re = workshopRegex(s());
      const value = { pattern: re.toString(), spec: null, workshop: s() };
      try {
        return { re, value, prepared: prepareText(value), error: '' };
      } catch (e) {
        return { re, error: errorText(e) };
      }
    } catch (e) {
      return { error: errorText(e) };
    }
  });
  const save = (next: Draft) =>
    batchWrites(() => {
      setHistory((h) => [...h.slice(1 - undoLimit), { ...draft(), panel: panel() }]);
      setDraft(next);
      setNotice('');
      point(-1);
    });
  const change = (patch: Partial<Workshop>) => {
    const pattern = { ...s(), ...patch };
    save({ ...draft(), pattern, previous: savedManual, message: patch.parts ? textOf(pattern.parts) : draft().message });
  };
  const select = (i: number) => setDraft((d) => ({ ...d, selected: i }));
  const patch = (v: Partial<Block>) => change({ parts: s().parts.with(index(), { ...s().parts[index()]!, ...v }) });
  const replace = (parts: Block[], selected: number) =>
    batchWrites(() => {
      change({ parts });
      select(selected);
      setPanel('block');
      setSelection([0, 0]);
    });
  const move = (from: number, to: number) => replace(reorder(s().parts, from, to), to);
  const setMode = (mode: 'guided' | 'manual') => {
    if ((mode === 'manual') === !!s().manual) return;
    if (s().manual) savedManual = s().manual;
    change({ manual: mode === 'guided' ? undefined : (savedManual ?? { body: result().re?.source ?? '', flags: s().flags }) });
    setPanel('block');
  };
  const load = (n: number) => {
    const demo = preset(n);
    save({ ...demo, demo: n, message: textOf(demo.pattern.parts) });
    setPanel(demo.panel);
    setSelection([0, 0]);
    savedManual = undefined;
  };
  const update = (message: string) => {
    const parts = replaceText(s().parts, message);
    const editingPreset = draft().demo !== undefined && !parts.some((b) => b.cap || b.kind !== 'fixed');
    const source = editingPreset ? workshop() : s();
    save({
      message,
      pattern: { ...source, parts },
      ...(draft().customExamples ? { customExamples: true, examples: draft().examples } : {}),
      selected: Math.max(
        0,
        parts.findIndex((b) => b.kind !== 'fixed'),
      ),
      panel: 'block',
    });
    setPanel('block');
    setSelection([0, 0]);
  };
  const restore = (d: Draft) => {
    savedManual = d.previous;
    setDraft(d);
    setPanel(d.panel);
    setSelection([0, 0]);
    setNotice('');
    point(-1);
  };

  const undo = () => {
    restore(history().at(-1)!);
    setHistory((h) => h.slice(0, -1));
  };
  const reset = () => {
    save(original);
    restore(original);
    savedManual = original.previous;
  };
  return {
    draft,
    history,
    panel,
    setPanel,
    hover,
    point,
    selection,
    setSelection,
    full,
    setFull,
    notice,
    setNotice,
    s,
    index,
    examples,
    result,
    save,
    change,
    select,
    patch,
    replace,
    move,
    setMode,
    load,
    update,
    reset,
    undo,
  };
}
