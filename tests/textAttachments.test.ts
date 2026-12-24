import { bundledLanguagesInfo } from 'shiki/langs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachmentView } from '@shared/media';
import { isTextFile, textExtension } from '@shared/textFiles';
import { PLAIN_LANGUAGE, highlightLines, languageFor } from '../src/renderer/src/ui/highlight';

const stored = (filename: string, contentType: string | null = null) => attachmentView({ status: 'stored', contentType, filename });

describe('text attachments', () => {
  it('previews by the last ending, whatever the case, as Discord does', () => {
    expect(isTextFile('notes.txt')).toBe(true);
    expect(isTextFile('build.LOG')).toBe(true);
    expect(isTextFile('archive.tar.gz')).toBe(false);
    expect(isTextFile('Dockerfile')).toBe(true);
    expect(textExtension('a.b.c++')).toBe('c++');
  });

  it('shows a text ending as text over any kind but image', () => {
    expect(stored('message.txt', 'text/plain; charset=utf-8')).toBe('text');
    expect(stored('main.ts', 'video/mp2t')).toBe('text');
    expect(stored('logo.svg', 'image/svg+xml')).toBe('image');
    expect(stored('clip.mp4', 'video/mp4')).toBe('video');
    expect(stored('data.bin')).toBe('file');
    expect(attachmentView({ status: 'pending', contentType: 'text/plain', filename: 'message.txt' })).toBe('file');
  });

  it('picks a grammar by ending or alias, else plain text', () => {
    expect(languageFor('ts')).toBe('typescript');
    expect(languageFor('py')).toBe('python');
    expect(languageFor('txt')).toBe(PLAIN_LANGUAGE);
  });

  it('colors code with --cp-code-* tokens, so the theme owns the palette', async () => {
    const lines = await highlightLines('const a = "b";\n// c', 'typescript');
    expect(lines).toHaveLength(2);
    const colors = lines.flat().map((t) => t.color);
    expect(colors.length).toBeGreaterThan(0);
    expect(colors.every((c) => c?.startsWith('var(--cp-code-'))).toBe(true);
  });

  it('keeps plain text as written, one run per line', async () => {
    expect(await highlightLines('a\nb', PLAIN_LANGUAGE)).toEqual([[{ content: 'a', offset: 0 }], [{ content: 'b', offset: 0 }]]);
  });
});

const CODE = 'let a\nlet b';

describe('code whose highlighter cannot load', () => {
  const PLAIN = [[{ content: 'let a', offset: 0 }], [{ content: 'let b', offset: 0 }]];
  const colored = (lines: Awaited<ReturnType<typeof highlightLines>>): boolean => lines.flat().some((run) => run.color !== undefined);
  afterEach(() => {
    vi.doUnmock('shiki/core');
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('shows the text when the library fails, and loads it again on the next use', async () => {
    vi.resetModules();
    vi.doMock('shiki/core', () => { throw new Error('chunk failed'); });
    const { highlightLines: highlight } = await import('../src/renderer/src/ui/highlight');
    expect(await highlight(CODE, 'typescript')).toEqual(PLAIN);
    vi.doUnmock('shiki/core');
    expect(colored(await highlight(CODE, 'typescript'))).toBe(true);
  });

  it('shows the text when a grammar fails, and loads it again on the next use', async () => {
    vi.spyOn(bundledLanguagesInfo.find((l) => l.id === 'ruby')!, 'import').mockRejectedValueOnce(new Error('chunk failed'));
    expect(await highlightLines(CODE, 'ruby')).toEqual(PLAIN);
    expect(colored(await highlightLines('a = "b"', 'ruby'))).toBe(true);
  });
});
