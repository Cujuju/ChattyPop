// Privacy reads: the digit-run shortcut hides exactly what a search for every hidden id hides, and reads do bounded work.
import { describe, expect, it } from 'vitest';
import { setSetting, type Db } from '../src/core/db';
import { peopleByIds } from '../src/core/queries/people';
import { personProfile } from '../src/core/queries/person';
import { noHiddenRefSql, visibleMessageSql } from '../src/core/queries/privacy';
import { tempDb } from './helpers';
import { statementPlans } from './queryPlan';

const SERVER = '100000000000000001';
const CHANNEL = '200000000000000002';
const OPEN = '300000000000000003';
/** The fewest digits SNOWFLAKE_ID accepts, and one fewer. */
const SHORTEST = '123456789012345';
const TOO_SHORT = '98765432109876';

const hide = (db: Db, ids: string[]): void => ids.forEach((id) => db.prepare("INSERT INTO hidden_ids (kind, id) VALUES ('channel', ?)").run(id));
/** The contract without the shortcut: no hidden id is anywhere in the text. */
const NAMES_NONE = 'NOT EXISTS (SELECT 1 FROM hidden_ids h WHERE instr(@text, h.id) > 0)';

/** Counts calls to SQLite's own instr() and glob(), which the privacy SQL reads text with. */
function countTextReads(db: Db) {
  const calls = { idSearches: 0, scans: [] as string[] };
  db.function('instr', { deterministic: true }, (text: unknown, part: unknown) => {
    if (part !== '\0') calls.idSearches++;
    return text === null ? null : String(text).indexOf(String(part)) + 1;
  });
  db.function('glob', { deterministic: true }, (_pattern: unknown, text: unknown) => {
    calls.scans.push(String(text));
    return Number(/[0-9]{15}/.test(String(text)));
  });
  return calls;
}

describe('text naming a hidden id', () => {
  const texts = (id: string): unknown[] => [
    id, `see <#${id}> ok`, `9${id}9`, `line\n${id}\tend`, `é😀${id}`, `a\0b ${id}`, Buffer.from(`see ${id}`), Buffer.from(`\0${id}`),
    id.slice(1), id.slice(0, -1), `${id.slice(0, 5)} ${id.slice(5)}`, 'plain words 12 34', `other ${OPEN}`, 'a\0b', '', null, 42,
  ];

  it.each([
    ['nothing', []], ['snowflakes', [SERVER, CHANNEL]], ['the shortest snowflake', [SHORTEST]], ['a shorter number', [TOO_SHORT]],
    ['an id that is not a number', ['c1']], ['a snowflake and a short id', [CHANNEL, 'c1']],
  ])('is found wherever a search for every id finds it, hiding %s', (_name, hidden) => {
    const db = tempDb();
    hide(db, hidden);
    const both = db.prepare(`SELECT ${NAMES_NONE} AS expected, ${noHiddenRefSql('@text')} AS shown`);
    for (const id of [...hidden, CHANNEL, 'c1']) for (const text of texts(id)) {
      const row = both.get({ text }) as { expected: number; shown: number };
      expect(row.shown, JSON.stringify(text)).toBe(row.expected);
    }
  });

  it('is hidden inside a longer digit run, after a NUL and in a BLOB', () => {
    const db = tempDb();
    hide(db, [CHANNEL]);
    const shown = db.prepare(`SELECT ${noHiddenRefSql('@text')}`).pluck();
    expect([`9${CHANNEL}9`, `a\0b ${CHANNEL}`, Buffer.from(CHANNEL)].map((text) => shown.get({ text }))).toEqual([0, 0, 0]);
    expect(shown.get({ text: `only ${OPEN}` })).toBe(1);
  });
});

