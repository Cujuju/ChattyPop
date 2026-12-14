// Contract tests for single-parse message hydration parity, bulk author style resolution, decoration batching, and WAL pragmas.
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VERIFIED_BOT_FLAG, type RawMessage, type RawRole } from '@shared/discord';
import { POLL_RESULT_MESSAGE_TYPE } from '@shared/polls';
import { REPLY_MESSAGE_TYPE } from '@shared/messageExtras';
import { ARRIVAL } from '../src/core/arrival';
import type { Archive } from '../src/core/archive';
import { compressRawJson, openDb, rekey, type Db } from '../src/core/db';
import { decorateMessages, decorateMessagesAsync, type MessageSnapshot } from '../src/core/queries/messageDecorations';
import { messagePageSnapshot, messageSnapshotByIds, messageWindowSnapshot, ownAuthor } from '../src/core/queries/messages';
import { authorStyleSql, displayNameSql } from '../src/core/queries/names';
import { roleColors } from '../src/core/queries/nameStyle';
import { nameFontFrom, parseJson, serverTagFrom } from '../src/core/queries/messageExtras';
import { rawMessage, seedArchive, tempDb, tempDir } from './helpers';

const GUILD_A = '100000000000000001';
const GUILD_B = '100000000000000002';
const CH_A = '200000000000000001';
const CH_B = '200000000000000002';
const CH_DM = '200000000000000003';
const T0 = Date.UTC(2026, 8, 1);

const ALICE = { id: '300000000000000001', username: 'alice', global_name: 'Alice', avatar: 'a'.repeat(32) };
const BOB = { id: '300000000000000002', username: 'bob', global_name: 'Bob', avatar: 'b'.repeat(32) };
const BOT = { id: '300000000000000003', username: 'helper', global_name: 'HelperBot', bot: true, public_flags: VERIFIED_BOT_FLAG };

const ROLE_HIGH_TIE_B: RawRole = { id: '400000000000000020', name: 'TieB', position: 8, color: 0x111111, icon: 'icon-b' };
const ROLE_HIGH_TIE_A: RawRole = {
  id: '400000000000000010',
  name: 'TieA',
  position: 8,
  color: 0xf47fff,
  colors: { primary_color: 0xf47fff, secondary_color: 0x3498db, tertiary_color: 0xffd1a0 },
  unicode_emoji: '✨',
};
const ROLE_ICON_TOP: RawRole = { id: '400000000000000030', name: 'Booster', position: 10, color: 0, icon: 'boost-icon' };
const ROLE_GUILD_B: RawRole = {
  id: '400000000000000040',
  name: 'GuildBRole',
  position: 5,
  color: 0x2ecc71,
  colors: { primary_color: 0x2ecc71, secondary_color: 0x1abc9c, tertiary_color: null },
};

/** Legacy SQL oracle for author resolution using names.ts + nameStyle.ts. */
function sqlAuthorOracle(db: Db, authorId: string, channelId: string) {
  const row = db
    .prepare(
      `SELECT u.id AS authorId, u.username, ${displayNameSql('@u', '@c')} AS displayName, u.avatar, ${authorStyleSql('@u', '@c')}
       FROM users u WHERE u.id = @u`,
    )
    .get({ u: authorId, c: channelId }) as {
    authorId: string;
    username: string | null;
    displayName: string;
    avatar: string | null;
    roleColorsJson: string | null;
    enhancedRoles: number;
    nameStyle: string | null;
    decoration: string | null;
    roleIconJson: string | null;
    tagGuildId: string | null;
    tag: string | null;
    tagBadge: string | null;
  };
  return {
    id: row.authorId,
    name: row.displayName,
    username: row.username,
    avatar: row.avatar,
    ...roleColors(row.roleColorsJson, row.enhancedRoles === 1),
    font: nameFontFrom(row.nameStyle),
    decoration: row.decoration,
    roleIcon: parseJson(row.roleIconJson),
    tag: serverTagFrom(row.tagGuildId, row.tag, row.tagBadge),
  };
}

let db: Db;
let archive: Archive;

