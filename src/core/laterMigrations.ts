// Later archive schema migrations.
import { declaredProviders } from '@shared/aiProviders';
import { finalDownloadError } from '@shared/media';
import { isObj } from '@shared/normalize';
import { upgradeRuleSpec } from '@shared/ruleUpgrade';
import type { Db } from './db';
import { createMessagePings } from './derive/pings';
import { parseRawJson, rawJsonText } from './rawJson';
import { HIDDEN_SCOPE_RENAMES, HIDDEN_SCOPE_TABLE } from './hiddenScope';
import { refreshLinkSearch } from './linkSearch';
import { addLinkMetadataSources } from './derive/linkMetadata';
import type { Migration } from './migrations';
import { recordDerivableOwners, recordHolders } from './plugins/tableOwners';
import { topicsIntoRules } from './topicsIntoRules';

/** Frozen snippet repair removes incomplete Discord tokens at truncation edges. Uses independent patterns rather than live rendering patterns. */
export function trimCutSnippetTokens(db: Db): void {
  const leading = /^…(?=[\w:!&@#-]*\d)[\w:!&@#-]*>/;
  const trailing = /<(?:a?:|@|#|t:)[\w:!&-]*…$/;
  const rows = db.prepare(`SELECT id, snippet FROM alerts WHERE snippet LIKE '%<%' OR snippet LIKE '%>%'`).all() as { id: number; snippet: string }[];
  const update = db.prepare('UPDATE alerts SET snippet = ? WHERE id = ?');
  for (const r of rows) {
    const tidy = r.snippet.replace(leading, '…').replace(trailing, '…');
    if (tidy !== r.snippet) update.run(tidy, r.id);
  }
}

/** Preserves emptied migration versions from former host plugins. Fresh profiles skip them; pre-adoption profiles can retain unconverted data. */
export const RETIRED: Migration = '';

/** Preserves emptied view-migration versions. openDb installs current views after upgrades rather than against intermediate schemas. */
export const VIEWS_AT_OPEN: Migration = '';

/** Migrations after EARLY_MIGRATIONS (migrations.ts), in order. Never edit a shipped entry, append instead. */
/** Creates plugin link text storage and moves unadopted x_posts. Frozen Links id, table shape and X URL format. */
export function linkTexts(db: Db): void {
  db.exec('CREATE TABLE link_texts (url TEXT NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (url, source))');
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'x_posts'`).get()) return;
  db.exec(`INSERT INTO link_texts (url, source, text)
             SELECT 'https://x.com/i/status/' || status_id, 'links', json_extract(status_json, '$.text') FROM x_posts
             WHERE state = 'ok' AND json_extract(status_json, '$.text') != ''`);
}

export const LATER_MIGRATIONS: readonly Migration[] = [
  `
  -- How a message first reached ChattyPop: gateway (the live tap) | sync (a history fetch) | import (a file).
  -- NULL for messages stored before: unknown, so never live.
  ALTER TABLE messages ADD COLUMN arrived_via TEXT;
  `,
  `
  -- Rule storage: versioned spec JSON, armed_at gates message actions, discord_send records owner consent, position orders event execution.
  --
  CREATE TABLE rules (id INTEGER PRIMARY KEY, name TEXT NOT NULL, spec TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
                      position INTEGER NOT NULL, armed_at INTEGER NOT NULL, discord_send INTEGER NOT NULL DEFAULT 0,
                      created_at INTEGER NOT NULL);
  -- Claims each rule/event before actions. event_key identifies message or tag events; live is false for backfill and re-asks.
  --
  CREATE TABLE rule_runs (id INTEGER PRIMARY KEY, rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
                          event_key TEXT NOT NULL, message_id TEXT, channel_id TEXT, live INTEGER NOT NULL, at INTEGER NOT NULL,
                          UNIQUE (rule_id, event_key));
  CREATE INDEX rule_runs_rule_at ON rule_runs(rule_id, at);
  -- Each action's result in a run. outcome: done | skipped | failed; detail says why. action_id: stable id in the spec.
  CREATE TABLE rule_action_runs (run_id INTEGER NOT NULL REFERENCES rule_runs(id) ON DELETE CASCADE, action_id TEXT NOT NULL,
                                 kind TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT, at INTEGER NOT NULL,
                                 PRIMARY KEY (run_id, action_id));
  -- Cooldowns (per action) and the Discord post budget (per kind) count recent done actions.
  CREATE INDEX rule_action_runs_kind_at ON rule_action_runs(kind, outcome, at);
  CREATE INDEX rule_action_runs_action_at ON rule_action_runs(action_id, outcome, at);
  `,
  `
  -- Alerts belong to exactly one topic or rule. Rebuild allows nullable topic_id; rule deletion removes its alerts.
  --
  CREATE TABLE alerts_rebuilt (id INTEGER PRIMARY KEY, topic_id INTEGER, rule_id INTEGER REFERENCES rules(id) ON DELETE CASCADE,
                               message_id TEXT NOT NULL, channel_id TEXT NOT NULL, author_id TEXT NOT NULL, ts INTEGER NOT NULL,
                               snippet TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER,
                               match_kind TEXT NOT NULL DEFAULT 'pattern', probability REAL, duplicate_of INTEGER,
                               CHECK ((topic_id IS NULL) <> (rule_id IS NULL)), UNIQUE (topic_id, message_id), UNIQUE (rule_id, message_id));
  INSERT INTO alerts_rebuilt (id, topic_id, message_id, channel_id, author_id, ts, snippet, created_at, read_at, match_kind, probability, duplicate_of)
    SELECT id, topic_id, message_id, channel_id, author_id, ts, snippet, created_at, read_at, match_kind, probability, duplicate_of FROM alerts;
  DROP TABLE alerts;
  ALTER TABLE alerts_rebuilt RENAME TO alerts;
  CREATE INDEX alerts_ts ON alerts(ts);
  CREATE INDEX alerts_unread ON alerts(read_at) WHERE read_at IS NULL;
  `,
  RETIRED,
  // Topics become rules (a conversion SQL can't express: rule JSON built from each topic).
  topicsIntoRules,
  trimCutSnippetTokens,
  RETIRED,
  `
  -- Creates indexed derived text and migrates completed transcripts while retaining order and FTS rowids. Sources use plugin-id-prefixed keys.
  --
  --
  CREATE TABLE derived_texts (seq INTEGER PRIMARY KEY, message_id TEXT NOT NULL, source TEXT NOT NULL UNIQUE, ord INTEGER NOT NULL, text TEXT NOT NULL);
  CREATE INDEX derived_texts_message ON derived_texts(message_id);
  CREATE VIRTUAL TABLE fts_derived_texts USING fts5(text, content='derived_texts', content_rowid='seq');
  CREATE TRIGGER derived_texts_ai AFTER INSERT ON derived_texts BEGIN
    INSERT INTO fts_derived_texts(rowid, text) VALUES (new.seq, new.text);
  END;
  CREATE TRIGGER derived_texts_ad AFTER DELETE ON derived_texts BEGIN
    INSERT INTO fts_derived_texts(fts_derived_texts, rowid, text) VALUES ('delete', old.seq, old.text);
  END;
  CREATE TRIGGER derived_texts_au AFTER UPDATE OF text ON derived_texts BEGIN
    INSERT INTO fts_derived_texts(fts_derived_texts, rowid, text) VALUES ('delete', old.seq, old.text);
    INSERT INTO fts_derived_texts(rowid, text) VALUES (new.seq, new.text);
  END;
  INSERT INTO derived_texts (seq, message_id, source, ord, text)
    SELECT seq, message_id, 'transcription:' || attachment_id, seq, text FROM transcripts WHERE state = 'done' AND text IS NOT NULL;
  DROP TRIGGER transcripts_ai;
  DROP TRIGGER transcripts_ad;
  DROP TRIGGER transcripts_au;
  DROP TABLE fts_transcripts;
  `,
  linkTexts,
  migrateRuleSpecs,
  VIEWS_AT_OPEN,
  VIEWS_AT_OPEN,
  parkSummarySettings,
  parkOllamaSettings,
  // A link's shares by link (the Links feed's share counts and preview cards); the primary key serves only by message.
  'CREATE INDEX message_links_link ON message_links (link_id, message_id);',
  VIEWS_AT_OPEN,
  HIDDEN_SCOPE_TABLE,
  HIDDEN_SCOPE_RENAMES,
  // An action that sat out a timed run it was claimed in (its plugin turned off first): the run isn't its progress.
  'ALTER TABLE rule_action_runs ADD COLUMN sat_out INTEGER NOT NULL DEFAULT 0;',
  // The archive's newest messages across channels (the owner's most-used reactions) without sorting every message.
  'CREATE INDEX messages_ts ON messages (ts);',
  discordNameStyles,
  discordNameEffects,
  // A one-to-one DM's other person (users row), from the DM list's recipients: the DM's avatar before any message is stored.
  'ALTER TABLE channels ADD COLUMN peer_id TEXT;',
  // A group DM's icon hash, from the DM list.
  'ALTER TABLE channels ADD COLUMN icon TEXT;',
  // Images a plugin found for a link (a fetched X post's photos), in the order the post shows them.
  `CREATE TABLE link_images (url TEXT NOT NULL, source TEXT NOT NULL, ord INTEGER NOT NULL, image_url TEXT NOT NULL,
                             width INTEGER, height INTEGER, PRIMARY KEY (url, source, ord));`,
  `
  -- Caches complete Discord profiles per person/server, owner notes and friends-since milliseconds. fetched_at records response time.
  --
  CREATE TABLE discord_profiles (user_id TEXT NOT NULL, guild_id TEXT NOT NULL, profile_json TEXT NOT NULL, note TEXT,
                                 friends_since INTEGER, fetched_at INTEGER NOT NULL, PRIMARY KEY (user_id, guild_id));
  -- Friends the owner shares with a person (user_ids: JSON array, Discord's order).
  CREATE TABLE discord_mutual_friends (user_id TEXT PRIMARY KEY, user_ids TEXT NOT NULL, fetched_at INTEGER NOT NULL);
  -- The first reactors of one emoji on a message; count: the reaction's count Discord's answer belongs to.
  CREATE TABLE reactors (message_id TEXT NOT NULL, emoji_key TEXT NOT NULL, user_ids TEXT NOT NULL, count INTEGER NOT NULL,
                         fetched_at INTEGER NOT NULL, PRIMARY KEY (message_id, emoji_key));
  `,
  // Who each message pinged, for the sidebar's unread @mention count.
  createMessagePings,
  `
  -- Each channel's unread mention count in Discord's read state, kept by main from the gateway; replaces message_pings.
  -- A channel without a row has none.
  DROP TABLE message_pings;
  CREATE TABLE read_states (channel_id TEXT PRIMARY KEY, mention_count INTEGER NOT NULL) WITHOUT ROWID;
  `,
  // Search reads what a message links to (embed previews, fetched posts).
  refreshLinkSearch,
  // A channel's speakers and when each last spoke (the composer's `@` suggestions) without reading its every message.
  'CREATE INDEX messages_channel_author ON messages (channel_id, author_id, ts);',
  // Who can see a channel (the composer's `@` suggestions): the server's owner, and the channel's permission overwrites (JSON).
  'ALTER TABLE guilds ADD COLUMN owner_id TEXT;',
  'ALTER TABLE channels ADD COLUMN overwrites TEXT;',
  // When a member left their server (GUILD_MEMBER_REMOVE); NULL while they are in it. A left member can't be mentioned.
  'ALTER TABLE members ADD COLUMN left_at INTEGER;',
  // A DM's or group DM's current people (JSON user ids), from the DM list: who its `@` offers.
  'ALTER TABLE channels ADD COLUMN recipients TEXT;',
  `
  -- Gateway DM storage is additive across builds. account_id owns the DM; last_message_id only increases; closed_at records removal from Discord’s list.
  --
  ALTER TABLE channels ADD COLUMN account_id TEXT;
  ALTER TABLE channels ADD COLUMN last_message_id TEXT;
  ALTER TABLE channels ADD COLUMN owner_id TEXT;
  ALTER TABLE channels ADD COLUMN closed_at INTEGER;
  -- Discord's is_message_request and is_spam, each kept apart (a payload may carry one); either makes it a request.
  -- auto_declined: the owner declined archiving it, so auto-archive skips it.
  ALTER TABLE channels ADD COLUMN is_message_request INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE channels ADD COLUMN is_spam INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE channels ADD COLUMN auto_declined INTEGER NOT NULL DEFAULT 0;
  -- A DM's last read message, and when its mute ends (ms; MUTED_FOREVER: until unmuted).
  ALTER TABLE read_states ADD COLUMN ack_id TEXT;
  ALTER TABLE read_states ADD COLUMN mute_ends_ms INTEGER;
  `,
  // The message part a derived text is of (messageParts partKey): another plugin (translation) reads texts per part.
  'ALTER TABLE derived_texts ADD COLUMN part TEXT;',
  // When a member's timeout ends (epoch ms); a timed-out owner can't mention @everyone (shared/permissions.ts).
  'ALTER TABLE members ADD COLUMN timed_out_until INTEGER;',
  // A channel's read mark as the newest message the owner saw (viewed_at then holds its ts), not a time (readMarks.ts).
  'ALTER TABLE channels ADD COLUMN viewed_id TEXT;',
  `
  -- An attachment's alt text, and when the archive saw it leave its message on Discord (ms; kept here with its file).
  ALTER TABLE attachments ADD COLUMN description TEXT;
  ALTER TABLE attachments ADD COLUMN removed_at INTEGER;
  `,
  // Discord's attachment flags (shared/media.ts ATTACHMENT_FLAG): a spoiler is marked here, not always by its name.
  'ALTER TABLE attachments ADD COLUMN flags INTEGER;',
  // The owner's Discord sidebar order (main/discord/guildOrder.ts), 0 = top; apart from guilds, as READY names it before sync stores them.
  'CREATE TABLE guild_order (guild_id TEXT PRIMARY KEY, position INTEGER NOT NULL);',
  storedBotAuthors,
  // The named group Settings → Rules lists a rule under; NULL = ungrouped.
  'ALTER TABLE rules ADD COLUMN list_group TEXT;',
  // Where a timed run's window ended (ms): its due time when each missed time runs, else when it ran. NULL: at.
  'ALTER TABLE rule_runs ADD COLUMN window_until INTEGER;',
  // Each timed action's unsettled window, attempts begun and next retry time.
  `CREATE TABLE rule_run_debts (run_id INTEGER NOT NULL REFERENCES rule_runs(id) ON DELETE CASCADE,
    action_id TEXT NOT NULL, since_ts INTEGER NOT NULL, timing TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL, PRIMARY KEY (run_id, action_id));`,
  // A provider is off until the owner adds it; a profile already in use keeps the ones that were on by default.
  keepDefaultProviders,
  'ALTER TABLE attachments ADD COLUMN stored_ext TEXT;',
  'ALTER TABLE attachments ADD COLUMN compressed_at INTEGER;',
  `
  ALTER TABLE attachments ADD COLUMN ts INTEGER;
  -- SNOWFLAKE_TIMESTAMP_SHIFT and DISCORD_EPOCH_MS from shared/discord.
  UPDATE attachments SET ts = COALESCE((SELECT m.ts FROM messages m WHERE m.id = attachments.message_id),
    (CAST(id AS INTEGER) >> 22) + 1420070400000);
  CREATE INDEX attachments_ts ON attachments(ts, id);
  `,
  // 1: an ephemeral reply (only its recipient sees it; history never lists it), kept through text retention.
  ephemeralMessages,
  // A pending download's failed attempts so far, and when it may next start (ms; NULL: now). See mediaQueue.ts.
  `
  ALTER TABLE attachments ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE attachments ADD COLUMN retry_at INTEGER;
  `,
  requeueLegacyDownloadFailures,
  pluginTableOwners,
  pluginNamespaces,
  reserveTableOwners,
  // Duplicate posting counts and newest-first hash lookups avoid scanning the archive per tile.
  'CREATE INDEX attachments_sha256 ON attachments(sha256, ts, id) WHERE sha256 IS NOT NULL;',
  addLinkMetadataSources,
  // Conversations: each message's link to the earlier message it continues (src/core/conversations), and the ranges to (re)link.
  `
  CREATE TABLE conversation_links (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, ts INTEGER NOT NULL,
    parent_id TEXT, kind TEXT NOT NULL, confidence REAL NOT NULL) WITHOUT ROWID;
  CREATE INDEX conversation_links_parent ON conversation_links(parent_id) WHERE parent_id IS NOT NULL;
  CREATE INDEX conversation_links_channel_ts ON conversation_links(channel_id, ts);
  CREATE TABLE conversation_link_queue (channel_id TEXT PRIMARY KEY, from_ts INTEGER NOT NULL, until_ts INTEGER NOT NULL) WITHOUT ROWID;
  `,
  // Who posted in each channel, how often and when last (search's from: names), kept by the messages table's triggers.
  // last_ts: the newest message seen; a deleted one leaves it.
  `
  CREATE TABLE channel_authors (channel_id TEXT NOT NULL, author_id TEXT NOT NULL, messages INTEGER NOT NULL, last_ts INTEGER NOT NULL,
    PRIMARY KEY (channel_id, author_id)) WITHOUT ROWID;
  INSERT INTO channel_authors SELECT channel_id, author_id, COUNT(*), MAX(ts) FROM messages GROUP BY channel_id, author_id;
  CREATE TRIGGER messages_channel_authors_ai AFTER INSERT ON messages BEGIN
    INSERT INTO channel_authors VALUES (NEW.channel_id, NEW.author_id, 1, NEW.ts)
      ON CONFLICT (channel_id, author_id) DO UPDATE SET messages = messages + 1, last_ts = MAX(last_ts, excluded.last_ts);
  END;
  CREATE TRIGGER messages_channel_authors_ad AFTER DELETE ON messages BEGIN
    UPDATE channel_authors SET messages = messages - 1 WHERE channel_id = OLD.channel_id AND author_id = OLD.author_id;
    DELETE FROM channel_authors WHERE channel_id = OLD.channel_id AND author_id = OLD.author_id AND messages <= 0;
  END;
  `,
  // Conversations: Jev's answers about a message's candidates (keyed by what was asked), and the owner's marks with their history.
  `
  CREATE TABLE conversation_judgments (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, ts INTEGER NOT NULL, input_key TEXT NOT NULL,
    model TEXT NOT NULL, responds REAL, relates TEXT, failed_at INTEGER, at INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE conversation_marks (message_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, mark TEXT NOT NULL, parent_id TEXT,
    conversation_of TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE conversation_mark_log (seq INTEGER PRIMARY KEY, message_id TEXT NOT NULL, mark TEXT, parent_id TEXT,
    replaced_parent_id TEXT, conversation_of TEXT NOT NULL, at INTEGER NOT NULL);
  `,
  // Candidate batches seek newest inferred links without scanning other kinds or sorting the archive.
  'CREATE INDEX conversation_links_kind_ts ON conversation_links(kind, ts DESC);',
  // A run past its rule's limit (shared/ruleLimit.ts): recorded with its actions skipped, not counted toward the limit.
  'ALTER TABLE rule_runs ADD COLUMN limited INTEGER NOT NULL DEFAULT 0;',
  // Who each message mentions (derive/mentions.ts), kept at ingest. Stored messages get the fill cursor (frozen key), which has the
  // background job read their payloads; a fresh profile stays without settings, so it still reads as new.
  `
  CREATE TABLE message_mentions (message_id TEXT NOT NULL, user_id TEXT NOT NULL, channel_id TEXT NOT NULL, author_id TEXT NOT NULL,
    ts INTEGER NOT NULL, PRIMARY KEY (message_id, user_id)) WITHOUT ROWID;
  CREATE INDEX message_mentions_user ON message_mentions(user_id, ts);
  INSERT INTO settings (key, value) SELECT 'archive.mentionFillAfterSeq', '0' WHERE EXISTS (SELECT 1 FROM messages);
  `,
  // Each message's role and @everyone/@here pings (derive/mentions.ts), kept at ingest. Stored messages get the mention fill
  // cursor (frozen key) back at the start, so the fill reads every payload for these; mention rows it re-derives stay as they are.
  `
  CREATE TABLE message_group_pings (message_id TEXT NOT NULL, target TEXT NOT NULL, channel_id TEXT NOT NULL, ts INTEGER NOT NULL,
    PRIMARY KEY (message_id, target)) WITHOUT ROWID;
  CREATE INDEX message_group_pings_target ON message_group_pings(target, ts);
  INSERT INTO settings (key, value) SELECT 'archive.mentionFillAfterSeq', '0' WHERE EXISTS (SELECT 1 FROM messages)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value;
  `,
  // Author-sorted reads, per-author channel ranking, covering notable lookups, and normalized owner reactions.
  ownReactionsAndIndexes,
  `CREATE TABLE automatic_posts (message_id TEXT PRIMARY KEY, posted_at INTEGER NOT NULL) WITHOUT ROWID;
   CREATE INDEX automatic_posts_time ON automatic_posts(posted_at);`,
  `CREATE TABLE automatic_post_attempts (at INTEGER NOT NULL);`,
];

/**
 * Download failures stored before attempts were counted (attempts 0) that a retry may pass go back in the queue, once;
 * DOWNLOAD_RETRIES_MAX bounds their retries. Failures since count attempts, so stay as they are.
 */
export function requeueLegacyDownloadFailures(db: Db): void {
  const failed = db.prepare("SELECT id, error FROM attachments WHERE status = 'failed' AND attempts = 0").all() as { id: string; error: string | null }[];
  const requeue = db.prepare("UPDATE attachments SET status = 'pending', retry_at = NULL WHERE id = ?");
  for (const f of failed) if (!finalDownloadError(f.error)) requeue.run(f.id);
}

/** Which plugin owns each plugin table (plugins/tableOwners.ts), seeded with the owners existing tables show. */
export function pluginTableOwners(db: Db): void {
  db.exec('CREATE TABLE plugin_tables (name TEXT PRIMARY KEY, plugin_id TEXT NOT NULL) WITHOUT ROWID');
  recordDerivableOwners(db);
}

/** Reserves each recorded table owner's id (plugins/tableOwners.ts): an id holding data, which plugin_tables no longer guards. */
export function reserveTableOwners(db: Db): void {
  db.exec('INSERT OR IGNORE INTO plugin_namespaces (plugin_id) SELECT DISTINCT plugin_id FROM plugin_tables');
}

/** The plugins that ran (plugins/tableOwners.ts), seeded with those whose data the archive holds. */
export function pluginNamespaces(db: Db): void {
  db.exec('CREATE TABLE plugin_namespaces (plugin_id TEXT PRIMARY KEY) WITHOUT ROWID');
  recordHolders(db);
}

/** Stores "on" for each provider declared on by default that a profile in use never switched. A new profile has stored no setting, and starts with none. */
export function keepDefaultProviders(db: Db, declared: readonly { id: string }[] = declaredProviders()): void {
  if (!db.prepare('SELECT 1 FROM settings LIMIT 1').get()) return;
  const row = db.prepare("SELECT value FROM settings WHERE key = 'ai'").get() as { value: string } | undefined;
  const stored: unknown = row ? JSON.parse(row.value) : {};
  const ai = isObj(stored) ? stored : {};
  const providers = isObj(ai['providers']) ? { ...ai['providers'] } : {};
  // Read as the declarations carried it then: the field decides nothing else now.
  const onByDefault = declared.filter((d) => (d as { enabledByDefault?: unknown }).enabledByDefault === true);
  const unset = onByDefault.filter(({ id }) => !isObj(providers[id]) || typeof providers[id]['enabled'] !== 'boolean');
  if (!unset.length) return;
  for (const { id } of unset) providers[id] = { ...(isObj(providers[id]) ? providers[id] : {}), enabled: true };
  db.prepare("INSERT INTO settings (key, value) VALUES ('ai', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ ...ai, providers }));
}

/** Keep bot identity after retention drops payloads; decode old payloads once during upgrade, never while counting. */
export function storedBotAuthors(db: Db): void {
  db.exec('ALTER TABLE users ADD COLUMN bot INTEGER NOT NULL DEFAULT 0;');
  const rows = db.prepare('SELECT author_id, raw_json FROM messages WHERE raw_json IS NOT NULL').iterate() as Iterable<{
    author_id: string;
    raw_json: string | Buffer;
  }>;
  const mark = db.prepare('UPDATE users SET bot = 1 WHERE id = ? AND bot = 0');
  const known = new Set<string>();
  for (const row of rows) {
    if (known.has(row.author_id)) continue;
    // A damaged legacy payload reads as none; another message may identify its author.
    if (parseRawJson<{ author?: { bot?: boolean } }>(row.raw_json)?.author?.bot !== true) continue;
    known.add(row.author_id);
  }
  // This driver forbids writes while an iterator is active; keep only the discovered ids until it finishes.
  for (const id of known) mark.run(id);
}

/** Message `m`'s payload as JSON text, NULL when none or damaged; frozen here for the seeding migrations (payloadSql may change). */
const MIGRATION_PAYLOAD_SQL = '(SELECT CASE WHEN json_valid(j) THEN j END FROM (SELECT msg_json(m.raw_json) AS j))';

/** Adds member roles, server roles and user server tags. Seeds from newest archived payloads; live events maintain them. */
export function discordNameStyles(db: Db): void {
  // openDb registers msg_json after migrating; a migration run elsewhere (tests) has none.
  db.function('msg_json', { deterministic: true }, (v: unknown) => rawJsonText(v as string | Buffer | null));
  db.exec(`
    ALTER TABLE members ADD COLUMN roles TEXT;
    CREATE TABLE roles (id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL,
                        color INTEGER NOT NULL, icon TEXT, unicode_emoji TEXT, raw_json TEXT NOT NULL);
    CREATE INDEX roles_guild ON roles (guild_id);
    ALTER TABLE users ADD COLUMN tag_guild_id TEXT;
    ALTER TABLE users ADD COLUMN tag TEXT;
    ALTER TABLE users ADD COLUMN tag_badge TEXT;
  `);
  // Latest live payload per server/author supplies roles. Temporary tables decode each payload once, avoiding repeated correlated subquery decoding.
  db.exec(`
    CREATE TEMP TABLE latest_roles AS
      SELECT l.guild_id, l.author_id, json_extract(${MIGRATION_PAYLOAD_SQL}, '$.member.roles') AS roles
      FROM (SELECT c.guild_id, m.author_id, MAX(m.seq) AS seq FROM messages m JOIN channels c ON c.id = m.channel_id
            WHERE m.arrived_via = 'gateway' AND c.guild_id IS NOT NULL GROUP BY c.guild_id, m.author_id) l
      JOIN messages m ON m.seq = l.seq;
    CREATE UNIQUE INDEX temp.latest_roles_key ON latest_roles (guild_id, author_id);
    UPDATE members SET roles = (SELECT roles FROM latest_roles r WHERE r.guild_id = members.guild_id AND r.author_id = members.user_id);
    DROP TABLE latest_roles;
    CREATE TEMP TABLE latest_tags AS
      SELECT author_id, json_extract(g, '$.identity_guild_id') AS guild_id, json_extract(g, '$.tag') AS tag, json_extract(g, '$.badge') AS badge
      FROM (SELECT l.author_id, json_extract(${MIGRATION_PAYLOAD_SQL}, '$.author.primary_guild') AS g
            FROM (SELECT author_id, MAX(seq) AS seq FROM messages GROUP BY author_id) l JOIN messages m ON m.seq = l.seq)
      WHERE json_extract(g, '$.identity_enabled') IS NOT 0 AND json_extract(g, '$.tag') IS NOT NULL AND json_extract(g, '$.identity_guild_id') IS NOT NULL;
    CREATE UNIQUE INDEX temp.latest_tags_key ON latest_tags (author_id);
    UPDATE users SET (tag_guild_id, tag, tag_badge) = (SELECT guild_id, tag, badge FROM latest_tags t WHERE t.author_id = users.id)
      WHERE id IN (SELECT author_id FROM latest_tags);
    DROP TABLE latest_tags;
  `);
}

/** Discord's ephemeral message flag (MESSAGE_FLAG.ephemeral), frozen for this migration. */
const EPHEMERAL_FLAG = 64;

/** Keeps Discord's ephemeral flag outside raw_json, which text retention removes; seeded from stored payloads. */
export function ephemeralMessages(db: Db): void {
  db.exec('ALTER TABLE messages ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0;');
  const rows = db.prepare('SELECT seq, raw_json FROM messages WHERE raw_json IS NOT NULL').iterate() as Iterable<{ seq: number; raw_json: string | Buffer }>;
  const found: number[] = [];
  for (const row of rows) {
    // A damaged legacy payload reads as none.
    const flags = parseRawJson<{ flags?: unknown }>(row.raw_json)?.flags;
    if (typeof flags === 'number' && (flags & EPHEMERAL_FLAG) !== 0) found.push(row.seq);
  }
  // This driver forbids writes while an iterator is active.
  const mark = db.prepare('UPDATE messages SET ephemeral = 1 WHERE seq = ?');
  for (const seq of found) mark.run(seq);
}

/** Adds server features, display-name styles and avatar decorations. Seeds each author from the newest payload. */
export function discordNameEffects(db: Db): void {
  db.function('msg_json', { deterministic: true }, (v: unknown) => rawJsonText(v as string | Buffer | null));
  db.exec(`
    ALTER TABLE guilds ADD COLUMN features TEXT;
    ALTER TABLE users ADD COLUMN name_style TEXT;
    ALTER TABLE users ADD COLUMN decoration TEXT;
    CREATE TEMP TABLE latest_author AS
      SELECT l.author_id, json_extract(${MIGRATION_PAYLOAD_SQL}, '$.author.display_name_styles') AS style,
             json_extract(${MIGRATION_PAYLOAD_SQL}, '$.author.avatar_decoration_data.asset') AS decoration
      FROM (SELECT author_id, MAX(seq) AS seq FROM messages GROUP BY author_id) l JOIN messages m ON m.seq = l.seq;
    CREATE UNIQUE INDEX temp.latest_author_key ON latest_author (author_id);
    UPDATE users SET (name_style, decoration) = (SELECT style, decoration FROM latest_author a WHERE a.author_id = users.id)
      WHERE id IN (SELECT author_id FROM latest_author);
    DROP TABLE latest_author;
  `);
}

/** Rewrites every stored rule to v4 so SQL readers see one shape, independent of installed plugin kinds. */
export function migrateRuleSpecs(db: Db): void {
  const rows = db.prepare('SELECT id, spec, builtin FROM rules').all() as {
    id: number;
    spec: string;
    builtin: string | null;
  }[];
  const update = db.prepare('UPDATE rules SET spec = ? WHERE id = ?');
  for (const row of rows) update.run(JSON.stringify(upgradeRuleSpec(row.spec, row.builtin)), row.id);
}

/** Keeps Ollama's address, which left the AI settings for the Ollama plugin, in builds without it. Frozen key names. */
export function parkOllamaSettings(db: Db): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'ai'").get() as { value: string } | undefined;
  const ai: unknown = row ? JSON.parse(row.value) : null;
  if (!ai || typeof ai !== 'object' || Array.isArray(ai)) return;
  const { ollamaUrl, ...rest } = ai as Record<string, unknown>;
  if (ollamaUrl === undefined) return;
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('legacy.ollamaSettings', ?)").run(JSON.stringify({ ollamaUrl }));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'ai'").run(JSON.stringify(rest));
}

/** Preserve extracted preferences even in builds without Summaries. Frozen key names. */
export function parkSummarySettings(db: Db): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'ai'").get() as { value: string } | undefined;
  const ai: unknown = row ? JSON.parse(row.value) : null;
  if (!ai || typeof ai !== 'object' || Array.isArray(ai)) return;
  const { skipObviousFiller, jevRouting, ...rest } = ai as Record<string, unknown>;
  if (skipObviousFiller === undefined && jevRouting === undefined) return;
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('legacy.summarySettings', ?)")
    .run(JSON.stringify({ skipObviousFiller, jevRouting }));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'ai'").run(JSON.stringify(rest));
}

/** Adds hot-path indexes and the normalized own_reactions table, seeded once from stored payloads. */
export function ownReactionsAndIndexes(db: Db): void {
  db.exec(`
    CREATE INDEX messages_author_ts ON messages(author_id, ts);
    CREATE INDEX channel_authors_author ON channel_authors(author_id, messages DESC, last_ts DESC);
    CREATE INDEX jev_judgments_subject_msg ON jev_judgments(subject, message_id, label, value);
    DROP INDEX IF EXISTS jev_judgments_subject;
    CREATE TABLE own_reactions (
      message_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      emoji_key TEXT NOT NULL,
      emoji_id TEXT,
      emoji_name TEXT NOT NULL,
      animated INTEGER NOT NULL DEFAULT 0,
      ts INTEGER NOT NULL,
      PRIMARY KEY (message_id, emoji_key)
    ) WITHOUT ROWID;
    CREATE INDEX own_reactions_ts ON own_reactions(ts DESC, channel_id, emoji_id, emoji_name, animated);
    CREATE TRIGGER messages_own_reactions_ad AFTER DELETE ON messages BEGIN
      DELETE FROM own_reactions WHERE message_id = OLD.id;
    END;
    CREATE TRIGGER messages_own_reactions_prune AFTER UPDATE OF pruned_at ON messages WHEN NEW.pruned_at IS NOT NULL BEGIN
      DELETE FROM own_reactions WHERE message_id = OLD.id;
    END;
  `);
  const rows = db.prepare(
    `SELECT id, channel_id, ts, raw_json FROM messages
     WHERE raw_json IS NOT NULL AND (typeof(raw_json) = 'blob' OR instr(raw_json, '"reactions"') > 0)`,
  ).iterate() as Iterable<{ id: string; channel_id: string; ts: number; raw_json: string | Buffer }>;
  const found: [string, string, string, string | null, string, number, number][] = [];
  for (const row of rows) {
    // Skip JSON.parse for decompressed payloads without owner reactions; damaged payloads read as none.
    const text = rawJsonText(row.raw_json);
    if (!text || !text.includes('"reactions"') || !text.includes('"me"')) continue;
    const reactions = parseRawJson<{ reactions?: unknown }>(text)?.reactions;
    if (!Array.isArray(reactions)) continue;
    for (const r of reactions as { me?: unknown; emoji?: { id?: unknown; name?: unknown; animated?: unknown } }[]) {
      if (r?.me !== true || !r.emoji || typeof r.emoji.name !== 'string') continue;
      const emojiId = typeof r.emoji.id === 'string' && r.emoji.id ? r.emoji.id : null;
      found.push([row.id, row.channel_id, emojiId ?? r.emoji.name, emojiId, r.emoji.name, r.emoji.animated === true ? 1 : 0, row.ts]);
    }
  }
  // This driver forbids writes while an iterator is active.
  const insert = db.prepare(
    'INSERT OR IGNORE INTO own_reactions (message_id, channel_id, emoji_key, emoji_id, emoji_name, animated, ts) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const item of found) insert.run(...item);
}
