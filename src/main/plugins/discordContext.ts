// Exposes embedded-session reads to all plugins. Writes require declared permission in types/runtime and an unlocked posting state.
// Every call must be a route the live client itself sends (discordRoutes.ts); automatic actions are spaced like a person's.
import { isObj } from '@shared/normalize';
import { sleep } from '@shared/async';
import type { PluginDescriptor } from '@shared/bundledTypes';
import type { GuildEmoji } from '@shared/emoji';
import type { DiscordClient, DiscordQuery, DiscordReader, RequestOptions, WriteOptions } from '../discord/client';
import type { GuildEmojiIndex } from '../discord/guildEmojis';
import { assertPluginRoute, isMessagePost } from './discordRoutes';
import { postingClient, type PostingGate } from './posting';

/** Posting on the owner's behalf: writes aren't paced, so a post's one wait is this pause. */
export interface AutomaticPosting {
  /** Waits the owner's automatic-post pause (Settings → Archive), randomized. Call once per post, before its first write. */
  humanPause(): Promise<void>;
}

/** The Discord client plugin `D` gets: writes only when it declares `discord: { write: true }`. */
export type PluginDiscord<D extends PluginDescriptor> = D extends { discord: { write: true } } ? DiscordClient & AutomaticPosting : DiscordReader;

/** What the host hands every plugin's Discord services. */
export interface PluginDiscordDeps {
  /** Paced: plugin reads are background work. */
  paced: DiscordClient;
  /** Not held back: an automatic post waits only for its humanPause. */
  prompt: DiscordClient;
  humanPause(): Promise<void>;
  /** Writes refuse with PostingLocked while posting is locked, reactions and acks excepted (./posting.ts). */
  posting: PostingGate;
  /** Shared by every plugin: one automatic action at a time, each a pause after the last. */
  spacer: ActionSpacer;
  claimPost(): Promise<void>;
  posted(messageId: string): void;
}

/** Spaces automatic actions (posts, edits, deletes, reactions) across all plugins: each waits `gap` after the previous one. */
export class ActionSpacer {
  private last = Number.NEGATIVE_INFINITY;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly gap: () => Promise<number>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Resolves when the next action may go, and counts it as gone. */
  turn(): Promise<void> {
    const mine = this.queue.then(async () => {
      const wait = this.last + (await this.gap()) - this.now();
      if (wait > 0) await sleep(wait);
      this.last = this.now();
    });
    this.queue = mine.catch(() => undefined);
    return mine;
  }
}

/** Parts of one action, sent straight after it as the client sends them: an attachment slot, a read ack. */
const ACTION_PART = /^channels\/\d+\/(attachments|messages\/\d+\/ack)$/;

/** `client` checking each route plugins may call, and waiting its turn before each action. Read per call: a plugin without Discord never touches them. */
function pluginRoutes(lane: () => DiscordClient, spacer: () => ActionSpacer, claimPost: () => Promise<void>): DiscordClient {
  const checked = <T>(method: Parameters<typeof assertPluginRoute>[0], path: string, send: () => Promise<T>, action = true): Promise<T> => {
    try {
      assertPluginRoute(method, path);
    } catch (err) {
      return Promise.reject(err);
    }
    if (!action) return send();
    return spacer().turn().then(async () => {
      // The route allowlist admits only reaction additions for PUT. Retries inside the client share the claim.
      if (method === 'PUT' || (method === 'POST' && isMessagePost(path))) await claimPost();
      return send();
    });
  };
  return {
    get: <T>(path: string, query?: DiscordQuery, opts?: RequestOptions) => checked('GET', path, () => lane().get<T>(path, query, opts), false),
    post: <T>(path: string, json: unknown, opts?: WriteOptions) => checked('POST', path, () => lane().post<T>(path, json, opts), !ACTION_PART.test(path)),
    postOnce: <T>(path: string, json: unknown, opts?: WriteOptions) => checked('POST', path, () => lane().postOnce<T>(path, json, opts), !ACTION_PART.test(path)),
    put: (path, opts) => checked('PUT', path, () => lane().put(path, opts)),
    putJson: <T>(path: string, json: unknown, opts?: WriteOptions) => checked('PUT', path, () => lane().putJson<T>(path, json, opts)),
    patch: <T>(path: string, json: unknown, opts?: WriteOptions) => checked('PATCH', path, () => lane().patch<T>(path, json, opts)),
    delete: (path, opts) => checked('DELETE', path, () => lane().delete(path, opts)),
    // Bytes to the slot Discord handed out for an attachment; no Discord credentials go there.
    upload: (url, bytes) => lane().upload(url, bytes),
  };
}

/** Custom emojis, per server. */
export interface GuildEmojis {
  /** Every server's the gateway reported, grouped by server. */
  all(): GuildEmoji[];
  /** One server's usable ones, fetched through the session when the gateway didn't report them. */
  forGuild(guildId: string): Promise<GuildEmoji[]>;
}

/** Plugin `plugin`'s view of Discord: only `get` unless it declares Discord writes; no member reaches the API itself. */
export function pluginDiscord<D extends PluginDescriptor>(plugin: D, d: PluginDiscordDeps): PluginDiscord<D> {
  const routed = pluginRoutes(() => d.paced, () => d.spacer, () => d.claimPost());
  const reader: DiscordReader = { get: <T>(path: string, query?: DiscordQuery) => routed.get<T>(path, query) };
  if (plugin.discord?.write !== true) return reader as PluginDiscord<D>;
  const writer = postingClient(pluginRoutes(() => d.prompt, () => d.spacer, () => d.claimPost()), d.posting);
  const post = async <T>(method: 'post' | 'postOnce', path: string, json: unknown, opts?: WriteOptions): Promise<T> => {
    const result = await writer[method]<T>(path, json, opts);
    if (isMessagePost(path) && isObj(result) && typeof result['id'] === 'string') d.posted(result['id']);
    return result;
  };
  const client: DiscordClient & AutomaticPosting = {
    ...reader,
    post: <T>(path: string, json: unknown, opts?: WriteOptions) => post<T>('post', path, json, opts),
    postOnce: <T>(path: string, json: unknown, opts?: WriteOptions) => post<T>('postOnce', path, json, opts),
    put: (path, opts) => writer.put(path, opts),
    putJson: <T>(path: string, json: unknown, opts?: WriteOptions) => writer.putJson<T>(path, json, opts),
    patch: <T>(path: string, json: unknown, opts?: WriteOptions) => writer.patch<T>(path, json, opts),
    delete: (path, opts) => writer.delete(path, opts),
    upload: (uploadUrl, bytes) => writer.upload(uploadUrl, bytes),
    humanPause: () => d.humanPause(),
  };
  return client as PluginDiscord<D>;
}

/** `index` read through `api`, the reader every plugin has. */
export const guildEmojis = (index: Pick<GuildEmojiIndex, 'all' | 'forGuild'>, api: DiscordReader): GuildEmojis => ({
  all: () => index.all(),
  forGuild: (guildId) => index.forGuild(api, guildId),
});
