import { describe, expect, it } from 'vitest';
import { classify, extractLinks, normalizeUrl } from '../src/core/derive/links';

describe('link canonicalization', () => {
  it('maps mirrors and short links to one URL per post', () => {
    expect(normalizeUrl('https://youtu.be/abc123')).toBe(normalizeUrl('https://www.youtube.com/watch?v=abc123'));
    expect(normalizeUrl('https://fxtwitter.com/a/status/1')).toBe(normalizeUrl('https://x.com/a/status/1'));
    expect(normalizeUrl('https://vxtwitter.com/a/status/1')).toBe(normalizeUrl('https://twitter.com/a/status/1'));
    // One URL per X post whatever the path form.
    expect(normalizeUrl('https://x.com/someone/status/1000000000000000002/photo/1?s=20')).toBe('https://x.com/i/status/1000000000000000002');
    expect(normalizeUrl('https://x.com/i/web/status/1000000000000000002')).toBe('https://x.com/i/status/1000000000000000002');
    expect(normalizeUrl('https://x.com/someone')).toBe('https://x.com/someone');
  });

  it('leaves a sibling host its own address, whose paths exist nowhere else', () => {
    for (const url of [
      'https://i.redd.it/k3x9z1abcde11.jpeg',
      'https://v.redd.it/9q8w7e6r5t4y1',
      'https://preview.redd.it/k3x9z1abcde11.jpeg?width=640&format=pjpg&s=0123abcd',
      'https://pic.twitter.com/AbCdEf1234',
      'https://help.x.com/en/using-x',
      'https://developers.tiktok.com/doc/overview',
    ]) {
      expect(normalizeUrl(url)).toBe(url);
    }
    expect(classify('https://i.redd.it/k3x9z1abcde11.jpeg')).toBe('reddit');
  });

  it('files TikTok share codes where the canonical host resolves them', () => {
    for (const url of ['https://vm.tiktok.com/ZMabc1234/', 'https://vt.tiktok.com/ZMabc1234', 'https://a.tnktok.com/ZMabc1234', 'https://www.tiktok.com/t/ZMabc1234/?_r=1']) {
      expect(normalizeUrl(url)).toBe('https://www.tiktok.com/t/ZMabc1234');
    }
    expect(normalizeUrl('https://m.tiktok.com/@someone/video/123?_t=1')).toBe('https://www.tiktok.com/@someone/video/123');
  });

  it('keeps the parameters that choose what a page shows', () => {
    expect(normalizeUrl('https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fabc.jpeg&utm_source=share')).toBe('https://www.reddit.com/media?url=https%3A%2F%2Fi.redd.it%2Fabc.jpeg');
    expect(normalizeUrl('https://x.com/search?q=cats&src=typed_query')).toBe('https://x.com/search?q=cats');
    expect(normalizeUrl('https://www.youtube.com/results?search_query=cats&sp=x')).toBe('https://www.youtube.com/results?search_query=cats');
    for (const url of ['https://www.youtube.com/@someone/search?query=cats', 'https://music.youtube.com/search?q=cats', 'https://www.instagram.com/explore/search/keyword?q=cats',
      'https://x.com/intent/user?screen_name=someone', 'https://www.reddit.com/r/cats/top?t=week']) expect(normalizeUrl(url)).toBe(url);
  });

  it('groups one post or video however it was found, and one page across the language hosts', () => {
    expect(normalizeUrl('https://www.tiktok.com/@someone/video/123?q=cats&t=1700000000000')).toBe('https://www.tiktok.com/@someone/video/123');
    expect(normalizeUrl('https://x.com/someone/status/123?q=cats')).toBe('https://x.com/i/status/123');
    expect(normalizeUrl('https://x.com/someone/status/123?v=1')).toBe('https://x.com/i/status/123');
    expect(normalizeUrl('https://www.reddit.com/r/cats/comments/abc12/slug/?q=cats')).toBe('https://www.reddit.com/comments/abc12');
    expect(normalizeUrl('https://music.youtube.com/watch?v=abc&feature=share')).toBe('https://www.youtube.com/watch?v=abc');
    for (const host of ['de', 'amp', 'i', 'old', 'np']) expect(normalizeUrl(`https://${host}.reddit.com/r/cats/`)).toBe('https://www.reddit.com/r/cats');
  });

  it('classifies by host', () => {
    expect(classify('https://fixupx.com/a/status/1')).toBe('x');
    expect(classify('https://www.reddit.com/r/x')).toBe('reddit');
    expect(classify('https://example.com')).toBe('other');
  });

  it('lists each URL once, with the metadata of the embed Discord unfurled for it', () => {
    const links = extractLinks('see https://youtu.be/abc123 and <https://example.com/b>', [
      { url: 'https://www.youtube.com/watch?v=abc123', title: 'A video', provider: { name: 'YouTube' } },
    ]);
    expect(links).toEqual([
      expect.objectContaining({ url: normalizeUrl('https://youtu.be/abc123'), platform: 'youtube', title: 'A video', site: 'YouTube' }),
      expect.objectContaining({ url: normalizeUrl('https://example.com/b'), platform: 'other', title: null }),
    ]);
  });
});
