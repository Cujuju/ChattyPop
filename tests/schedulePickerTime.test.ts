import { afterEach, describe, expect, it } from 'vitest';
import { calendarDate, calendarDays, schedulePickerTime } from '../src/renderer/src/panels/chat/compose/schedulePickerTime';

const originalZone = process.env.TZ;
afterEach(() => { if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone; });

describe('the schedule calendar and typed time', () => {
  it('lays out complete Sunday-first weeks across month/year boundaries and leap days', () => {
    const january = calendarDays(new Date(2027, 0, 1));
    expect(january).toHaveLength(42);
    expect(calendarDate(january[0]!)).toBe('2026-12-27');
    expect(calendarDate(january[41]!)).toBe('2027-02-06');
    expect(calendarDays(new Date(2028, 1, 1)).map(calendarDate)).toContain('2028-02-29');
  });

  it('converts noon/midnight and typed minutes without rolling over the selected day', () => {
    const at = (h: string, m: string, period: 'AM' | 'PM') => new Date(schedulePickerTime('2026-10-12', h, m, period));
    expect([at('12', '00', 'AM').getHours(), at('12', '00', 'PM').getHours(), at('1', '9', 'PM').getHours()]).toEqual([0, 12, 13]);
    expect(at('1', '9', 'PM').getMinutes()).toBe(9);
    expect(calendarDate(at('11', '59', 'PM'))).toBe('2026-10-12');
  });

  it('rejects incomplete fields, impossible dates, and time overflow', () => {
    for (const [day, hour, minute] of [['2026-02-30', '1', '00'], ['2026-10-12', '', '00'], ['2026-10-12', '0', '00'], ['2026-10-12', '13', '00'], ['2026-10-12', '1', '60'], ['2026-10-12', '1', '-1'], ['2026-10-12', 'a', '00']])
      expect(Number.isNaN(schedulePickerTime(day!, hour!, minute!, 'PM'))).toBe(true);
  });

  it('rejects a nonexistent spring-forward hour instead of changing 2:30 to 3:30', () => {
    process.env.TZ = 'America/Los_Angeles';
    expect(Number.isNaN(schedulePickerTime('2027-03-14', '2', '30', 'AM'))).toBe(true);
    expect(new Date(schedulePickerTime('2027-03-14', '3', '30', 'AM')).getHours()).toBe(3);
  });
});