describe('the work a private read does', () => {
  const HIDDEN = Array.from({ length: 50 }, (_, i) => `4000000000000000${String(i).padStart(2, '0')}`);
  const PLAIN = Array.from({ length: 20 }, (_, i) => `plain message ${i}`);
  const setup = () => {
    const db = tempDb();
    db.prepare("INSERT INTO users (id, username) VALUES ('u1', 'ann')").run();
    db.prepare("INSERT INTO channels (id, name, kind) VALUES (?, 'open', 0)").run(OPEN);
    const message = db.prepare("INSERT INTO messages (id, channel_id, author_id, ts, content) VALUES (?, ?, 'u1', ?, ?)");
    PLAIN.forEach((content, i) => message.run(`m${i}`, OPEN, i, content));
    return { db, message };
  };
  const visible = (db: Db): unknown => db.prepare(`SELECT COUNT(*) FROM messages m WHERE ${visibleMessageSql('m')}`).pluck().get();

  it('searches for the hidden ids only in text that can hold one', () => {
    const { db, message } = setup();
    hide(db, HIDDEN);
    const calls = countTextReads(db);
    expect(visible(db)).toBe(PLAIN.length);
    expect(calls.idSearches).toBe(0);
    message.run('naming', OPEN, 100, `see <#${OPEN}>`);
    expect(visible(db)).toBe(PLAIN.length + 1);
    expect(calls.idSearches).toBe(HIDDEN.length);
  });

  it('reads no message text while nothing is hidden', () => {
    const { db } = setup();
    const calls = countTextReads(db);
    expect(visible(db)).toBe(PLAIN.length);
    expect(calls).toEqual({ idSearches: 0, scans: [] });
  });

  it('leaves a view read its narrowest covering index while nothing is hidden', () => {
    const { db } = setup();
    const plan = statementPlans(db, () => db.prepare('SELECT channel_id, COUNT(*), MAX(ts) FROM archive_messages GROUP BY channel_id').all());
    expect(plan.join('\n')).toContain('USING INDEX messages_channel_author');
  });

  it("tests a message once in each of a profile's three message statements", () => {
    const { db } = setup();
    hide(db, HIDDEN);
    db.prepare("INSERT INTO links (id, url, platform, first_message_id, first_channel_id, first_author_id, first_ts) VALUES (1, 'https://a.example', 'other', 'm0', ?, 'u1', 0)").run(OPEN);
    db.prepare("INSERT INTO message_links (message_id, link_id) VALUES ('m1', 1)").run();
    db.prepare("INSERT INTO attachments (id, message_id, channel_id, filename, url, ts) VALUES ('a1', 'm1', ?, 'f.png', 'https://a.example/f.png', 1)").run(OPEN);
    const calls = countTextReads(db);
    expect(personProfile(db, 'u1')!.totals).toMatchObject({ messages: PLAIN.length, links: 1, attachments: 1 });
    expect(calls.scans.filter((text) => text === PLAIN[1])).toHaveLength(3); // totals, top channels, recent links
  });

  it("reads only the asked people's ties, and shows each the same whoever else is asked about", () => {
    const { db, message } = setup();
    db.prepare("INSERT INTO guilds (id, name) VALUES (?, 'Secret')").run(SERVER);
    db.prepare("INSERT INTO channels (id, guild_id, name, kind) VALUES (?, ?, 'secret', 0)").run(CHANNEL, SERVER);
    db.prepare("INSERT INTO channels (id, name, kind, peer_id, recipients) VALUES ('500000000000000005', 'dm', 1, 'peer', '[\"peer\",\"roster\"]')").run();
    const people = ['both', 'hidden-author', 'hidden-member', 'peer', 'roster', 'untied'];
    for (const id of people) db.prepare('INSERT INTO users (id, username) VALUES (?, ?)').run(id, id);
    for (const id of ['both', 'hidden-author']) db.prepare("INSERT INTO messages (id, channel_id, author_id, ts, content) VALUES (?, ?, ?, 1, 'x')").run(`s-${id}`, CHANNEL, id);
    db.prepare("INSERT INTO messages (id, channel_id, author_id, ts, content) VALUES ('o-both', ?, 'both', 1, 'x')").run(OPEN);
    db.prepare("INSERT INTO members (guild_id, user_id, updated_at) VALUES (?, 'hidden-member', 1)").run(SERVER);
    message.run('later', OPEN, 101, 'more');
    db.prepare('UPDATE guilds SET hide_in_privacy = 1').run();
    setSetting(db, 'privacyMode', true);
    const shown = (ids: string[]): string[] => peopleByIds(db, ids).map((p) => p.id).sort();
    expect(shown(people)).toEqual(['both', 'peer', 'roster', 'untied']);
    expect(people.flatMap((id) => shown([id]))).toEqual(['both', 'peer', 'roster', 'untied']);
    const plan = statementPlans(db, () => shown(['both'])).join('\n');
    expect(plan).toMatch(/SEARCH ca USING (?:COVERING )?INDEX channel_authors_author \(author_id=\?\)/);
    expect(plan).not.toMatch(/SCAN ca\b/);
  });
});
