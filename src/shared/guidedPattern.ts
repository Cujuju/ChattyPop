import { catalog, links, type Kind, type Link } from './patternCatalog';

const assertions = { after: '?<=', notAfter: '?<!', before: '?=', notBefore: '?!' };

export interface Block {
  text: string;
  gap: string;
  kind: Kind;
  words: string[];
  inner?: Block[];
  link?: Link;
  distance?: number;
  value?: string;
  min?: number;
  max?: number;
  size?: number;
  sizeMax?: number;
  repeat?: 'once' | 'optional' | 'many';
  from?: number;
  to?: number;
  lazy?: boolean;
  edge?: boolean;
  context?: keyof typeof assertions;
  guard?: string;
  cap?: string;
  anon?: boolean;
  ref?: string;
}

export interface Workshop {
  parts: Block[];
  scope: 'any' | 'start' | 'end' | 'full';
  whole: boolean;
  require: string;
  exclude: string;
  other: string;
  combine: 'any' | 'all';
  flags: string;
  manual?: { body: string; flags: string };
  template: string;
  filter: 'off' | 'below' | 'above' | 'date' | 'fuzzy' | 'meaning';
  field: string;
  amount: number;
  days: number;
  term: string;
  distance: number;
  intent: string;
}

export const block = (text: string, kind: Kind = 'fixed', gap = '', words = [text]): Block => ({ text, kind, gap, words });

export function workshop(parts: Block[] = []): Workshop {
  return {
    parts,
    scope: 'any',
    whole: false,
    require: '',
    exclude: '',
    other: '',
    combine: 'all',
    flags: 'iu',
    template: '',
    filter: 'off',
    field: '',
    amount: 150,
    days: 7,
    term: 'restock',
    distance: 1,
    intent: 'Restock news',
  };
}

export const connection = (p: Block): Link => p.link ?? (p.gap ? 'space' : 'none');
export const flatten = (parts: Block[]): Block[] => parts.flatMap((p) => [p, ...(p.kind === 'group' ? flatten(p.inner!) : [])]);
export const named = (parts: Block[]) => flatten(parts).flatMap((p) => (p.cap ? [p.cap] : []));
export const textOf = (parts: Block[]) => parts.map((p) => p.gap + p.text).join('');
const literal = (s: string) => s.replace(/[.*+?^$()|[\]{}\\\/]/g, '\\$&').replace(/\s+/g, '\\s+');
const wc = '[\\p{L}\\p{N}]';
const left = '(?<!' + wc + ')';
const right = '(?!' + wc + ')';

// Bound generated ranges and reject incomplete number inputs before interpolating them.
export const maxLength = 1000;
export const maxRepeat = 20;
const count = (value: number, max: number, min = 1) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error('Choose a whole number from ' + min + ' to ' + max + '.');
  return value;
};

export function gapSource(p: Block): string {
  const link = connection(p);
  return link === 'near' ? '(?:\\s+\\S+){0,' + count(p.distance ?? 3, maxRepeat, 0) + '}\\s+' : links[link][1];
}

function core(p: Block): string {
  const value = literal(p.value ?? p.text);
  switch (p.kind) {
    case 'fixed':
      return literal(p.text);
    case 'group':
      return sequence(p.inner!);
    case 'list':
    case 'except': {
      if (!p.words.length || p.words.some((w) => !w.trim())) throw new Error('Add a word or phrase to the list.');
      const set = p.words
        .toSorted((a, b) => b.length - a.length)
        .map(literal)
        .join('|');
      return p.kind === 'except' ? left + '(?!(?:' + set + ')' + right + ')' + wc + '+' : p.words.length === 1 ? set : '(?:' + set + ')';
    }
    case 'number': {
      const min = count(p.size ?? 1, maxLength);
      const range =
        p.sizeMax === undefined ? (p.size === undefined ? '+' : '{' + min + '}') : '{' + min + ',' + count(p.sizeMax, maxLength, min) + '}';
      return '(?<!\\d)\\d' + range + '(?!\\d)';
    }
    case 'starts':
      return left + value + wc + '*';
    case 'ends':
      return left + wc + '*' + value + right;
    case 'contains':
      return left + wc + '*' + value + wc + '*' + right;
    case 'letters':
      return left + '\\p{L}{' + count(p.min ?? 3, maxLength) + ',' + count(p.max ?? 8, maxLength, p.min ?? 3) + '}' + right;
    case 'chars':
      return '(?-i:[' + (p.value ?? 'a-zA-Z0-9-').replace(/[\\\]^]/g, '\\$&') + ']+' + (p.lazy ? '?' : '') + ')';
    case 'reuse':
      return '\\k<' + p.ref + '>';
    default:
      return catalog[p.kind].source + (p.lazy && ['word', 'words', 'multi', 'unicode'].includes(p.kind) ? '?' : '');
  }
}

