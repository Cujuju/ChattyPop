import { block, textOf, type Block } from '@shared/guidedPattern';
import { catalog, type Kind } from '@shared/patternCatalog';

export function spans(parts: Block[]) {
  let cursor = 0;
  return parts.map((p, i) => {
    const a = cursor + p.gap.length;
    cursor = a + p.text.length;
    return { a, b: cursor, p, i };
  });
}

function fragment(text: string, start: number, end: number, kind: Kind = 'fixed'): Block[] {
  const segment = text.slice(start, end);
  const raw = segment.trim();
  return raw ? [block(raw, kind, segment.slice(0, segment.indexOf(raw)))] : [];
}

function sliceParts(parts: Block[], a: number, b: number) {
  const text = textOf(parts),
    out: Block[] = [];
  let cursor = a;
  for (const r of spans(parts)) {
    const lo = Math.max(a, r.a),
      hi = Math.min(b, r.b);
    if (lo >= hi) continue;
    const frag = text.slice(lo, hi),
      raw = frag.trim();
    if (!raw) continue;
    const start = lo + frag.indexOf(raw);
    const orig = r.a === lo && r.b === hi ? r.p : block(raw);
    out.push({ ...orig, gap: text.slice(cursor, start) });
    cursor = start + raw.length;
  }
  return out;
}

export function makeChoice(parts: Block[], a: number, b: number) {
  const text = textOf(parts);
  while (a < b && /\s/.test(text[a]!)) a++;
  while (b > a && /\s/.test(text[b - 1]!)) b--;
  if (a >= b) return;
  const before = sliceParts(parts, 0, a),
    after = sliceParts(parts, b, text.length);
  const old = spans(parts).find((r) => r.a === a && r.b === b)?.p;
  const item = old ? { ...old, kind: 'list' as const } : block(text.slice(a, b), 'list', text.slice(textOf(before).length, a));
  return { parts: [...before, item, ...after], selected: before.length };
}

const plain = (p: Block) => p.kind === 'fixed' && !p.cap && !p.anon && !p.repeat && !p.link && !p.context && !p.edge;

// Keep configured ranges on both sides of the edit. Rebuild only intervening literal text.
export function replaceText(parts: Block[], text: string): Block[] {
  const old = textOf(parts);
  let left = 0,
    right = 0;
  while (left < old.length && old[left] === text[left]) left++;
  while (right < Math.min(old.length, text.length) - left && old[old.length - right - 1] === text[text.length - right - 1]) right++;
  const out: Block[] = [];
  let cursor = 0;
  for (const { a, b, p } of spans(parts)) {
    if (plain(p)) continue;
    const offset = b <= left ? 0 : a >= old.length - right ? text.length - old.length : null;
    if (offset === null) continue;
    const [chunk] = fragment(text, cursor, a + offset);
    if (chunk) {
      out.push(chunk);
      cursor += chunk.gap.length + chunk.text.length;
    }
    out.push({ ...p, gap: text.slice(cursor, a + offset) });
    cursor = b + offset;
  }
  return out.concat(fragment(text, cursor, text.length));
}

export function splitWords(parts: Block[]) {
  return parts.flatMap((p) => (plain(p) ? Array.from((p.gap + p.text).matchAll(/(\s*)(\S+)/g), (m) => block(m[2]!, 'fixed', m[1])) : [p]));
}

const detectable: Kind[] = [
  'mention',
  'role',
  'channel',
  'timestamp',
  'emote',
  'invite',
  'email',
  'url',
  'uuid',
  'date',
  'time12',
  'time24',
  'ip',
  'version',
  'money',
  'percent',
  'thousands',
  'issue',
  'hashtag',
  'emoji',
  'decimal',
  'number',
];
const detector = new RegExp(detectable.map((k) => '(?<' + k + '>' + catalog[k].source + ')').join('|'), 'giu');

export function detect(parts: Block[]) {
  let selected = -1;
  const out: Block[] = [];
  for (const p of parts) {
    if (!plain(p)) {
      out.push(p);
      continue;
    }
    const text = p.gap + p.text;
    let cursor = 0;
    for (const m of text.matchAll(detector)) {
      const [before] = fragment(text, cursor, m.index);
      if (before) {
        out.push(before);
        cursor += before.gap.length + before.text.length;
      }
      const kind = detectable.find((k) => m.groups![k] !== undefined)!;
      if (selected < 0) selected = out.length;
      out.push(block(m[0], kind === 'money' && /^\$\d+(?:\.\d\d)?$/.test(m[0]) ? 'price' : kind, text.slice(cursor, m.index)));
      cursor = m.index + m[0].length;
    }
    out.push(...fragment(text, cursor, text.length));
  }
  return { parts: out, selected };
}

function spacing({ gap, link, distance }: Block) {
  return { gap, link, distance };
}

export function merge(parts: Block[], i: number) {
  const inner = [{ ...parts[i]!, gap: '', link: undefined }, parts[i + 1]!];
  const group = { ...block(textOf(inner), 'group'), inner, ...spacing(parts[i]!) };
  return parts.toSpliced(i, 2, group);
}

export function ungroup(parts: Block[], i: number) {
  const group = parts[i]!,
    [first, ...rest] = group.inner!;
  return parts.toSpliced(i, 1, { ...first!, ...spacing(group) }, ...rest);
}

export function reorder(parts: Block[], from: number, to: number) {
  return parts
    .toSpliced(from, 1)
    .toSpliced(to, 0, parts[from]!)
    .map((p, i) => ({ ...p, ...spacing(parts[i]!) }));
}

export function split(parts: Block[], i: number, at: number) {
  const p = parts[i]!;
  const l = p.text.slice(0, at).trimEnd(),
    r = p.text.slice(at).trimStart();
  if (!l || !r) return;
  return parts.toSpliced(i, 1, { ...block(l), ...spacing(p) }, block(r, 'fixed', p.text.slice(l.length, p.text.length - r.length)));
}
