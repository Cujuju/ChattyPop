import { block, textOf, workshop, type Workshop, type Block } from '@shared/guidedPattern';
import { localDay as today } from '@shared/patternMatch';
import type { Kind } from '@shared/patternCatalog';
export type Panel = 'block' | 'links' | 'message' | 'captures' | 'filters';
export type Example = [text: string, expected: boolean];
export const templates = ['Word choices', 'Restock alert', 'Discord invite', 'Nearby words', 'Repeated text', 'Upcoming date'];
const P = (t: string, k: Kind = 'fixed', gap = ' ', props: Partial<Block> = {}) => ({ ...block(t, k, gap), ...props });
export function preset(n: number) {
  let panel: Panel = 'block';
  const s: Workshop = workshop([P('please tell', 'fixed', ''), block('me', 'list', ' ', ['me', 'us']), P('more')]);
  let examples: Example[] = [
    ['please tell me more', true],
    ['please tell us more', true],
    ['please tell them more', false],
  ];
  if (n === 1) {
    s.parts = [
      P('Orbit 65', 'fixed', '', { cap: 'product' }),
      P('restock'),
      P('$129.99', 'price', ' ', { cap: 'price' }),
      P('keys.shop', 'domain', ' ', { cap: 'website' }),
    ];
    Object.assign(s, {
      filter: 'below',
      amount: 150,
      field: 'price',
      template: '{product} is back at {price}. Shop at {website}.',
      exclude: 'sold out',
    });
    examples = [
      ['Orbit 65 restock $129.99 keys.shop', true],
      ['Orbit 65 restock $189 keys.shop', false],
      ['Orbit 65 restock $95 keys.shop sold out', false],
    ];
    panel = 'captures';
  }
  if (n === 2) {
    s.parts = [P('Join', 'fixed', ''), P('discord.gg/orbit', 'invite', ' ', { cap: 'invite' })];
    examples = [
      ['Join discord.gg/orbit', true],
      ['Join https://discord.com/invite/abc', true],
      ['Join example.com', false],
    ];
    s.template = 'New invitation · {invite}';
  }
  if (n === 3) {
    s.parts = [P('Orbit', 'fixed', ''), P('restock', 'fixed', ' ', { link: 'near', distance: 3 })];
    s.whole = true;
    examples = [
      ['Orbit restock', true],
      ['Orbit 65 has a restock', true],
      ['Orbit might have a new restock', false],
    ];
    panel = 'links';
  }
  if (n === 4) {
    s.parts = [P('hello', 'word', '', { cap: 'word' }), P('hello', 'reuse', ' ', { ref: 'word' })];
    s.whole = true;
    s.template = 'Repeated word · {word}';
    examples = [
      ['hello hello', true],
      ['the the', true],
      ['hello there', false],
    ];
  }
  if (n === 5) {
    s.parts = [P('Launch', 'fixed', ''), P(today(3), 'date', ' ', { cap: 'date' })];
    examples = [
      ['Launch ' + today(3), true],
      ['Launch ' + today(11), false],
      ['Launch ' + today(-1), false],
    ];
    Object.assign(s, { filter: 'date', field: 'date', template: 'Launch scheduled for {date}' });
    panel = 'filters';
  }
  return { pattern: s, examples, panel, selected: n === 1 ? 2 : 1 };
}

const maxSuggestions = 5;
export function suggestions(parts: Block[]): Example[] {
  if (!parts.length) return [];
  const examples: Example[] = [[textOf(parts), true]];
  for (const [i, p] of parts.entries()) {
    if (p.kind !== 'list') continue;
    for (const w of p.words) {
      if (w === p.text) continue;
      examples.push([parts.map((x, j) => x.gap + (i === j ? w : x.text)).join(''), true]);
      if (examples.length >= maxSuggestions) return examples;
    }
  }
  return examples;
}