beforeEach(() => {
  db = tempDb();
  archive = seedArchive(db, [{ id: CH_A, guildId: GUILD_A }, { id: CH_B, guildId: GUILD_B }], {
    guilds: [
      { id: GUILD_A, name: 'Guild A', features: ['ENHANCED_ROLE_COLORS', 'ROLE_ICONS'] },
      { id: GUILD_B, name: 'Guild B', features: [] },
    ],
  });
  db.prepare('INSERT INTO channels (id, guild_id, name, kind, opted_in) VALUES (?, NULL, ?, 1, 0)').run(CH_DM, 'dm-alice');
  archive.setOptIn(CH_DM, true);
  archive.applyRoleChange({ kind: 'replace', guildId: GUILD_A, roles: [ROLE_HIGH_TIE_B, ROLE_HIGH_TIE_A, ROLE_ICON_TOP] });
  archive.applyRoleChange({ kind: 'replace', guildId: GUILD_B, roles: [ROLE_GUILD_B] });
});

afterEach(() => {
  if (db.open) db.close();
});

describe('single-parse message hydration parity', () => {
  it('hydrates every message feature across page, window, and multi-channel id snapshots with SQL oracle parity', () => {
    const styledAlice = {
      ...ALICE,
      display_name_styles: { font_id: 10, effect_id: 7, colors: [0xfe9242] },
      avatar_decoration_data: { asset: 'a_' + 'c'.repeat(32) },
      primary_guild: { identity_guild_id: GUILD_A, identity_enabled: true, tag: 'DEV', badge: 'd'.repeat(32) },
    };

    const mNormal = rawMessage(CH_A, T0, `hello <@${BOB.id}>`, {
      nonce: 987654321,
      author: styledAlice,
      member: { nick: 'Al [Guild A]', roles: [ROLE_HIGH_TIE_B.id, ROLE_HIGH_TIE_A.id, ROLE_ICON_TOP.id] },
      mentions: [BOB],
      mention_roles: [ROLE_HIGH_TIE_A.id],
      mention_everyone: true,
      reactions: [{ emoji: { id: null, name: '🔥', animated: false }, count: 4, me: true }],
      embeds: [
        { type: 'rich', url: 'https://example.com/gallery', title: 'Gallery', image: { proxy_url: 'https://cdn.example/1.png', width: 200, height: 100 } },
        { type: 'rich', url: 'https://example.com/gallery', image: { proxy_url: 'https://cdn.example/2.png', width: 200, height: 100 } },
      ],
      sticker_items: [{ id: '5001', name: 'wave', format_type: 1 }],
    });

    const mReplyArchived = rawMessage(CH_A, T0 + 1000, 'replying to normal', {
      author: BOB,
      type: REPLY_MESSAGE_TYPE,
      message_reference: { message_id: mNormal.id },
    });

    const mReplySnapshot = rawMessage(CH_A, T0 + 2000, 'replying to unarchived', {
      author: BOB,
      type: REPLY_MESSAGE_TYPE,
      message_reference: { message_id: '999999999999999999' },
      referenced_message: { id: '999999999999999999', channel_id: CH_A, content: 'from snapshot', author: { id: '3999', username: 'ghost', global_name: 'Ghost' } },
    } as Partial<RawMessage>);

    const mBotComponents = rawMessage(CH_A, T0 + 3000, 'choose one', {
      author: BOT,
      flags: 1 << 6,
      components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Go', custom_id: 'go' }] }],
      interaction_metadata: { type: 2, user: ALICE },
      interaction: { type: 2, name: 'launch', user: ALICE },
    } as Partial<RawMessage>);

    const mPoll = rawMessage(CH_A, T0 + 4000, '', {
      author: ALICE,
      poll: {
        question: { text: 'Lunch?' },
        answers: [{ answer_id: 1, poll_media: { text: 'Ramen', emoji: { id: null, name: '🍜' } } }],
        expiry: new Date(T0 + 86_400_000).toISOString(),
        allow_multiselect: true,
        results: { is_finalized: false, answer_counts: [{ id: 1, count: 3, me_voted: true }] },
      },
    } as Partial<RawMessage>);

    const mPollResult = rawMessage(CH_A, T0 + 5000, '', {
      author: ALICE,
      type: POLL_RESULT_MESSAGE_TYPE,
      message_reference: { message_id: mPoll.id },
      embeds: [{
        type: 'poll_result',
        fields: [
          { name: 'poll_question_text', value: 'Lunch?' },
          { name: 'total_votes', value: '3' },
          { name: 'victor_answer_id', value: '1' },
          { name: 'victor_answer_text', value: 'Ramen' },
          { name: 'victor_answer_votes', value: '3' },
        ],
      }],
    } as Partial<RawMessage>);

    const mZstd = rawMessage(CH_A, T0 + 6000, 'compressed payload', {
      author: ALICE,
      embeds: [{ type: 'rich', title: 'Inside zstd' }],
    });
    const mMalformed = rawMessage(CH_A, T0 + 7000, 'malformed raw_json', { author: ALICE });
    const mPruned = rawMessage(CH_A, T0 + 8000, '', { author: ALICE });

    const mGuildB = rawMessage(CH_B, T0 + 9000, 'same author in guild B', {
      author: ALICE,
      member: { nick: 'Al [Guild B]', roles: [ROLE_GUILD_B.id] },
    });
    const mDm = rawMessage(CH_DM, T0 + 10_000, 'same author in DM', { author: ALICE });

    archive.ingestMessages(
      [mNormal, mReplyArchived, mReplySnapshot, mBotComponents, mPoll, mPollResult, mZstd, mMalformed, mPruned, mGuildB, mDm],
      ARRIVAL.gateway,
    );

    // Add revisions, attachments, annotations, judgments, zstd compression, malformed JSON, and pruned state.
    db.prepare('INSERT INTO message_revisions (message_id, seen_at, edited_ts, content) VALUES (?, ?, ?, ?)').run(mNormal.id, T0 + 50, T0 + 40, 'old text');
    db.prepare(
      `INSERT INTO attachments (id, message_id, channel_id, filename, content_type, size, width, height, url, sha256, status, stored_ext, stored_bytes, compressed_at, description, flags, removed_at)
       VALUES ('att-1', ?, ?, 'SPOILER_pic.gif', 'image/gif', 1024, 100, 100, 'https://cdn.example/pic.gif', 'abc', 'stored', '.gif', 900, 100, 'alt', 0, NULL)`,
    ).run(mNormal.id, CH_A);
    db.prepare("INSERT INTO plugin_annotations (plugin_id, message_id, label, text, created_at) VALUES ('p1', ?, 'Note', 'hello', 1)").run(mNormal.id);
    db.prepare("INSERT INTO jev_judgments (message_id, subject, value, label, model, judged_at) VALUES (?, 'urgency', 0.9, 'high', 'm', 1)").run(mNormal.id);

    const zstdRaw = db.prepare('SELECT raw_json FROM messages WHERE id = ?').pluck().get(mZstd.id) as string;
    db.prepare('UPDATE messages SET raw_json = ? WHERE id = ?').run(compressRawJson(zstdRaw), mZstd.id);
    db.prepare('UPDATE messages SET raw_json = ? WHERE id = ?').run('{"broken":', mMalformed.id);
    db.prepare('UPDATE messages SET raw_json = NULL, pruned_at = ? WHERE id = ?').run(T0 + 8500, mPruned.id);

    const page = messagePageSnapshot(db, { channelId: CH_A, limit: 20 });
    const win = messageWindowSnapshot(db, { channelId: CH_A, limit: 20 });
    expect(win.reachesNewest).toBe(true);
    expect(win.snapshot).toEqual(page);

    const byId = new Map(page.items.map((m) => [m.id, m]));
    const normal = byId.get(mNormal.id)!;
    expect(normal.nonce).toBe('987654321');
    expect(normal.author).toEqual({ ...sqlAuthorOracle(db, ALICE.id, CH_A), app: null });
    expect(normal.author).toEqual(ownAuthor(db, ALICE.id, CH_A));
    // Tie-break at position 8 picks ROLE_HIGH_TIE_A (id '...10' < '...20') with 3-stop holographic gradient.
    expect(normal.author.color).toBe(0xf47fff);
    expect(normal.author.gradient).toEqual([0xf47fff, 0x3498db, 0xffd1a0]);
    expect(normal.author.roleIcon).toEqual({ roleId: ROLE_ICON_TOP.id, name: 'Booster', icon: 'boost-icon', emoji: null });
    expect(normal.mentionsEveryone).toBe(true);
    expect(normal.mentionIds).toEqual([BOB.id]);
    expect(normal.mentionRoleIds).toEqual([ROLE_HIGH_TIE_A.id]);
    expect(normal.mentions[BOB.id]).toBe('Bob');
    expect(normal.reactions).toEqual([{ emoji: { id: null, name: '🔥', animated: false }, count: 4, me: true }]);
    expect(normal.embeds).toHaveLength(1);
    expect(normal.embeds[0]!.moreImages).toHaveLength(1);
    expect(normal.stickers).toEqual([{ id: '5001', name: 'wave', formatType: 1 }]);
    expect(normal.revisions).toEqual([{ content: 'old text', editedTs: T0 + 40, seenAt: T0 + 50 }]);
    expect(normal.attachments).toHaveLength(1);
    expect(normal.attachments[0]).toMatchObject({ id: 'att-1', spoiler: true, animated: true, compressed: true, removed: false });
    expect(normal.annotations).toEqual([{ pluginId: 'p1', label: 'Note', text: 'hello' }]);
    expect(page.judgments).toEqual([{ messageId: mNormal.id, subject: 'urgency', value: 0.9, label: 'high' }]);

    // Replies (archived target with guild nick + role color, and unarchived embedded snapshot fallback).
    expect(byId.get(mReplyArchived.id)!.reply).toMatchObject({
      messageId: mNormal.id,
      authorId: ALICE.id,
      authorName: 'Al [Guild A]',
      authorColor: 0xf47fff,
      content: mNormal.content,
    });
    expect(byId.get(mReplySnapshot.id)!.reply).toMatchObject({
      messageId: '999999999999999999',
      authorId: '3999',
      authorName: 'Ghost',
      authorColor: null,
      content: 'from snapshot',
    });

    // Verified bot, components + applicationId fallback, and interaction metadata + legacy command name.
    const botMsg = byId.get(mBotComponents.id)!;
    expect(botMsg.author.app).toEqual({ verified: true });
    expect(botMsg.applicationId).toBe(BOT.id);
    expect(botMsg.flags).toBe(1 << 6);
    expect(botMsg.components).toHaveLength(1);
    expect(botMsg.interaction).toEqual({ userId: ALICE.id, userName: 'Alice', command: 'launch' });

    // Poll and poll result.
    expect(byId.get(mPoll.id)!.poll).toMatchObject({ question: 'Lunch?', multiselect: true, finalized: false });
    expect(byId.get(mPollResult.id)!.pollResult).toEqual({
      pollMessageId: mPoll.id,
      question: 'Lunch?',
      totalVotes: 3,
      winner: { text: 'Ramen', emoji: null, votes: 3 },
    });

    // Zstd-compressed, malformed, and pruned rows.
    expect(byId.get(mZstd.id)!.embeds[0]!.title).toBe('Inside zstd');
    expect(byId.get(mMalformed.id)!.content).toBe('malformed raw_json');
    expect(byId.get(mMalformed.id)!.embeds).toEqual([]);
    expect(byId.get(mPruned.id)!.prunedAt).toBe(T0 + 8500);
    expect(byId.get(mPruned.id)!.author.name).toBe('Al [Guild A]');

    // Multi-channel messageSnapshotByIds resolves guild-specific nicknames, gradients (ENHANCED_ROLE_COLORS vs none), and DMs.
    const multi = messageSnapshotByIds(db, [mNormal.id, mGuildB.id, mDm.id]);
    const multiById = new Map(multi.items.map((m) => [m.id, m]));
    expect(multiById.get(mNormal.id)!.author).toEqual({ ...sqlAuthorOracle(db, ALICE.id, CH_A), app: null });
    expect(multiById.get(mGuildB.id)!.author).toEqual({ ...sqlAuthorOracle(db, ALICE.id, CH_B), app: null });
    expect(multiById.get(mGuildB.id)!.author).toMatchObject({ name: 'Al [Guild B]', color: 0x2ecc71, gradient: null });
    expect(multiById.get(mDm.id)!.author).toEqual({ ...sqlAuthorOracle(db, ALICE.id, CH_DM), app: null });
    expect(multiById.get(mDm.id)!.author).toMatchObject({ name: 'Alice', color: null, gradient: null, roleIcon: null });

    // Nested style objects are not aliased across rows from the same author.
    expect(byId.get(mNormal.id)!.author.gradient).not.toBe(byId.get(mZstd.id)!.author.gradient);
    expect(byId.get(mNormal.id)!.author.roleIcon).not.toBe(byId.get(mZstd.id)!.author.roleIcon);
  });

  it('decorates single-page snapshots without yielding and yields for multi-page windows', async () => {
    const msgs = Array.from({ length: 120 }, (_, i) => rawMessage(CH_A, T0 + i * 1000, `msg ${i}`, { author: ALICE }));
    archive.ingestMessages(msgs, ARRIVAL.gateway);

    // Single page (<= 100): resolves on the microtask queue without a setImmediate turn, and honors cancellation before/during decoration.
    const single: MessageSnapshot = messagePageSnapshot(db, { channelId: CH_A, limit: 100 });
    let immediateRan = false;
    setImmediate(() => { immediateRan = true; });
    const decoratedSingle = await decorateMessagesAsync(single, () => true);
    expect(immediateRan).toBe(false);
    expect(decoratedSingle).toEqual(decorateMessages(single));
    expect(await decorateMessagesAsync(single, () => false)).toEqual([]);
    let singleChecks = 0;
    expect(await decorateMessagesAsync(single, () => ++singleChecks === 1)).toEqual([]);

    // Multi-page (> 100): yields via setImmediate and stops cleanly when current() becomes false.
    const multi: MessageSnapshot = messagePageSnapshot(db, { channelId: CH_A, limit: 120 });
    let multiImmediateRan = false;
    setImmediate(() => { multiImmediateRan = true; });
    const decoratedMulti = await decorateMessagesAsync(multi, () => true);
    expect(multiImmediateRan).toBe(true);
    expect(decoratedMulti).toEqual(decorateMessages(multi));

    let checks = 0;
    const aborted = await decorateMessagesAsync(multi, () => ++checks < 2);
    expect(aborted).toEqual([]);
  });

  it('configures WAL synchronous=NORMAL on openDb, switches to FULL during DELETE-mode rekey, and restores NORMAL on WAL', () => {
    const path = join(tempDir(), 'pragmas.db');
    const conn = openDb(path);
    try {
      expect(conn.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(conn.pragma('synchronous', { simple: true })).toBe(1); // NORMAL
      expect(conn.pragma('busy_timeout', { simple: true })).toBe(5000);

      // Verify synchronous is FULL (2) at the exact moment rekey executes in DELETE journal mode.
      const origPragma = conn.pragma.bind(conn);
      let syncDuringRekey: unknown;
      conn.pragma = ((sql: string, opts?: Parameters<typeof origPragma>[1]) => {
        if (sql.startsWith('rekey')) syncDuringRekey = origPragma('synchronous', { simple: true });
        return origPragma(sql, opts);
      }) as typeof conn.pragma;
      rekey(conn, 'test_key_pragmas');
      conn.pragma = origPragma;

      expect(syncDuringRekey).toBe(2); // FULL during DELETE-mode rekey
      expect(conn.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(conn.pragma('synchronous', { simple: true })).toBe(1); // NORMAL restored after WAL switch

      // If WAL restore fails during rekey, synchronous stays FULL while still in DELETE journal mode.
      let rekeyed = false;
      conn.pragma = ((sql: string, opts?: Parameters<typeof origPragma>[1]) => {
        if (sql.startsWith('rekey')) rekeyed = true;
        if (rekeyed && sql === 'journal_mode = WAL') throw new Error('disk I/O error');
        return origPragma(sql, opts);
      }) as typeof conn.pragma;
      expect(() => rekey(conn, null)).toThrow('disk I/O error');
      conn.pragma = origPragma;
      expect(conn.pragma('journal_mode', { simple: true })).toBe('delete');
      expect(conn.pragma('synchronous', { simple: true })).toBe(2); // stays FULL in DELETE mode
    } finally {
      conn.close();
    }
  });
});
