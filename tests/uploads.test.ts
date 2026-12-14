// Main's uploads (discord/uploads.ts): a slot per file within the channel's limit; pieces in order, streamed on;
// a message names only finished uploads in its channel, and they are released once Discord accepts it.
import { readdirSync } from 'node:fs';
import { PartialAttachment, PARTIAL_DOWNLOAD_PREFIX } from '../src/main/media/attachmentStore';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALT_TEXT_MAX, POST_WINDOW_PASSED, UPLOAD_GONE, uploadLimitBytes } from '@shared/compose';
import { BYTES_PER_GB, BYTES_PER_MB } from '@shared/units';
import { sendOwnerMessage } from '../src/main/discord/send';
import { UPLOAD_IDLE_MS, Uploads } from '../src/main/discord/uploads';
import { ownerAction, tempDir } from './helpers';

const CHANNEL = '100000000000000001';
const OTHER = '100000000000000002';
const NONCE = '100000000000000009';
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
/** The account the messages were written as; its session runs each call, as main's handlers do. */
const ACCOUNT = '900000000000000001';
const asOwner = ownerAction(ACCOUNT);

/**
 * Electron's ClientRequest as Uploads drives it: writes acknowledged (unless `hold`); on end, 'close' and then the store's
 * answer, Electron 44's order (verified 2026-10-06).
 */
class FakeRequest extends EventEmitter {
  static hold = false;
  chunkedEncoding = false;
  written: number[] = [];
  aborted = false;
  constructor(private readonly status: number) {
    super();
  }
  write(chunk: Buffer, _enc: undefined, done: () => void): void {
    this.written.push(chunk.length);
    if (!FakeRequest.hold) done();
  }
  end(): void {
    // Regression: Uploads read this 'close' as a dropped connection, failing every upload before Discord answered.
    this.emit('close');
    const res = new EventEmitter() as EventEmitter & { statusCode: number };
    res.statusCode = this.status;
    this.emit('response', res);
    res.emit('end');
  }
  abort(): void {
    this.aborted = true;
    this.emit('abort');
    this.emit('close');
  }
}

const requests: FakeRequest[] = [];
let storeStatus = HTTP_OK;
vi.mock('electron', () => ({ net: { request: () => (requests.push(new FakeRequest(storeStatus)), requests.at(-1)) } }));

function setup(limit = 100, archive?: ConstructorParameters<typeof Uploads>[2]) {
  const posts: { path: string; json: Record<string, unknown> }[] = [];
  const api = {
    post: async (path: string, json: Record<string, unknown>) => {
      posts.push({ path, json });
      if (path.endsWith('/attachments')) return { attachments: (json['files'] as { id: string }[]).map((f) => ({ id: f.id, upload_url: `https://upload/${f.id}`, upload_filename: `up/${f.id}` })) };
      return { id: '1' };
    },
  } as never;
  const uploads = new Uploads({} as never, async () => limit, archive);
  return { api, uploads, posts };
}

const message = (uploads: string[]) => ({ channelId: CHANNEL, text: '', replyTo: null, files: [], uploads, stickerId: null, gif: null, nonce: NONCE });

describe('Uploads', () => {
  it('refuses a file over the channel’s limit before asking Discord', () => asOwner(async () => {
    const { api, uploads, posts } = setup(10);
    await expect(uploads.prepare(api, CHANNEL, [{ name: 'big.mov', size: 11 }], ACCOUNT)).rejects.toThrow(/big\.mov is over/);
    expect(posts).toEqual([]);
  }));

  it('streams pieces in order, then a message names the finished upload and releases it', () => asOwner(async () => {
    const { api, uploads, posts } = setup();
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'clip.mp4', size: 5 }], ACCOUNT);
    await expect(uploads.chunk(slot!.token, 2, new Uint8Array(3))).rejects.toThrow(/out of order/);
    await uploads.chunk(slot!.token, 0, new Uint8Array(2));
    await uploads.chunk(slot!.token, 2, new Uint8Array(3));
    expect(requests.at(-1)!.chunkedEncoding).toBe(true);
    expect(requests.at(-1)!.written).toEqual([2, 3]);
    await uploads.finish(slot!.token);
    await sendOwnerMessage(api, message([slot!.token]), uploads);
    expect(posts.at(-1)!.json['attachments']).toEqual([{ id: '0', filename: 'clip.mp4', uploaded_filename: 'up/0' }]);
    expect(posts.at(-1)!.json['nonce']).toBe(NONCE);
    await expect(sendOwnerMessage(api, message([slot!.token]), uploads)).rejects.toThrow(UPLOAD_GONE);
  }));

  it('keeps options with prepared uploads and posts their spoiler name and description', () => asOwner(async () => {
    const { api, uploads, posts } = setup();
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'photo.png', size: 1, description: 'Sunset', spoiler: true }], ACCOUNT);
    expect(posts[0]!.json['files']).toEqual([{ id: '0', filename: 'SPOILER_photo.png', file_size: 1, is_clip: false }]);
    await uploads.chunk(slot!.token, 0, new Uint8Array(1));
    await uploads.finish(slot!.token);
    await sendOwnerMessage(api, message([slot!.token]), uploads);
    expect(posts.at(-1)!.json['attachments']).toEqual([{ id: '0', filename: 'SPOILER_photo.png', uploaded_filename: 'up/0', description: 'Sunset' }]);
  }));

  it('rejects invalid prepared-upload options before asking Discord', () => asOwner(async () => {
    const { api, uploads, posts } = setup();
    for (const options of [{ description: 'x'.repeat(ALT_TEXT_MAX + 1) }, { description: false }, { spoiler: 1 }]) {
      await expect(uploads.prepare(api, CHANNEL, [{ name: 'photo.png', size: 1, ...options }], ACCOUNT)).rejects.toThrow(/alt text|attachment options/);
    }
    expect(posts).toEqual([]);
  }));

  it('a message can’t name an unfinished upload, or one for another channel', () => asOwner(async () => {
    const { api, uploads } = setup();
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.png', size: 1 }], ACCOUNT);
    expect(() => uploads.take(CHANNEL, [slot!.token])).toThrow(UPLOAD_GONE);
    await uploads.chunk(slot!.token, 0, new Uint8Array(1));
    await uploads.finish(slot!.token);
    expect(() => uploads.take(OTHER, [slot!.token])).toThrow(UPLOAD_GONE);
  }));

  it('a refused upload is dropped and says why', () => asOwner(async () => {
    storeStatus = HTTP_FORBIDDEN;
    const { api, uploads } = setup();
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.png', size: 1 }], ACCOUNT);
    await uploads.chunk(slot!.token, 0, new Uint8Array(1));
    await expect(uploads.finish(slot!.token)).rejects.toThrow(/refused the upload \(403\)/);
    await expect(uploads.finish(slot!.token)).rejects.toThrow(UPLOAD_GONE);
    storeStatus = HTTP_OK;
  }));
});

