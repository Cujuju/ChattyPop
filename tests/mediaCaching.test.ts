// Media whose address names its content (new content, a new address) is kept by the phone's browser; anything else isn't.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { attachmentShard } from '@shared/media';
import { tempDir } from './helpers';

vi.mock('electron', () => ({ protocol: {}, app: { getPath: () => '' } }));

const { mediaHandler } = await import('../src/main/media/mediaProtocol');
const { mediaDirs } = await import('../src/main/media/mediaDirs');

const USER = '1000000000000000001';
const HASH = 'a'.repeat(32);
const KEPT_A_YEAR = 'private, max-age=31536000, immutable';
const SHA = 'c'.repeat(64);
const VIDEO = '900000000000000001';
const PREVIEW = 'https://images-ext-1.discordapp.net/external/abc/https/example.com/a.png';
const PAGE = { fontUrl: async () => null, load: async () => new Response(null, { status: 502 }) };

/** The media handler over a fresh store holding one archived image, its hosts answering with `fetch`. */
function serving(fetch: (url: string) => Promise<Response>) {
  const dirs = mediaDirs(tempDir());
  const shard = join(dirs.attachments, attachmentShard(SHA));
  mkdirSync(shard, { recursive: true });
  writeFileSync(join(shard, `${SHA}.png`), 'image');
  const source = async () => ({ stored: 'https://cdn.discordapp.com/attachments/1/2/clip.mp4', fresh: async () => undefined, size: null });
  const serve = mediaHandler(dirs, { discord: { fetch }, web: { fetch } } as never, PAGE, source);
  return async (address: string, range?: string) => {
    const response = await serve(new URL(address), range);
    return { status: response.status, kept: response.headers.get('cache-control'), body: await response.text() };
  };
}
const asked = (route: string, url: string): string => `cp-media://${route}/?u=${encodeURIComponent(url)}`;

describe('media caching', () => {
  it('keeps a stored avatar for a year, privately; never a failure', async () => {
    const dirs = mediaDirs(tempDir());
    mkdirSync(dirs.avatars, { recursive: true });
    writeFileSync(join(dirs.avatars, `${USER}-${HASH}.webp`), 'img');
    const session = { fetch: async () => new Response(null, { status: 404 }) };
    const page = { fontUrl: async () => null, load: async () => new Response(null, { status: 502 }) };
    const serve = mediaHandler(dirs, { discord: session, web: session } as never, page, async () => null);
    const avatar = await serve(new URL(`cp-media://avatar/${USER}/${HASH}`));
    expect(avatar.status).toBe(200);
    expect(avatar.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    const missing = await serve(new URL(`cp-media://avatar/${USER}/${'b'.repeat(32)}`));
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBeNull();
  });

  it('keeps an archived attachment, whole or in part; never a refusal', async () => {
    const get = serving(async () => new Response(null, { status: 404 }));
    const file = `cp-media://attachment/${SHA}.png`;
    expect(await get(file)).toEqual({ status: 200, kept: KEPT_A_YEAR, body: 'image' });
    expect(await get(file, 'bytes=0-1')).toEqual({ status: 206, kept: KEPT_A_YEAR, body: 'im' });
    expect(await get(file, 'bytes=99-')).toMatchObject({ status: 416, kept: null });
    expect(await get(`cp-media://attachment/${'d'.repeat(64)}.png`)).toMatchObject({ status: 404, kept: null });
  });

  it.each(['thumb', 'proxied'])('keeps what the %s route stored for its address; never a refusal', async (route) => {
    let status = 404;
    const get = serving(async () => new Response('shown', { status, headers: { 'content-type': 'image/webp' } }));
    expect(await get(asked(route, PREVIEW))).toMatchObject({ status: 404, kept: null });
    status = 200;
    expect(await get(asked(route, PREVIEW))).toEqual({ status: 200, kept: KEPT_A_YEAR, body: 'shown' });
  });

  it('asks for a video still again: its stand-in can be replaced under the same address', async () => {
    const get = serving(async () => new Response('still', { headers: { 'content-type': 'image/webp' } }));
    expect(await get(`cp-media://poster/${VIDEO}`)).toEqual({ status: 200, kept: null, body: 'still' });
  });

  it('fetches a preview once for requests that overlap, so a kept copy is never one being rewritten', async () => {
    let fetches = 0;
    const get = serving(async () => new Response(`answer ${++fetches}`, { headers: { 'content-type': 'image/webp' } }));
    const replies = await Promise.all([get(asked('thumb', PREVIEW)), get(asked('thumb', PREVIEW))]);
    expect(replies.map((r) => r.body)).toEqual(['answer 1', 'answer 1']);
    expect(fetches).toBe(1);
  });
});
