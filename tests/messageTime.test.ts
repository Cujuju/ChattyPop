import { describe, expect, it } from 'vitest';
import { clockTime, dayLabel, localDayKey, messageTime } from '../src/renderer/src/ui/dates';

const midnight = (y: number, m: number, d: number): number => new Date(y, m, d).getTime();
const at = (y: number, m: number, d: number, h: number, min: number): number => new Date(y, m, d, h, min).getTime();

describe('messageTime', () => {
  const today = midnight(2026, 8, 28);

  it('shows only the time for today', () => {
    const ms = at(2026, 8, 28, 0, 0);
    expect(messageTime(ms, today)).toBe(clockTime(ms));
  });

  it('says Yesterday for the previous local day', () => {
    const ms = at(2026, 8, 27, 23, 59);
    expect(messageTime(ms, today)).toBe(`Yesterday at ${clockTime(ms)}`);
    expect(messageTime(at(2026, 8, 27, 0, 0), today)).toMatch(/^Yesterday at /);
  });

  it('dates anything older', () => {
    const label = messageTime(at(2026, 8, 26, 23, 59), today);
    expect(label).not.toMatch(/Yesterday/);
    expect(label).toContain('2026');
  });

  it('counts yesterday by the calendar across a DST change', () => {
    // Europe and North America change clocks in March; the day before is still one calendar day back.
    const dstToday = midnight(2026, 2, 30);
    expect(messageTime(at(2026, 2, 29, 0, 30), dstToday)).toMatch(/^Yesterday at /);
  });
});

describe('dayLabel and localDayKey', () => {
  it('matches toLocaleDateString and groups timestamps identically across midnight, month, year and DST boundaries', () => {
    const samples = [
      at(2025, 11, 31, 0, 0),
      at(2025, 11, 31, 23, 59),
      at(2026, 0, 1, 0, 0),
      at(2026, 0, 1, 12, 30),
      at(2026, 2, 8, 1, 30),
      at(2026, 2, 8, 23, 59),
      at(2026, 2, 9, 0, 0),
      at(2026, 10, 1, 0, 30),
      at(2026, 10, 1, 23, 30),
      at(2026, 10, 2, 0, 0),
    ];
    for (const ms of samples) {
      expect(dayLabel(ms)).toBe(new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }));
    }
    // Same local day shares one integer key; every boundary changes it.
    expect(localDayKey(samples[0]!)).toBe(localDayKey(samples[1]!));
    expect(localDayKey(samples[1]!)).not.toBe(localDayKey(samples[2]!));
    expect(localDayKey(samples[2]!)).toBe(localDayKey(samples[3]!));
    expect(localDayKey(samples[4]!)).toBe(localDayKey(samples[5]!));
    expect(localDayKey(samples[5]!)).not.toBe(localDayKey(samples[6]!));
    expect(localDayKey(samples[7]!)).toBe(localDayKey(samples[8]!));
    expect(localDayKey(samples[8]!)).not.toBe(localDayKey(samples[9]!));
  });

  it('rebuilds the cached dayLabel formatter when the system time zone changes mid-run', () => {
    // 2026-06-15T02:30:00Z is June 15 in UTC and June 14 in America/New_York.
    const instant = Date.UTC(2026, 5, 15, 2, 30);
    const oldZone = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      const utcLabel = dayLabel(instant);
      const utcKey = localDayKey(instant);
      expect(utcLabel).toBe(new Date(instant).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }));

      process.env.TZ = 'America/New_York';
      const nyLabel = dayLabel(instant);
      const nyKey = localDayKey(instant);
      expect(nyLabel).toBe(new Date(instant).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }));
      expect(nyLabel).not.toBe(utcLabel);
      expect(nyKey).not.toBe(utcKey);
    } finally {
      if (oldZone === undefined) delete process.env.TZ;
      else process.env.TZ = oldZone;
    }
  });
});