describe('Uploads, pieces and idle', () => {
  afterEach(() => {
    FakeRequest.hold = false;
    vi.useRealTimers();
  });

  it('refuses a second piece while one is being sent', () => asOwner(async () => {
    const { api, uploads } = setup();
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.mp4', size: 4 }], ACCOUNT);
    FakeRequest.hold = true;
    const first = uploads.chunk(slot!.token, 0, new Uint8Array(2));
    await expect(uploads.chunk(slot!.token, 0, new Uint8Array(2))).rejects.toThrow(/out of order/);
    await expect(uploads.finish(slot!.token)).rejects.toThrow(/missing pieces/);
    expect(requests.at(-1)!.written).toEqual([2]);
    first.catch(() => undefined);
  }));

  it('a finished file stays held while the message’s later files upload', () => asOwner(async () => {
    vi.useFakeTimers();
    const { api, uploads } = setup();
    const [a, b] = await uploads.prepare(api, CHANNEL, [
      { name: 'a.png', size: 1 },
      { name: 'b.png', size: 2 },
    ], ACCOUNT);
    await uploads.chunk(a!.token, 0, new Uint8Array(1));
    await uploads.finish(a!.token);
    for (const offset of [0, 1]) {
      vi.advanceTimersByTime(UPLOAD_IDLE_MS / 2 + 1);
      await uploads.chunk(b!.token, offset, new Uint8Array(1));
    }
    await uploads.finish(b!.token);
    expect(uploads.take(CHANNEL, [a!.token, b!.token])).toHaveLength(2);
  }));

  it('dropping an idle upload fails the piece waiting on it', () => asOwner(async () => {
    vi.useFakeTimers();
    const { api, uploads } = setup();
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.mp4', size: 4 }], ACCOUNT);
    FakeRequest.hold = true;
    const piece = uploads.chunk(slot!.token, 0, new Uint8Array(2));
    vi.advanceTimersByTime(UPLOAD_IDLE_MS);
    await expect(piece).rejects.toThrow(UPLOAD_GONE);
    expect(requests.at(-1)!.aborted).toBe(true);
  }));
});

describe('the sender’s post window', () => {
  afterEach(() => vi.useRealTimers());

  it('main starts no post attempt past it, even after waiting in the queue', async () => {
    vi.useFakeTimers();
    const posts: string[] = [];
    const queueWaitMs = 2000;
    const api = {
      post: async (path: string, _json: unknown, opts?: { guard?: () => void }) => {
        vi.setSystemTime(Date.now() + queueWaitMs);
        opts?.guard?.();
        posts.push(path);
        return { id: '1' };
      },
    } as never;
    await expect(sendOwnerMessage(api, { ...message([]), text: 'hi', postWithinMs: queueWaitMs / 2 })).rejects.toThrow(POST_WINDOW_PASSED);
    await sendOwnerMessage(api, { ...message([]), text: 'hi', postWithinMs: queueWaitMs * 2 });
    expect(posts).toEqual([`channels/${CHANNEL}/messages`]);
  });
});

