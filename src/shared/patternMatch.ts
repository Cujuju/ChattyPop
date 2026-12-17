import { type Workshop, workshopRegex } from './guidedPattern';
import { compileKeywordPattern, textPattern, type TextMatch } from './keywordPattern';

export function localDay(offset: number, now = Date.now()) {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function similar(word: string, target: string[], limit: number) {
  const chars = [...word];
  if (Math.abs(chars.length - target.length) > limit) return false;
  let prev = Array.from({ length: target.length + 1 }, (_, j) => j);
  for (const [i, c] of chars.entries()) {
    const row = [i + 1];
    for (const [j, t] of target.entries()) row.push(Math.min(row[j]! + 1, prev[j + 1]! + 1, prev[j]! + Number(c !== t)));
    if (Math.min(...row) > limit) return false;
    prev = row;
  }
  return prev[target.length]! <= limit;
}

// An empty alternative exposes the engine's capture names and numbers even without a matching sample.
export function captures(re: RegExp) {
  const empty = new RegExp('(?:' + re.source + ')|', re.flags).exec('')!;
  return { names: Object.keys(empty.groups ?? {}), numbers: Array.from({ length: empty.length - 1 }, (_, i) => String(i + 1)) };
}

const placeholder = /\{(\w+)\}/g;
export function interpolate(template: string, match: RegExpExecArray): string {
  return template.replace(placeholder, (_, key: string) => (key === 'match' ? match[0] : (match.groups?.[key] ?? match[Number(key)] ?? '')));
}

function validate(s: Workshop, re: RegExp) {
  const { names, numbers } = captures(re);
  for (const token of s.template.matchAll(placeholder)) {
    if (!['match', ...names, ...numbers].includes(token[1]!)) throw new Error('Unknown capture ' + token[0] + ' in the alert template.');
  }
  if (['below', 'above', 'date'].includes(s.filter) && s.field && !names.includes(s.field))
    throw new Error('Select an existing capture for the filter.');
  switch (s.filter) {
    case 'below':
    case 'above':
      if (!Number.isFinite(s.amount)) throw new Error('Enter a number to compare.');
      break;
    case 'date':
      if (!Number.isInteger(s.days) || s.days < 0 || s.days > 36500) throw new Error('Enter a day range up to 100 years.');
      break;
    case 'fuzzy':
      if (!/^[\p{L}\p{N}]{1,64}$/u.test(s.term) || ![1, 2, 3].includes(s.distance))
        throw new Error('Enter a single word of up to 64 letters or digits and choose a distance.');
      break;
    case 'meaning':
      if (!s.intent.trim()) throw new Error('Describe the meaning to check with Jev.');
      break;
    case 'off':
      break;
    default:
      throw new Error('Choose a supported filter.');
  }
}

function rejection(s: Workshop, m: RegExpExecArray, now: number): string | null {
  const value = s.field ? (m.groups?.[s.field] ?? '') : m.input;
  switch (s.filter) {
    case 'below':
    case 'above': {
      const amount = value.replaceAll(',', '').match(/[+-]?\d+(?:\.\d+)?/)?.[0];
      if (!amount) return 'No number';
      return (s.filter === 'below' ? +amount < s.amount : +amount > s.amount) ? null : 'Not ' + s.filter + ' ' + s.amount;
    }
    case 'date': {
      const day = value.match(/\d{4}-\d{2}-\d{2}/)?.[0];
      if (!day || !Number.isFinite(Date.parse(day)) || !new Date(day).toISOString().startsWith(day)) return 'Invalid date';
      return day >= localDay(0, now) && day <= localDay(s.days, now) ? null : 'Outside dates';
    }
    case 'fuzzy': {
      const target = [...s.term.toLowerCase()];
      return (m.input.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => similar(w, target, s.distance)) ? null : 'Spelling differs';
    }
    default:
      return null;
  }
}

/** The local decision is shared by live tests, archive checks, and rule execution. Only actual runs ask Jev. */
export function prepareText(c: TextMatch) {
  const s = c.workshop;
  const re = s ? workshopRegex(s) : compileKeywordPattern(textPattern(c));
  if (s) validate(s, re);
  const intent = s?.filter === 'meaning' ? s.intent : null;
  const check = (text: string, now = Date.now()) => {
    const match = re.exec(text);
    const reason = !match ? 'No match' : s ? rejection(s, match, now) : null;
    const alert = match && !reason && s?.template ? interpolate(s.template, match) : null;
    return { match, reason, alert };
  };
  return { re, intent, check };
}
export type PreparedText = ReturnType<typeof prepareText>;
