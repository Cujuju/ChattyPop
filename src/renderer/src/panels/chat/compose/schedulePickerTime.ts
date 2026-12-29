/** Local calendar fields stay separate from the UTC timestamp used for a scheduled send. */
export const calendarDate = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export function calendarDays(month: Date): Date[] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12);
  first.setDate(1 - first.getDay());
  return Array.from({ length: 42 }, (_, index) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + index, 12));
}

/** Rejects overflow and nonexistent DST times instead of silently shifting the selected date or hour. */
export function schedulePickerTime(day: string, hour: string, minute: string, period: 'AM' | 'PM'): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return NaN;
  const hours = Number(hour), minutes = Number(minute);
  if (hours < 1 || hours > 12 || minutes > 59) return NaN;
  const localHour = hours % 12 + (period === 'PM' ? 12 : 0);
  const date = new Date(`${day}T${String(localHour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`);
  if (calendarDate(date) !== day || date.getHours() !== localHour || date.getMinutes() !== minutes) return NaN;
  return date.getTime();
}
