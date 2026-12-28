// Work core starts for itself has no caller to take its failure: it is reported, core lives, and the work runs again.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedMessages } from '@shared/archiveChanges';
import { MS_PER_MIN, MS_PER_S } from '@shared/units';
import { ChangeBatcher } from '../src/core/changeBatcher';
import { ConversationLinkJob } from '../src/core/conversations/job';
import { ConversationJudgeJob } from '../src/core/conversations/judgeJob';
import { FakeJev } from './fakeJev';
import { setTaskReport } from '../src/core/coreTask';
import type { Db } from '../src/core/db';
import { JevSpendLedger } from '../src/core/jevSpend';
import { previousSeenAt, startLastSeen } from '../src/core/lastSeen';
import type { RuleActions } from '../src/core/rules/actions';
import type { RuleEngine } from '../src/core/rules/engine';
import { RuleSchedule } from '../src/core/rules/schedule';
import { tempDb } from './helpers';

const START = Date.UTC(2026, 0, 5, 12);
const LOCKED = 'database is locked';

let reports: [string, Record<string, unknown>][];
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  reports = [];
  setTaskReport((event, detail) => void reports.push([event, detail]));
});
afterEach(() => {
  vi.useRealTimers();
  setTaskReport(() => undefined);
});

/** `db`, whose writes fail while `broken` answers with a message, as on a full disk or under another program's lock. */
function failing(db: Db, broken: () => string | null): Db {
  return new Proxy(db, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (key === 'prepare' || key === 'transaction') {
        return (...args: unknown[]) => {
          const message = broken();
          if (message) throw new Error(message);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

describe("a failing write in core's own timers", () => {
  it('reports the conversation jobs once per failure until they recover', async () => {
    const db = tempDb();
    let broken: string | null = LOCKED;
    const current = () => failing(db, () => broken);
    const links = new ConversationLinkJob(current);
    const judge = new ConversationJudgeJob(current, () => new FakeJev(), () => undefined);
    const kick = async () => {
      links.kick();
      judge.kick();
      await vi.advanceTimersByTimeAsync(0);
    };
    await kick();
    await kick();
    const failures = ['conversation links', 'conversation judge'].map((task) => ['core-task-failed', { task, message: LOCKED }]);
    expect(reports).toEqual(failures);
    broken = null;
    await kick();
    broken = LOCKED;
    await kick();
    expect(reports).toEqual([...failures, ...failures]);
  });

  it('the heartbeat reports one cause once, goes on, and reports it again after it recovered', async () => {
    const db = tempDb();
    let broken: string | null = null;
    startLastSeen(() => failing(db, () => broken));
    const beat = (n = 1): Promise<unknown> => vi.advanceTimersByTimeAsync(n * MS_PER_MIN);
    const failed = (message: string) => ['core-task-failed', { task: 'last seen', message }];

    broken = LOCKED;
    await beat(3);
    expect(reports).toEqual([failed(LOCKED)]);
    broken = 'database or disk is full';
    await beat(2);
    expect(reports).toEqual([failed(LOCKED), failed('database or disk is full')]);

    broken = null;
    await beat();
    expect(previousSeenAt(db, Date.now())).toBe(START + 6 * MS_PER_MIN);
    broken = LOCKED;
    await beat();
    expect(reports).toHaveLength(3);
  });

  it('Jev spend keeps its totals and stores them once the archive takes writes again', async () => {
    const db = tempDb();
    let broken: string | null = LOCKED;
    const changed = vi.fn();
    const ledger = new JevSpendLedger(() => failing(db, () => broken), changed);
    ledger.record(2, 0.5, null, START);
    await vi.advanceTimersByTimeAsync(10 * MS_PER_S);
    expect(reports).toEqual([['core-task-failed', { task: 'Jev spend', message: LOCKED }]]);
    broken = null;
    await vi.advanceTimersByTimeAsync(MS_PER_MIN);
    expect(ledger.spend(db)).toMatchObject({ totalUsd: 0.5, requests: 1 });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('timed rules are checked again a minute later', async () => {
    let checks = 0;
    const engine = { timedRules: () => { checks++; throw new Error(LOCKED); } } as unknown as RuleEngine;
    new RuleSchedule(tempDb(), engine, {} as RuleActions, START, () => undefined).archiveCurrent();
    await vi.advanceTimersByTimeAsync(2 * MS_PER_MIN);
    expect(checks).toBe(3);
    expect(reports).toEqual([['core-task-failed', { task: 'timed rules', message: LOCKED }]]);
  });

  it('archive changes after a failed flush are still announced, live and background', async () => {
    const seen: string[][] = [];
    let fail = true;
    const batcher = new ChangeBatcher((c) => {
      if (fail) throw new Error(LOCKED);
      seen.push(Object.keys(c.changes));
    });
    batcher.add(changedMessages('1', ['1']), ['messages'], { live: true });
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    batcher.add(changedMessages('1', ['2']), ['messages']);
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    expect(reports).toHaveLength(1);
    fail = false;
    batcher.add(changedMessages('2', ['3']), ['messages'], { live: true });
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    batcher.add(changedMessages('3', ['4']), ['messages']);
    await vi.advanceTimersByTimeAsync(MS_PER_S);
    expect(seen).toEqual([['2'], ['3']]);
  });
});

/** Timers with their own answer to a failure, by file and call. */
const OTHER_BOUNDARIES: Record<string, string> = {
  'src/core/plugins/api.ts: setInterval(() => guard(fn)': "the plugin's own guard",
  'src/core/plugins/dispatch.ts: setImmediate(() => void (!reg.unloaded && this.guard(': "the plugin's own guard",
  "src/core/plugins/host.ts: setTimeout(() => settle('overrun')": 'settles a promise',
  'src/core/deadline.ts: setTimeout(() => controller.abort(': 'aborts a signal',
  'src/core/reads/archiveReadWorker.ts: setTimeout(closeDb': 'runs in the read helper, whose exit the pool handles',
};
/** Wrapped inline or by a `…Task` constant, or only resolving a promise someone awaits. */
const GUARDED = /^set\w+\((?:coreTask\(|(?:this\.)?\w*[tT]ask\b|tick\b|(?:resolve|r)\))/;

it("every timer in core runs inside coreTask or has a boundary of its own", () => {
  const root = join(import.meta.dirname, '..');
  const files = readdirSync(join(root, 'src/core'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.ts'))
    .map((f) => join(f.parentPath, f.name));
  const calls = files.flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/\bset(?:Interval|Timeout|Immediate)\(.*/g)].map(([call]) => ({ file: relative(root, file).replaceAll('\\', '/'), call })));
  expect(calls.length).toBeGreaterThan(Object.keys(OTHER_BOUNDARIES).length);
  const bare = calls.filter(({ file, call }) => !GUARDED.test(call) && !Object.keys(OTHER_BOUNDARIES).some((known) => `${file}: ${call}`.startsWith(known)));
  expect(bare).toEqual([]);
});
