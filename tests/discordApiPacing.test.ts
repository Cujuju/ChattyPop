// Discord requests serialize. Prompt requests precede waiting paced requests; paced requests preserve order. Automatic posts wait once using the configured pause and jitter.
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discordPage } from './helpers';

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }));

const { DiscordApi } = await import('../src/main/discord/api');
const { Pace } = await import('../src/main/sync/pace');
const { normalizeArchiveSettings, automaticPostPauseRange, AUTOMATIC_POST_PAUSE_MIN_S, AUTOMATIC_POST_PAUSE_MAX_S } = await import('../src/shared/archiveSettings');

/** A pace far longer than the test could wait by accident. */
const PACE_MS = 60_000;

let sent: string[];
let api: InstanceType<typeof DiscordApi>;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  const page = {
    isDestroyed: () => false,
    // The page world's fetch: records the URL the script asks for and answers 200 with an empty JSON object.
    evaluate: async (script: string) => {
      sent.push(/fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!);
      return { status: 200, headers: {}, body: '{}' };
    },
  };
  const capture = { current: { authorization: 'token', extra: {} }, invalidate: () => undefined, own: () => () => undefined };
  api = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: PACE_MS, mediaMs: 0, jitter: 0 }));
});
afterEach(() => vi.useRealTimers());

