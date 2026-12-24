import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { applyBuiltinCommand, typedBuiltin } from '@shared/compose';
import type { MentionCandidate } from '@shared/contract';
import type { CustomEmoji } from '@shared/emoji';
import { parseInline } from '../src/renderer/src/ui/mdParse';

vi.mock('solid-js', () => createRequire(import.meta.url)('solid-js/dist/solid.cjs') as Record<string, unknown>);
/** The texts the composer queued. */
const queued = vi.hoisted((): string[] => []);
vi.mock('../src/renderer/src/state/outbox', () => ({ enqueue: (job: { message: { text: string } }) => void queued.push(job.message.text) }));
vi.mock('@/api', () => ({ api: { discord: { typing: async () => undefined } } }));
vi.mock('@/ui/idbStore', () => ({ idbEntries: async () => [], idbSet: () => undefined, onFlush: () => undefined }));
vi.mock('../src/renderer/src/state/chatSettings', () => ({ discordChatSettings: () => ({ convertEmoticons: true }) }));
vi.mock('../src/renderer/src/state/ownMessages', () => ({ selfId: () => null }));
vi.mock('../src/renderer/src/state/reply', () => ({ cancelReply: () => undefined, replyPing: () => true, replyTarget: () => null, restoreReply: () => undefined }));

// A variable path keeps the renderer module (its `@/` imports) out of the node type-check.
const COMPOSER = '../src/renderer/src/state/composer';
const composer = (await import(COMPOSER)) as {
  setDraftText(channelId: string, text: string): void;
  mentionCandidateToken(channelId: string, c: MentionCandidate): string;
  customEmojiToken(channelId: string, e: CustomEmoji): string;
  sendDraft(channelId: string): void;
};

/** The inline tree as plain text, with italics marked by * so a test can see them. */
const flat = (src: string): string =>
  parseInline(src)
    .map((n) => (n.k === 'text' ? n.text : n.k === 'em' ? `*${flat(n.children.map((c) => (c.k === 'text' ? c.text : '')).join(''))}*` : ''))
    .join('');

describe("Discord's built-in commands", () => {
  it('/shrug appends the shrug, with or without a message; the Archive shows it as typed', () => {
    expect(applyBuiltinCommand('/shrug')).toBe('¯\\\\_(ツ)\\_/¯');
    const sent = applyBuiltinCommand('/shrug  no idea ');
    expect(sent).toBe('no idea ¯\\\\_(ツ)\\_/¯');
    expect(flat(sent)).toBe('no idea ¯\\_(ツ)_/¯');
  });

  it('/tableflip and /unflip append their faces, which show as typed; /spoiler hides its message and needs one', () => {
    expect(applyBuiltinCommand('/tableflip')).toBe('(╯°□°)╯︵ ┻━┻');
    const unflip = applyBuiltinCommand('/unflip sorry');
    expect(unflip).toBe('sorry ┬─┬ノ( º _ ºノ)');
    expect(flat(unflip)).toBe(unflip);
    expect(applyBuiltinCommand('/spoiler he wins')).toBe('||he wins||');
    expect(() => applyBuiltinCommand('/spoiler')).toThrow('Type a message after /spoiler.');
  });

  it('/me sends its message in italics and needs one', () => {
    expect(applyBuiltinCommand('/me waves')).toBe('_waves_');
    expect(() => applyBuiltinCommand('/me')).toThrow('Type a message after /me.');
  });

  it('leaves other text alone, including unknown commands and names that only start like one', () => {
    expect(applyBuiltinCommand('hello /shrug')).toBe('hello /shrug');
    expect(applyBuiltinCommand('/meme time')).toBe('/meme time');
    expect(typedBuiltin('/SHRUG ok')?.command.name).toBe('shrug');
  });
});

describe('a built-in command with picked mentions and emoji', () => {
  const CHANNEL = '100000000000000001';
  const bob = { kind: 'user', id: '200000000000000001', name: 'Bob', username: 'bob', avatar: null, names: ['bob', 'Bob'] } satisfies MentionCandidate;
  const mods = { kind: 'role', id: '300000000000000001', name: 'Mods', color: null } satisfies MentionCandidate;
  const wave: CustomEmoji = { id: '400000000000000001', name: 'wave', animated: false };
  /** What the composer queues for a draft written with the picks' tokens. */
  const sent = (write: (user: string, role: string, emoji: string) => string): string => {
    const tokens = [composer.mentionCandidateToken(CHANNEL, bob), composer.mentionCandidateToken(CHANNEL, mods), composer.customEmojiToken(CHANNEL, wave)] as const;
    composer.setDraftText(CHANNEL, write(...tokens));
    composer.sendDraft(CHANNEL);
    return queued.pop()!;
  };

  it('/me pings a person or role picked as its first or last word', () => {
    expect(sent((user) => `/me hugs ${user}`)).toBe(`_hugs <@${bob.id}>_`);
    expect(sent((user) => `/me ${user} is late`)).toBe(`_<@${bob.id}> is late_`);
    expect(sent((_user, role) => `/me thanks ${role}`)).toBe(`_thanks <@&${mods.id}>_`);
  });

  // A guard: these already held.
  it('the other built-ins and plain text keep their picks and emoticons; a name beside `_` stays a longer name', () => {
    expect(sent((user) => `/spoiler ${user}`)).toBe(`||<@${bob.id}>||`);
    expect(sent((user, _role, emoji) => `/me hugs ${user} hard ${emoji}`)).toBe(`_hugs <@${bob.id}> hard <:wave:${wave.id}>_`);
    expect(sent((user) => `hugs ${user} :)`)).toBe(`hugs <@${bob.id}> 🙂`);
    expect(sent((user) => `see ${user}_smith`)).toBe('see @bob_smith');
  });
});

describe('Archive markdown escapes', () => {
  it("doesn't close a styled run on an escaped delimiter, as Discord doesn't", () => {
    expect(flat('_a\\_b_')).toBe('*a_b*');
    expect(flat('\\_not italic_')).toBe('_not italic_');
  });
});

describe('Archive markdown timestamps', () => {
  it('shows a timestamp a Date can hold; one past its range stays text instead of breaking the row', () => {
    expect(parseInline('<t:1700000000:R>')).toEqual([{ k: 'time', unix: 1700000000, style: 'R' }]);
    expect(parseInline('<t:9999999999999>')).toEqual([{ k: 'text', text: '<t:9999999999999>' }]);
  });
});