export function blockSource(p: Block): string {
  let body = core(p);
  if (p.repeat === 'many') {
    const min = count(p.from ?? 2, maxRepeat);
    body = '(?:' + body + '){' + min + ',' + count(p.to ?? 5, maxRepeat, min) + '}' + (p.lazy ? '?' : '');
  }
  if (p.edge) body = left + body + right;
  if (p.context) {
    if (!p.guard) throw new Error('Enter text for the lookaround.');
    const look = '(' + assertions[p.context] + literal(p.guard) + ')';
    body = p.context === 'after' || p.context === 'notAfter' ? look + body : body + look;
  }
  return p.cap ? '(?<' + p.cap + '>' + body + ')' : p.anon ? '(' + body + ')' : body;
}

// Only the highlighter adds marker groups. They never change saved capture numbers.
function sequence(parts: Block[], paint = false): string {
  const wrap = (piece: string, i: number) => (paint ? '(?<cpBlock' + i + '>' + piece + ')' : piece);
  const firstRequired = parts.findIndex((p) => p.repeat !== 'optional');
  if (firstRequired < 0) throw new Error('Keep at least one required block.');
  let result = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!,
      next = parts[i + 1];
    const gap = i > firstRequired ? gapSource(p) : '';
    const piece = blockSource(p);
    if (next && connection(next) === 'either') {
      if (
        p.repeat === 'optional' ||
        next.repeat === 'optional' ||
        flatten([p, next]).some((x) => x.cap || x.anon || x.kind === 'reuse') ||
        (parts[i + 2] && connection(parts[i + 2]!) === 'either')
      )
        throw new Error('Either order needs two required blocks without captures or overlapping pairs.');
      const other = blockSource(next);
      result += gap + wrap('(?:' + piece + '\\s+' + other + '|' + other + '\\s+' + piece + ')', i++);
    } else if (p.repeat === 'optional') {
      result += '(?:' + gap + wrap(piece, i) + (i < firstRequired ? gapSource(next!) : '') + ')?';
    } else result += gap + wrap(piece, i);
  }
  return result;
}

const terms = (s: string) =>
  s
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
function validateParts(parts: Block[], names = new Set<string>(), repeated = false) {
  for (const p of parts) {
    if (!Object.hasOwn(catalog, p.kind) || !p.text.trim() || !Object.hasOwn(links, connection(p)))
      throw new Error('Choose a valid block and connection.');
    if (['starts', 'ends', 'contains', 'chars'].includes(p.kind) && p.value === '') throw new Error('Enter text for the block.');
    if (p.kind === 'reuse' && (!p.ref || !names.has(p.ref))) throw new Error('Choose a previously named capture.');
    if (p.cap && (!/^[a-zA-Z_]\w*$/.test(p.cap) || /^(match|cpBlock\d+)$/.test(p.cap) || names.has(p.cap)))
      throw new Error('Use a unique capture name starting with a letter or underscore. “match” is reserved.');
    if (p.repeat === 'many' && repeated) throw new Error('Avoid repeated ranges inside another repeated group.');
    if (p.kind === 'group') validateParts(p.inner!, names, repeated || p.repeat === 'many');
    if (p.cap) names.add(p.cap);
  }
}

export function guidedSource(s: Workshop, paint = false): string {
  if (!['any', 'end', 'start', 'full'].includes(s.scope) || !['all', 'any'].includes(s.combine) || !['iu', 'u'].includes(s.flags))
    throw new Error('Choose valid message and matching options.');
  if (!s.parts.length) throw new Error('Enter an example message.');
  validateParts(s.parts);
  let body = sequence(s.parts, paint);
  const extra = s.other
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);
  // Anchor the assertion to the entire message, leaving the matched span (and {match}) intact.
  const guard = (t: string, neg = false) => '(?<=' + (neg ? '(?!' : '(?=') + '[\\s\\S]*?(?:' + t + '))^[\\s\\S]*)';
  let guards = '';
  if (extra.length) {
    if (s.combine === 'any') body = '(?:' + [body, ...extra].join('|') + ')';
    else guards += extra.map((t) => guard(t)).join('');
  }
  guards +=
    terms(s.require)
      .map((t) => guard(literal(t)))
      .join('') +
    terms(s.exclude)
      .map((t) => guard(literal(t), true))
      .join('');
  if (s.whole) body = left + body + right;
  return (['start', 'full'].includes(s.scope) ? '^' : '') + body + guards + (['end', 'full'].includes(s.scope) ? '$' : '');
}

export function workshopRegex(s: Workshop): RegExp {
  const { body, flags } = s.manual ?? { body: guidedSource(s), flags: s.flags };
  if (!body) throw new Error('Enter a regular expression.');
  if (/[gy]/.test(flags)) throw new Error('Message matching does not use global or sticky flags.');
  const re = new RegExp(body, flags);
  if (!s.manual && re.test('')) throw new Error('Require some text so the pattern cannot match an empty message.');
  return re;
}
