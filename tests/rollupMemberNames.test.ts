import { expect, it, onTestFinished, vi } from 'vitest';
import { defineCorePlugin, type Rollup } from '@plugin-sdk/core';
import { definePlugin, defineChannels, MS_PER_DAY } from '@plugin-sdk/shared';
import { testPlugin } from '@plugin-sdk/core/testing';
import * as reads from '../src/core/reads/archiveReads';

const START = Date.UTC(2026, 0, 1);
const SETTLE_MS = 20_000; // Include native helper startup under a concurrent test run.
const probe = definePlugin({ manifest: { id: 'memberprobe', name: 'Member probe', version: '1', description: '' },
  channels: defineChannels<{ core: { rows(): unknown[] } }>()({ core: { rows: { audiences: ['renderer'], reads: true } } }) });

it('a member change recomputes nothing until a message was written by or mentions that person', async () => {
  let rollup!: Rollup;
  let computed: string[] = [];
  const compute = reads.computeArchive;
  const spy = vi.spyOn(reads, 'computeArchive').mockImplementation((...args) => {
    const part = args[1].partition as { channelId: string; startTs: number } | null;
    if (part) computed.push(`${part.channelId}/${(part.startTs - START) / MS_PER_DAY}`);
    return compute(...args) as never;
  });
  onTestFinished(() => spy.mockRestore());
  const core = defineCorePlugin(probe, (ctx) => {
    rollup = ctx.rollups.define('named', {
      version: 1, columns: { name: 'TEXT', n: 'INTEGER' }, key: ['name'], dependsOn: ['messages', 'edits', 'deletes', 'names'],
      compute: (p, read) => read(`SELECT author_name AS name, COUNT(*) AS n FROM archive_all_rollup_messages
        WHERE channel_id = ? AND ts >= ? AND ts < ? GROUP BY author_name`, [p.channelId, p.startTs, p.endTs]),
    });
    ctx.channels.serve({ rows: () => ctx.storage.read(`SELECT channel_id, name, n FROM ${rollup.view} ORDER BY channel_id, day, name`) });
  });
  const t = testPlugin(core, { archive: { channels: [{ id: 'a' }, { id: 'b' }] } });
  onTestFinished(() => t.dispose());
  const settle = () => expect.poll(() => { const s = rollup.status(); if (s.error) throw new Error(s.error); return s.maintaining; }, { timeout: SETTLE_MS }).toBe(false);
  const guild = t.db.prepare("SELECT guild_id FROM channels WHERE id = 'a'").pluck().get();
  const join = (user: string, nick: string) => t.db.prepare('INSERT INTO members (guild_id, user_id, nick, updated_at) VALUES (?, ?, ?, 0)').run(guild, user, nick);
  t.archive.arrive([
    { channelId: 'a', ts: START, content: 'one', authorId: 'u1' },
    { channelId: 'a', ts: START + MS_PER_DAY, content: 'two', authorId: 'u2' },
    { channelId: 'b', ts: START, content: 'three', authorId: 'u2' },
  ]);
  await settle();

  // Someone who never wrote here joins: nothing computed can name them.
  computed = [];
  join('newcomer', 'New');
  expect(rollup.snapshot()).not.toBeNull();
  await settle();
  expect(computed).toEqual([]);

  // Someone only mentioned is named too.
  t.db.prepare("INSERT INTO message_mentions (message_id, user_id, channel_id, author_id, ts) SELECT id, 'u3', channel_id, author_id, ts FROM messages WHERE content = 'one'").run();
  await settle();
  join('u3', 'Mentioned');
  expect(rollup.snapshot()).toBeNull();
  await settle();
  expect(computed).toContain('a/0');

  join('u2', 'Nick');
  expect(rollup.snapshot()).toBeNull();
  await settle();
  expect(await t.client('renderer').rows()).toEqual([
    { channel_id: 'a', name: 'u1', n: 1 }, { channel_id: 'a', name: 'Nick', n: 1 }, { channel_id: 'b', name: 'Nick', n: 1 },
  ]);
});
