// Discord's REST API as the app and plugins use it, through the embedded client's session (law 3); DiscordApi implements it.

/** A query string's values; undefined ones are left out. */
export type DiscordQuery = Record<string, string | number | undefined>;

/** Supplies per-call X-Context-Properties, never captured session context. Missing location uses the client’s empty object. */
export interface RequestContext {
  location?: string;
}

/** One request's own options. */
export interface RequestOptions {
  /** A native read that does not retry server failures; route/global 429 handling remains shared. */
  retryServerErrors?: false;
  /** Run just before each attempt is sent, after any queue wait; throwing aborts the request unsent. */
  guard?: () => void | Promise<void>;
  /** Synchronous final check after all async guards, immediately before captured headers are attached. */
  verify?: () => void;
}

/** One write's own options. */
export interface WriteOptions extends RequestOptions {
  /** Sent as X-Context-Properties, as the client sends it for this action. */
  context?: RequestContext;
  /** Discord can't deduplicate it: a rate limit is retried, never a server error (which may have applied). */
  once?: boolean;
  /** No attempt starts past this (ms since the epoch), as the caller stops waiting: a longer wait Discord states is refused at once. */
  answerBy?: number;
}

/** X-Context-Properties as the client builds it: base64 of the JSON `{location}`, or of `{}` without one. */
export const contextProperties = (c: RequestContext): string =>
  Buffer.from(JSON.stringify(c.location === undefined ? {} : { location: c.location })).toString('base64');

/** Reads, relative to /api/v9/; serialized per route, and single-flight + paced unless this is DiscordApi.prompt. */
export interface DiscordReader {
  get<T>(path: string, query?: DiscordQuery, opts?: RequestOptions): Promise<T>;
}

/** Writes, relative to /api/v9/ (upload excepted); serialized per route and honoring Discord rate limits. */
export interface DiscordWriter {
  /** Retries 429/5xx, so a body that must not apply twice carries a nonce Discord enforces. `json` undefined sends no body. */
  post<T>(path: string, json: unknown, opts?: WriteOptions): Promise<T>;
  /** For a body Discord can't deduplicate (no nonce): retries a rate limit, never a server error. `json` undefined sends no body. */
  postOnce<T>(path: string, json: unknown, opts?: WriteOptions): Promise<T>;
  /** Without a body (adding a reaction); resolves with Discord's answer, unchecked, if it sent one. */
  put(path: string, opts?: WriteOptions): Promise<unknown>;
  /** PUTs a JSON body that sets a whole state (a poll vote), so a retry can't apply it twice. */
  putJson<T>(path: string, json: unknown, opts?: WriteOptions): Promise<T>;
  patch<T>(path: string, json: unknown, opts?: WriteOptions): Promise<T>;
  /** Resolves with Discord's answer, unchecked, if it sent one (a closed DM's channel). */
  delete(path: string, opts?: WriteOptions): Promise<unknown>;
  /** PUTs bytes to an upload URL Discord handed out; no Discord credentials are sent there. */
  upload(uploadUrl: string, bytes: Buffer): Promise<void>;
}

/** Reads and writes. */
export interface DiscordClient extends DiscordReader, DiscordWriter {}