describe('uploadLimitBytes', () => {
  it('is the plan’s limit or the server’s Boost limit, whichever is larger', () => {
    expect(uploadLimitBytes(0, null)).toBe(10 * BYTES_PER_MB);
    expect(uploadLimitBytes(3, null)).toBe(50 * BYTES_PER_MB);
    expect(uploadLimitBytes(2, 3)).toBe(BYTES_PER_GB);
    expect(uploadLimitBytes(0, 2)).toBe(50 * BYTES_PER_MB);
    expect(uploadLimitBytes(0, 3)).toBe(100 * BYTES_PER_MB);
    expect(uploadLimitBytes(0, 1)).toBe(10 * BYTES_PER_MB);
  });
});


describe('upload local copy lifecycle', () => {
  it('returns from sending before the archive finishes filing', () => asOwner(async () => {
    storeStatus = HTTP_OK;
    const dir = tempDir();
    let finishFiling!: () => void;
    const filing = new Promise<void>((resolve) => { finishFiling = resolve; });
    const acceptUploads = vi.fn<NonNullable<ConstructorParameters<typeof Uploads>[2]>['acceptUploads']>(async (_message, copies) => {
      await filing;
      expect(copies[0]!.bytes).toBe(2);
      const stored = await copies[0]!.publish('a.png');
      expect(stored.bytes).toBe(2);
    });
    const { uploads, api } = setup(100, { uploadCopy: async () => new PartialAttachment(dir), acceptUploads, discardCopies: vi.fn(async () => {}) });
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.png', size: 2 }], ACCOUNT);
    await uploads.chunk(slot!.token, 0, new Uint8Array([1, 2]));
    await uploads.finish(slot!.token);
    await sendOwnerMessage(api, message([slot!.token]), uploads);
    expect(acceptUploads).toHaveBeenCalledTimes(1);
    finishFiling();
    await vi.waitFor(() => expect(readdirSync(dir).filter((n) => n.startsWith(PARTIAL_DOWNLOAD_PREFIX))).toEqual([]));
    expect(() => uploads.take(CHANNEL, [slot!.token])).toThrow(UPLOAD_GONE);
  }));

  it.each(['release', 'account', 'refusal', 'idle'] as const)('discards a partial on %s', (reason) => asOwner(async () => {
    storeStatus = HTTP_OK;
    const dir = tempDir();
    const acceptUploads = vi.fn(async () => {});
    const { uploads, api } = setup(100, { uploadCopy: async () => new PartialAttachment(dir), acceptUploads, discardCopies: vi.fn(async () => {}) });
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.png', size: 1 }], ACCOUNT);
    if (reason === 'refusal') storeStatus = HTTP_FORBIDDEN;
    await uploads.chunk(slot!.token, 0, new Uint8Array([1]));
    expect(readdirSync(dir).filter((n) => n.startsWith(PARTIAL_DOWNLOAD_PREFIX))).toHaveLength(1);
    if (reason === 'release') uploads.release([slot!.token]);
    if (reason === 'account') uploads.discardCopies();
    if (reason === 'refusal') await expect(uploads.finish(slot!.token)).rejects.toThrow(/refused/);
    if (reason === 'idle') {
      vi.useFakeTimers();
      await uploads.finish(slot!.token);
      await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_MS);
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]));
    expect(acceptUploads).not.toHaveBeenCalled();
    uploads.release([slot!.token]);
  }));

  it('overlaps local copy writes concurrently with network writes and discards the copy if either fails', () => asOwner(async () => {
    storeStatus = HTTP_OK;
    const events: string[] = [];
    let releaseNet!: () => void;
    let releaseCopy!: () => void;
    const copy = {
      write: vi.fn(() => {
        events.push('copy-start');
        return new Promise<void>((resolve) => { releaseCopy = () => { events.push('copy-end'); resolve(); }; });
      }),
      discard: vi.fn(async () => { events.push('copy-discard'); }),
    };
    const { uploads, api } = setup(100, { uploadCopy: async () => copy as never, acceptUploads: vi.fn(async () => {}), discardCopies: vi.fn(async () => {}) });
    const [slot] = await uploads.prepare(api, CHANNEL, [{ name: 'a.bin', size: 4 }], ACCOUNT);
    FakeRequest.hold = true;
    const origWrite = FakeRequest.prototype.write;
    FakeRequest.prototype.write = function (chunk: Buffer, _enc: undefined, done: () => void) {
      events.push('net-start');
      this.written.push(chunk.length);
      releaseNet = () => { events.push('net-end'); done(); };
    };
    try {
      const first = uploads.chunk(slot!.token, 0, new Uint8Array([1, 2]));
      // Both network and local disk copy start before either finishes.
      expect(events).toEqual(['net-start', 'copy-start']);
      releaseCopy();
      releaseNet();
      await first;
      // If copy.write rejects on a later chunk, Discord's upload still succeeds and the broken local copy is discarded.
      copy.write.mockRejectedValueOnce(new Error('ENOSPC'));
      const second = uploads.chunk(slot!.token, 2, new Uint8Array([3, 4]));
      releaseNet();
      await second;
      expect(copy.discard).toHaveBeenCalledTimes(1);
      await uploads.finish(slot!.token);
    } finally {
      FakeRequest.prototype.write = origWrite;
      FakeRequest.hold = false;
    }
  }));
});
