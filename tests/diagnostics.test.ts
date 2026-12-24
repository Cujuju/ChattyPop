// The diagnostics log is written for as long as the profile lives, so its size on disk has a limit.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BYTES_PER_MB } from '@shared/units';
import { tempDir } from './helpers';

const host = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => host.userData } }));
const { diag } = await import('../src/main/diagnostics');

const LOG = 'diagnostics.log';
const PREVIOUS = 'diagnostics.previous.log';
/** Two full logs, each up to one line past its limit. */
const ON_DISK_MAX_BYTES = 22 * BYTES_PER_MB;
/** Three full logs' worth of lines. */
const LINES = 34;
const LINE_DETAIL = 'x'.repeat(BYTES_PER_MB);

const numbers = (file: string): number[] =>
  readFileSync(join(host.userData, file), 'utf8').trimEnd().split('\n')
    .map((line) => (JSON.parse(line.slice(line.indexOf('{'))) as { n: number }).n);

beforeEach(() => {
  host.userData = tempDir();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

it('keeps the newest lines in two files of limited size, however much is written', () => {
  for (let n = 1; n <= LINES; n++) diag('probe', { n, detail: LINE_DETAIL });
  const files = readdirSync(host.userData);
  const bytes = files.reduce((sum, f) => sum + statSync(join(host.userData, f)).size, 0);
  expect(bytes).toBeLessThanOrEqual(ON_DISK_MAX_BYTES);
  expect(files.sort()).toEqual([LOG, PREVIOUS]);
  const kept = [...numbers(PREVIOUS), ...numbers(LOG)];
  expect(kept).toEqual(Array.from({ length: kept.length }, (_, i) => LINES - kept.length + 1 + i));
  expect(kept.length).toBeGreaterThan(numbers(LOG).length);
});

it('still writes a line when the full log cannot be set aside', () => {
  mkdirSync(join(host.userData, PREVIOUS, 'in the way'), { recursive: true });
  writeFileSync(join(host.userData, LOG), `{"n":0,"detail":"${'x'.repeat(ON_DISK_MAX_BYTES)}"}\n`);
  diag('probe', { n: 1 });
  expect(numbers(LOG)).toEqual([0, 1]);
});