describe('Discord request pacing', () => {
  it('sends prompt requests ahead of a paced one not yet sent, in order, and paces the rest', async () => {
    const sync = api.get('channels/1/messages');
    const profile = api.prompt.get('users/2/profile');
    const note = api.prompt.get('users/@me/notes/2');
    const after = api.get('channels/3/messages');

    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([profile, note]);
    // Asked before the sync request went out, both reads go ahead of it, without the pace.
    expect(sent).toEqual(['users/2/profile', 'users/@me/notes/2']);

    // Each paced request waits a full pace after the request before it, in the order asked.
    await vi.advanceTimersByTimeAsync(PACE_MS - 1);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await sync;
    await vi.advanceTimersByTimeAsync(PACE_MS);
    await after;
    expect(sent.slice(2)).toEqual(['channels/1/messages', 'channels/3/messages']);
  });

  it('sends a read about people ahead of paced requests still waiting for their pace, then paces the rest in order', async () => {
    const first = api.get('channels/1/messages');
    await vi.advanceTimersByTimeAsync(0);
    await first;
    const second = api.get('channels/2/messages');
    const third = api.get('channels/3/messages');
    await vi.advanceTimersByTimeAsync(PACE_MS / 2);

    // Asked mid-pace: it goes out now, ahead of both waiting requests.
    const profile = api.prompt.get('users/4/profile');
    await vi.advanceTimersByTimeAsync(0);
    await profile;
    expect(sent).toEqual(['channels/1/messages', 'users/4/profile']);

    // The waiting requests keep their order, each a full pace after the request before it.
    await vi.advanceTimersByTimeAsync(PACE_MS - 1);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await second;
    await vi.advanceTimersByTimeAsync(PACE_MS);
    await third;
    expect(sent.slice(2)).toEqual(['channels/2/messages', 'channels/3/messages']);
  });

  it('keeps paced work single-flight and same-route prompt requests serialized while letting unrelated prompt routes run concurrently', async () => {
    let pacedInFlight = 0, maxPaced = 0;
    let sameRouteInFlight = 0, maxSameRoute = 0;
    let distinctPromptInFlight = 0, maxDistinctPrompt = 0;
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
        if (path.startsWith('paced/')) maxPaced = Math.max(maxPaced, ++pacedInFlight);
        else if (path === 'channels/1/messages') maxSameRoute = Math.max(maxSameRoute, ++sameRouteInFlight);
        else maxDistinctPrompt = Math.max(maxDistinctPrompt, ++distinctPromptInFlight);
        await new Promise((r) => setTimeout(r, 20));
        if (path.startsWith('paced/')) pacedInFlight--;
        else if (path === 'channels/1/messages') sameRouteInFlight--;
        else distinctPromptInFlight--;
        return { status: 200, headers: {}, body: '{}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const slow = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 0, mediaMs: 0, jitter: 0 }));
    const all = Promise.all([
      slow.get('paced/a'),
      slow.get('paced/b'),
      slow.prompt.post('channels/1/messages', { content: '1' }),
      slow.prompt.post('channels/1/messages', { content: '2' }),
      slow.prompt.postOnce('channels/1/typing', undefined),
      slow.prompt.get('users/2/profile'),
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    await all;
    expect(maxPaced).toBe(1);
    expect(maxSameRoute).toBe(1);
    expect(maxDistinctPrompt).toBe(2);
  });

  it('does not block a prompt send behind an in-flight paced request or its 429 retry wait', async () => {
    let getAttempts = 0;
    const order: string[] = [];
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
        if (path === 'channels/2/messages') {
          await new Promise((r) => setTimeout(r, 50));
          if (++getAttempts === 1) return { status: 429, headers: { 'retry-after': '10' }, body: '{"retry_after":10}' };
          order.push('paced-done');
          return { status: 200, headers: {}, body: '[]' };
        }
        await new Promise((r) => setTimeout(r, 20));
        order.push('prompt-done');
        return { status: 200, headers: {}, body: '{"id":"1"}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const concurrent = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    const backfill = concurrent.get('channels/2/messages');
    await vi.advanceTimersByTimeAsync(60); // paced GET received 429 and is waiting 10s
    const send = concurrent.prompt.post('channels/1/messages', { content: 'hi' });
    await vi.advanceTimersByTimeAsync(25);
    await send;
    expect(order).toEqual(['prompt-done']);
    await vi.advanceTimersByTimeAsync(15_000);
    await backfill;
    expect(order).toEqual(['prompt-done', 'paced-done']);
  });

  it('keeps paced work going while prompt requests sit out a wait Discord stated, and yields once it passes', async () => {
    const RETRY_S = 300;
    const RENAME_MS = 5000;
    const order: string[] = [];
    let limited = true;
    const evaluate = async (script: string) => {
      const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
      order.push(path);
      if (path !== 'channels/9') return { status: 200, headers: {}, body: '{}' };
      if (!limited) {
        await new Promise((resolve) => setTimeout(resolve, RENAME_MS));
        order.push('renamed');
        return { status: 200, headers: {}, body: '{}' };
      }
      limited = false;
      return { status: 429, headers: { 'retry-after': String(RETRY_S) }, body: '{}' };
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const waiting = new DiscordApi(() => discordPage(evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    // The second rename waits behind the first on the same route.
    const renames = Promise.all([waiting.prompt.patch('channels/9', { name: 'a' }), waiting.prompt.patch('channels/9', { name: 'b' })]);
    // Queued before the wait is known: the wait itself must let them go.
    const pages = Promise.all([1, 2, 3].map((n) => waiting.get(`channels/${n}/messages`)));
    await vi.advanceTimersByTimeAsync(4000);
    expect(order).toEqual(['channels/9', 'channels/1/messages', 'channels/2/messages', 'channels/3/messages']);
    await vi.advanceTimersByTimeAsync((RETRY_S - 4) * 1000);
    const later = waiting.get('channels/4/messages');
    await vi.advanceTimersByTimeAsync(3 * RENAME_MS);
    await Promise.all([renames, pages, later]);
    expect(order.slice(4)).toEqual(['channels/9', 'renamed', 'channels/9', 'renamed', 'channels/4/messages']);
  });

  it('keeps same-route writes in FIFO order across retries so a retry cannot overwrite a newer edit', async () => {
    const applied: string[] = [];
    let first429 = true;
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const req = JSON.parse(/const q = (\{.*\});/.exec(script)![1]!) as { body?: { text?: string } };
        const content = (JSON.parse(req.body?.text ?? '{}') as { content?: string }).content ?? '';
        if (content === 'edit-1' && first429) {
          first429 = false;
          return { status: 429, headers: { 'retry-after': '2' }, body: '{"retry_after":2}' };
        }
        applied.push(content);
        return { status: 200, headers: {}, body: '{}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const ordered = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 0, mediaMs: 0, jitter: 0 }));
    const first = ordered.prompt.patch('channels/1/messages/100', { content: 'edit-1' });
    const second = ordered.prompt.patch('channels/1/messages/100', { content: 'edit-2' });
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([first, second]);
    expect(applied).toEqual(['edit-1', 'edit-2']);
  });

  it('yields paced retries while a prompt request is active and waits a full pace after it finishes', async () => {
    let getAttempts = 0;
    let releaseProfile!: () => void;
    const events: string[] = [];
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
        if (path === 'channels/2/messages') {
          if (++getAttempts === 1) return { status: 429, headers: { 'retry-after': '1' }, body: '{"retry_after":1}' };
          events.push('paced-retry');
          return { status: 200, headers: {}, body: '[]' };
        }
        events.push('profile-start');
        await new Promise<void>((r) => { releaseProfile = r; });
        events.push('profile-end');
        return { status: 200, headers: {}, body: '{}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const yielding = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: PACE_MS, mediaMs: 0, jitter: 0 }));
    const backfill = yielding.get('channels/2/messages');
    await vi.advanceTimersByTimeAsync(0); // Attempt 1 hits 429 (1s wait)
    const profile = yielding.prompt.get('users/9/profile');
    await vi.advanceTimersByTimeAsync(5000); // Well past 1s retry-after while profile is still in flight
    expect(events).toEqual(['profile-start']);
    releaseProfile();
    await vi.advanceTimersByTimeAsync(PACE_MS - 1);
    await profile;
    expect(events).toEqual(['profile-start', 'profile-end']);
    await vi.advanceTimersByTimeAsync(1);
    await backfill;
    expect(events).toEqual(['profile-start', 'profile-end', 'paced-retry']);
  });

  it('does not deadlock when a prompt write queues behind a retrying paced write on the same route', async () => {
    let first429 = true;
    const applied: string[] = [];
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const req = JSON.parse(/const q = (\{.*\});/.exec(script)![1]!) as { body?: { text?: string } };
        const content = (JSON.parse(req.body?.text ?? '{}') as { content?: string }).content ?? '';
        if (content === 'paced-write' && first429) {
          first429 = false;
          return { status: 429, headers: { 'retry-after': '1' }, body: '{"retry_after":1}' };
        }
        applied.push(content);
        return { status: 200, headers: {}, body: '{}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const both = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    const paced = both.post('channels/1/messages', { content: 'paced-write' });
    await vi.advanceTimersByTimeAsync(0); // paced write hits 429 and enters retry wait while holding the route
    const prompt = both.prompt.post('channels/1/messages', { content: 'prompt-write' });
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([paced, prompt]);
    expect(applied).toEqual(['paced-write', 'prompt-write']);
  });

  it('yields a paced retry if a prompt request starts while the retry async guard is pending', async () => {
    let getAttempts = 0;
    let releaseGuard!: () => void;
    let releaseProfile!: () => void;
    const events: string[] = [];
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
        if (path === 'channels/2/messages') {
          if (++getAttempts === 1) return { status: 429, headers: { 'retry-after': '1' }, body: '{"retry_after":1}' };
          events.push('paced-retry');
          return { status: 200, headers: {}, body: '[]' };
        }
        events.push('profile-start');
        await new Promise<void>((r) => { releaseProfile = r; });
        events.push('profile-end');
        return { status: 200, headers: {}, body: '{}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const guarded = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    let guardCalls = 0;
    const backfill = guarded.get('channels/2/messages', {}, {
      guard: async () => {
        if (++guardCalls === 2) await new Promise<void>((r) => { releaseGuard = r; });
      },
    });
    await vi.advanceTimersByTimeAsync(1000); // Attempt 1 hits 429, attempt 2 enters async guard
    const profile = guarded.prompt.get('users/9/profile');
    await vi.advanceTimersByTimeAsync(0);
    releaseGuard();
    await vi.advanceTimersByTimeAsync(0);
    // Paced retry must NOT dispatch while profile is still active.
    expect(events).toEqual(['profile-start']);
    releaseProfile();
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([profile, backfill]);
    expect(events).toEqual(['profile-start', 'profile-end', 'paced-retry']);
  });

  it('does not deadlock on same-route read when prompt GET queues while paced GET is in its async guard', async () => {
    let releaseGuard!: () => void;
    const order: string[] = [];
    const page = {
      isDestroyed: () => false,
      evaluate: async () => {
        order.push('fetch');
        return { status: 200, headers: {}, body: '[]' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const apiSame = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    const paced = apiSame.get('channels/2/messages', {}, { guard: () => new Promise<void>((r) => { releaseGuard = r; }) });
    await vi.advanceTimersByTimeAsync(0); // paced GET now holds route inside async guard
    const prompt = apiSame.prompt.get('channels/2/messages');
    releaseGuard();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all([paced, prompt]);
    expect(order).toHaveLength(2);
  });

  it('enforces the full pace gap when a prompt starts and finishes during a paced retry async guard', async () => {
    let getAttempts = 0;
    let releaseGuard!: () => void;
    let retryAt = 0;
    let profileAt = 0;
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
        if (path === 'channels/2/messages') {
          if (++getAttempts === 1) return { status: 429, headers: { 'retry-after': '1' }, body: '{"retry_after":1}' };
          retryAt = Date.now();
          return { status: 200, headers: {}, body: '[]' };
        }
        profileAt = Date.now();
        return { status: 200, headers: {}, body: '{}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const guarded = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    let guardCalls = 0;
    const backfill = guarded.get('channels/2/messages', {}, {
      guard: async () => {
        if (++guardCalls === 2) await new Promise<void>((r) => { releaseGuard = r; });
      },
    });
    await vi.advanceTimersByTimeAsync(1000); // Attempt 1 hits 429; attempt 2 enters async guard
    // Prompt starts AND finishes while attempt 2's guard is still pending.
    await guarded.prompt.get('users/9/profile');
    releaseGuard();
    await vi.advanceTimersByTimeAsync(999);
    expect(retryAt).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await backfill;
    expect(retryAt - profileAt).toBeGreaterThanOrEqual(1000);
  });

  it('keeps the full pace gap even when a prompt triggers a short global 429 during a paced retry async guard', async () => {
    let getAttempts = 0;
    let releaseGuard!: () => void;
    let retryAt = 0;
    let promptDoneAt = 0;
    const page = {
      isDestroyed: () => false,
      evaluate: async (script: string) => {
        const path = /fetch\("https:\/\/discord\.com\/api\/v9\/([^"?]+)/.exec(script)![1]!;
        if (path === 'channels/2/messages') {
          if (++getAttempts === 1) return { status: 429, headers: { 'retry-after': '1' }, body: '{"retry_after":1}' };
          retryAt = Date.now();
          return { status: 200, headers: {}, body: '[]' };
        }
        return { status: 429, headers: { 'x-ratelimit-global': 'true', 'retry-after': '0.05' }, body: '{"global":true,"retry_after":0.05}' };
      },
    };
    const capture = { current: { authorization: 'token', extra: {} }, sessionGeneration: 1, invalidate: () => undefined, own: () => () => undefined };
    const guarded = new DiscordApi(() => discordPage(page.evaluate) as never, capture as never, async () => ({ apiMs: 1000, mediaMs: 0, jitter: 0 }));
    let guardCalls = 0;
    const backfill = guarded.get('channels/2/messages', {}, {
      guard: async () => {
        if (++guardCalls === 2) await new Promise<void>((r) => { releaseGuard = r; });
      },
    });
    await vi.advanceTimersByTimeAsync(1000); // Attempt 1 hits 429; attempt 2 enters async guard
    // Prompt exhausts retries with a 50ms global 429 while attempt 2's guard is pending.
    const promptFail = guarded.prompt.get('users/9/profile').catch(() => { promptDoneAt = Date.now(); });
    await vi.advanceTimersByTimeAsync(200);
    await promptFail;
    releaseGuard();
    await vi.advanceTimersByTimeAsync(999);
    expect(retryAt).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await backfill;
    expect(retryAt - promptDoneAt).toBeGreaterThanOrEqual(1000);
  });
});

describe('owner writes', () => {
  it('sends a write on the prompt lane ahead of a paced request waiting for its pace', async () => {
    const first = api.get('channels/1/messages');
    await vi.advanceTimersByTimeAsync(0);
    await first;
    const waiting = api.get('channels/2/messages');
    const message = api.prompt.post('channels/9/messages', { content: 'hi' });
    await vi.advanceTimersByTimeAsync(0);
    await message;
    expect(sent).toEqual(['channels/1/messages', 'channels/9/messages']);
    await vi.advanceTimersByTimeAsync(PACE_MS);
    await waiting;
  });
});

describe('automatic post pause', () => {
  const SETTING_S = 3;
  const paceWith = (automaticPostPauseS: unknown) => new Pace({ call: async () => ({ automaticPostPauseS }) } as never);
  /** How long humanPause waits with Math.random() returning `r`. */
  const pauseWith = async (r: number): Promise<number> => {
    vi.spyOn(Math, 'random').mockReturnValue(r);
    const pace = paceWith(SETTING_S);
    let done = false;
    const start = Date.now();
    void pace.humanPause().then(() => (done = true));
    while (!done) await vi.advanceTimersByTimeAsync(1);
    vi.restoreAllMocks();
    return Date.now() - start;
  };

  it('waits the setting ± its jitter, the range Settings shows', async () => {
    const range = automaticPostPauseRange(SETTING_S);
    expect(range.min).toBeCloseTo(1.95);
    expect(range.max).toBeCloseTo(4.05);
    expect(await pauseWith(0)).toBeCloseTo(range.min * 1000, -1);
    expect(await pauseWith(1)).toBeCloseTo(range.max * 1000, -1);
  });

  it('keeps the setting within its bounds, so a post never goes out within milliseconds', () => {
    expect(normalizeArchiveSettings({ automaticPostPauseS: 0 }).automaticPostPauseS).toBe(AUTOMATIC_POST_PAUSE_MIN_S);
    expect(normalizeArchiveSettings({ automaticPostPauseS: 3600 }).automaticPostPauseS).toBe(AUTOMATIC_POST_PAUSE_MAX_S);
    expect(normalizeArchiveSettings({ automaticPostPauseS: 2.5 }).automaticPostPauseS).toBe(2.5);
  });
});

describe('Discord request bodies', () => {
  it('sends a POST without a body (typing) with no body and no Content-Type, as the client does', async () => {
    const scripts: string[] = [];
    const capture = { current: { authorization: 'token', extra: {} }, invalidate: () => undefined, own: () => () => undefined };
    const evaluate = async (script: string) => {
      scripts.push(script);
      return { status: 204, headers: {}, body: '' };
    };
    const bare = new DiscordApi(() => discordPage(evaluate) as never, capture as never, async () => ({ apiMs: 0, mediaMs: 0, jitter: 0 }));
    const typed = bare.prompt.postOnce('channels/1/typing', undefined);
    await vi.advanceTimersByTimeAsync(0);
    await typed;
    const req = JSON.parse(/const q = (\{.*\});/.exec(scripts[0]!)![1]!) as { method: string; headers: Record<string, string>; body?: unknown };
    expect(req.method).toBe('POST');
    expect(req.body).toBeUndefined();
    expect(Object.keys(req.headers)).not.toContain('Content-Type');
  });
});
