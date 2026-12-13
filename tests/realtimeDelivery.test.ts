// Real-time delivery contracts: Core ChangeBatcher live leading-edge flushes, flood cooldown, and idempotent own-write ingestion.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changedMessages, wholeChannel } from '@shared/archiveChanges';
import type { ArchiveChange } from '@shared/contract';
import type { RawMessage } from '@shared/discord';
import { Archive } from '../src/core/archive';
import { archiveHandlers } from '../src/core/archiveHandlers';
import { CHANGE_EVENT_DEBOUNCE_MS, ChangeBatcher, LIVE_CHANGE_COALESCE_MS } from '../src/core/changeBatcher';
import { openDb } from '../src/core/db';

const GUILD = '500000000000000001';
const CHANNEL = '100000000000000001';
const OWNER = '900000000000000001';
const MSG = '1420000000000000001';

const rawMessage = (content: string, edited?: string): RawMessage => ({
  id: MSG,
  channel_id: CHANNEL,
  content,
  timestamp: new Date().toISOString(),
  ...(edited ? { edited_timestamp: edited } : {}),
  author: { id: OWNER, username: 'owner', global_name: 'Owner' },
} as RawMessage);

describe('Core ChangeBatcher', () => {
  afterEach(() => vi.useRealTimers());

  it('flushes live changes on setImmediate while coalescing floods and keeping bulk writes debounced', async () => {
    vi.useFakeTimers();
    const emitted: ArchiveChange[] = [];
    const batcher = new ChangeBatcher((c) => emitted.push(c), () => Date.now());

    // Bulk write waits CHANGE_EVENT_DEBOUNCE_MS.
    batcher.add(changedMessages(CHANNEL, ['1']), ['messages']);
    await vi.advanceTimersByTimeAsync(CHANGE_EVENT_DEBOUNCE_MS - 1);
    expect(emitted).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.liveChannelIds).toBeUndefined();

    // Live write flushes on the next immediate tick (0ms) and promotes any pending bulk timer.
    batcher.add(wholeChannel('other'), ['messages']);
    batcher.add(changedMessages(CHANNEL, ['2']), ['messages'], { live: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]!.liveChannelIds).toEqual([CHANNEL]);

    // Rapid live flood within LIVE_CHANGE_COALESCE_MS coalesces into one flush at cooldown end.
    batcher.add(changedMessages(CHANNEL, ['3']), ['messages'], { live: true });
    await vi.advanceTimersByTimeAsync(10);
    batcher.add(changedMessages(CHANNEL, ['4']), ['messages'], { live: true });
    expect(emitted).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(LIVE_CHANGE_COALESCE_MS - 10);
    expect(emitted).toHaveLength(3);
    expect(emitted[2]!.messageIds?.[CHANNEL]).toEqual(['3', '4']);
    batcher.dispose();
  });
});

describe('immediate own-write ingestion idempotency', () => {
  it('applies own send, edit, and delete immediately with live flag and ignores duplicate gateway echoes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-own-write-'));
    try {
      const db = openDb(join(dir, 'archive.db'), []);
      const changes: { kinds: readonly string[]; live?: boolean }[] = [];
      const texts: { content: string; edit: boolean }[] = [];
      const archive = new Archive(db, (m, arrived) => texts.push({ content: m.content, edit: arrived.edit }));
      archive.upsertGuilds([{ id: GUILD, name: 'Test' }]);
      archive.upsertChannels(GUILD, [{ id: CHANNEL, name: 'general', type: 0 }]);
      archive.setOptIn(CHANNEL, true);

      const handlers = archiveHandlers({
        ready: () => ({ db, archive }),
        emit: () => undefined,
        noteChanged: (_rows, kinds, opts) => changes.push({ kinds, live: opts?.live }),
        backfillFromMs: () => 0,
        selfId: () => OWNER,
        lastSeenAt: () => 0,
        applyTextTier: async () => undefined,
        autoArchiveSinceMs: () => null,
      });

      // 1. Own send applied immediately, then gateway echo arrives with guild_id.
      const sent = rawMessage('hello');
      handlers.applyOwnSend(sent);
      expect(handlers.messageById(MSG)?.content).toBe('hello');
      expect(changes).toHaveLength(1);
      expect(changes[0]!.live).toBe(true);
      expect(texts).toEqual([{ content: 'hello', edit: false }]);

      handlers.applyGatewayEvent('MESSAGE_CREATE', { ...sent, guild_id: GUILD });
      expect(changes).toHaveLength(1);
      expect(texts).toHaveLength(1);

      // 2. Own edit applied immediately, then gateway MESSAGE_UPDATE echo arrives.
      const editedAt = new Date(Date.now() + 1000).toISOString();
      const edited = rawMessage('hello edited', editedAt);
      handlers.applyOwnEdit(edited);
      expect(handlers.messageById(MSG)?.content).toBe('hello edited');
      expect(handlers.messageById(MSG)?.revisions).toHaveLength(1);
      expect(changes).toHaveLength(2);
      expect(changes[1]!.live).toBe(true);

      handlers.applyGatewayEvent('MESSAGE_UPDATE', { ...edited, guild_id: GUILD });
      expect(handlers.messageById(MSG)?.revisions).toHaveLength(1);
      expect(changes).toHaveLength(2);

      // 3. Own delete applied immediately, then gateway MESSAGE_DELETE echo arrives.
      handlers.applyOwnDelete({ channelId: CHANNEL, messageId: MSG });
      expect(handlers.messageById(MSG)?.deletedAt).not.toBeNull();
      expect(changes).toHaveLength(3);
      expect(changes[2]!.live).toBe(true);

      handlers.applyGatewayEvent('MESSAGE_DELETE', { id: MSG, channel_id: CHANNEL });
      expect(changes).toHaveLength(3);

      // 4. Late applyOwnSend after gateway MESSAGE_CREATE + MESSAGE_REACTION_ADD preserves recorded reactions.
      const LATE_ID = '1420000000000000099';
      const late = { ...rawMessage('late send'), id: LATE_ID };
      handlers.applyGatewayEvent('MESSAGE_CREATE', { ...late, guild_id: GUILD });
      handlers.applyGatewayEvent('MESSAGE_REACTION_ADD', { channel_id: CHANNEL, message_id: LATE_ID, user_id: OWNER, emoji: { id: null, name: '👍' } });
      expect(handlers.messageById(LATE_ID)?.reactions).toHaveLength(1);
      handlers.applyOwnSend(late);
      expect(handlers.messageById(LATE_ID)?.reactions).toHaveLength(1);

      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
