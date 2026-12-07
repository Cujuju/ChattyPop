// Discord's proxy crops an attachment to the box it is asked for, so the thumb route asks for the picture's own shape.
import { describe, expect, it, vi } from 'vitest';
import { setMediaRoot, thumbUrl } from '../src/shared/media';
import { tempDir } from './helpers';

vi.mock('electron', () => ({ protocol: {}, app: { getPath: () => '' } }));

const { mediaHandler } = await import('../src/main/media/mediaProtocol');
const { mediaDirs } = await import('../src/main/media/mediaDirs');
const { previewBox } = await import('../src/main/media/thumbStore');

const ATTACHMENT = 'https://media.discordapp.net/attachments/1/2/chart.jpg?ex=1&is=2&hm=3';
const WIDE = { width: 780, height: 338 };

/** Serves one thumbUrl and returns the proxy URL the route fetched. */
async function fetchedFor(src: string): Promise<URL> {
  setMediaRoot('cp-media://');
  const fetched: string[] = [];
  const session = { fetch: async (u: string) => (fetched.push(u), new Response('img', { headers: { 'content-type': 'image/webp' } })) };
  const page = { fontUrl: async () => null, load: async () => new Response(null, { status: 502 }) };
  const serve = mediaHandler(mediaDirs(tempDir()), { discord: session, web: session } as never, page, async () => null);
  expect((await serve(new URL(src))).status).toBe(200);
  return new URL(fetched[0]!);
}

describe('thumb preview box', () => {
  it('asks the proxy for the picture’s own shape when its size is known', async () => {
    const proxied = await fetchedFor(thumbUrl(ATTACHMENT, WIDE));
    expect([proxied.searchParams.get('width'), proxied.searchParams.get('height')]).toEqual(['640', '277']);
    expect(proxied.searchParams.get('hm')).toBe('3');
  });

  it('asks for the whole square box when the size is unknown', async () => {
    const proxied = await fetchedFor(thumbUrl(ATTACHMENT));
    expect([proxied.searchParams.get('width'), proxied.searchParams.get('height')]).toEqual(['640', '640']);
  });

  it('never enlarges a small picture and keeps a tall one tall', () => {
    expect(previewBox({ width: 300, height: 120 })).toEqual({ width: 300, height: 120 });
    expect(previewBox({ width: 1000, height: 4000 })).toEqual({ width: 160, height: 640 });
  });
});
