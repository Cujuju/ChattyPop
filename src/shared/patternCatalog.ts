// Each entry supplies both the matching source and its lesson. Configurable entries compile in guidedPattern.
const entry = (label: string, source: string, hint: string) => ({ label, source, hint });
const digit = '\\d+(?:\\.\\d+)?';
const num = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{2})?';
const id = '\\d{17,20}';
const host = '(?:[a-z\\d](?:[a-z\\d-]*[a-z\\d])?\\.)+[a-z]{2,}';
const oct = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
export const catalog = {
  fixed: entry('Exact text', '', 'Match this phrase as written. \\s+ between words accepts one or more spaces or line breaks.'),
  list: entry('One of these', '', 'The vertical bar | means “or”. (?:…) keeps the choices together without saving a capture.'),
  word: entry('Any word', '[\\p{L}\\p{N}]+', '[\\p{L}\\p{N}]+ accepts one or more letters or digits. It stops at spaces and punctuation.'),
  words: entry('Any phrase', '\\S+(?:\\s+\\S+)*', '\\S+ reads one word. The repeated group allows more words after it.'),
  number: entry('Number', '\\d+(?!\\d)', '\\d+ accepts one or more digits. Choose a length below to limit the number.'),
  price: entry('Price', '\\$\\d+(?:\\.\\d{2})?(?!\\d|\\.\\d)', '\\$ finds a dollar sign and \\d+ reads the digits. The cents are optional.'),
  date: entry('Date', '\\d{4}-\\d{2}-\\d{2}', 'Match a year, month and day in the form 2026-12-16. This checks the format only.'),
  url: entry('Link', 'https?:\\/\\/\\S+', 'The s? makes the s in https optional. \\S+ reads until a space.'),
  group: entry('Group', '', 'Each piece keeps its matching rule. Ungroup to edit those rules individually.'),
  except: entry('Anything except', '', 'Reject the listed words at this position, then read one word.'),
  starts: entry('Word starts with', '', 'Match the beginning of a word, then allow more letters or digits.'),
  ends: entry('Word ends with', '', 'Allow any beginning but require this ending.'),
  contains: entry('Word contains', '', 'Look for these characters anywhere inside one word.'),
  letters: entry('Letters with length', '', 'Choose how many letters to accept. Braces set the minimum and maximum.'),
  upper: entry('Uppercase', '(?-i:\\p{Lu}+)', 'Turn off case folding inside this block and require uppercase letters.'),
  lower: entry('Lowercase', '(?-i:\\p{Ll}+)', 'Match lowercase letters even if other blocks ignore case.'),
  chars: entry('Custom characters', '', 'Use a character set. Ranges such as A-Z, 0-9 and a trailing hyphen work here.'),
  unicode: entry('Unicode letters', '\\p{L}+', 'Match letters across writing systems with the Unicode Letter property.'),
  emoji: entry(
    'Emoji',
    '(?:\\p{Regional_Indicator}{2}|\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*(?:\\u200D\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*)*)',
    'Match pictographs, common joined emoji and flags.',
  ),
  decimal: entry('Decimal', '\\d+\\.\\d+', 'A literal decimal point separates two runs of digits.'),
  signed: entry('Signed number', '[+-]?' + digit, 'A plus or minus sign is optional.'),
  percent: entry('Percentage', digit + '\\s*%', 'Allow a decimal and spaces before the percent sign.'),
  thousands: entry('Thousands', '\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?', 'Require groups of three digits after a comma.'),
  money: entry(
    'Money',
    '(?:[$€£¥]|USD|CAD|GBP|EUR|JPY|AUD)\\s*' + num + '(?![\\d,]|\\.\\d)',
    'Accept common currency symbols or codes, comma grouping and optional cents.',
  ),
  currency: entry('Currency code', '(?:USD|CAD|GBP|EUR|JPY|AUD|CNY|INR|CHF)', 'Choose a common three-letter currency code.'),
  localdate: entry('Numeric date', '\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}', 'Day or month first. Checks the shape of the date.'),
  written: entry(
    'Written month',
    '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\s+\\d{1,2}(?:,?\\s+\\d{4})?',
    'English month, day and optional year.',
  ),
  time12: entry('12-hour time', '(?:0?[1-9]|1[0-2]):[0-5]\\d\\s*[ap]m', 'Require an hour, minutes and AM or PM.'),
  time24: entry('24-hour time', '(?:[01]?\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?', 'Seconds are optional.'),
  duration: entry(
    'Duration',
    digit + '\\s*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\\b',
    'A quantity and a time unit, such as 15 mins or 2h.',
  ),
  zone: entry(
    'Time zone',
    '(?:(?:UTC|GMT)(?:[+-]\\d{1,2}(?::\\d{2})?)?|[ECMP][SD]T|[A-Za-z]+\\/[A-Za-z_]+)',
    'Common North American zones, UTC offsets or region/city forms.',
  ),
  email: entry('Email', '[\\w.+-]+@' + host, 'A common email format, including addresses with a plus tag.'),
  domain: entry('Domain', host, 'One or more domain labels and a letter suffix.'),
  ip: entry('IPv4', oct + '(?:\\.' + oct + '){3}', 'Four numbers from 0 to 255 separated by dots.'),
  path: entry('URL path', '\\/[^\\s?#]*', 'Read a path up to a space, query or fragment.'),
  mention: entry('User mention', '<@!?' + id + '>', 'A Discord user token in the original message text.'),
  role: entry('Role mention', '<@&' + id + '>', 'A Discord role token contains an ampersand.'),
  channel: entry('Channel mention', '<#' + id + '>', 'A Discord channel token starts with a hash.'),
  invite: entry(
    'Server invite',
    '(?:https?:\\/\\/)?(?:discord\\.gg|discord\\.com\\/invite)\\/[\\w-]+',
    'Accept a Discord invite code with or without the URL scheme.',
  ),
  emote: entry('Custom emoji', '<a?:[\\w]+:' + id + '>', 'The optional a also matches animated Discord emoji.'),
  timestamp: entry('Discord timestamp', '<t:-?\\d+(?::[tTdDfFR])?>', 'A Unix timestamp with an optional display format.'),
  version: entry('Version', 'v?\\d+\\.\\d+\\.\\d+(?:[-+][\\w.-]+)?', 'Three components with an optional prefix and suffix.'),
  commit: entry('Commit hash', '[a-fA-F\\d]{7,40}', 'A short or full hexadecimal Git hash.'),
  issue: entry('Issue number', '#\\d+', 'A hash followed by an issue number.'),
  order: entry('Order ID', '(?:ORD[- ]?|Order\\s*#?)\\d+', 'Common order prefixes followed by digits.'),
  sku: entry('SKU', '[A-Za-z]{2,}[-_]\\w+(?:[-_]\\w+)*', 'A product code with a letter prefix and separated components.'),
  uuid: entry('UUID', '[\\da-fA-F]{8}(?:-[\\da-fA-F]{4}){3}-[\\da-fA-F]{12}', 'Five hexadecimal groups separated by hyphens.'),
  tracking: entry('Tracking number', '(?:1Z[\\dA-Za-z]{16}|\\d{12,22})', 'Common 1Z or numeric shipment identifiers.'),
  quoted: entry('Quoted text', '(?:"[^"]*"|“[^”]*”|\\x27[^\\x27]*\\x27)', 'Match a pair of quotes and the text inside.'),
  brackets: entry('Parentheses', '\\([^()]*\\)', 'One pair of parentheses, without nested pairs.'),
  hashtag: entry('Hashtag', '#[\\p{L}\\p{N}_]+', 'A hash followed by letters, numbers or underscores.'),
  multi: entry('Multiline text', '[\\s\\S]+', 'Read across line breaks. Use shortest match to stop at the first following block.'),
  reuse: entry('Same as earlier', '', 'A backreference repeats the text saved by a previous capture.'),
};
export type Kind = keyof typeof catalog;

export const links = {
  space: ['Any whitespace', '\\s+', 'One or more spaces, tabs or line breaks.'],
  one: ['Exactly one space', '\\x20', 'One ordinary space.'],
  none: ['Touching', '', 'Nothing between the blocks.'],
  optional: ['Optional space', '\\x20?', 'Zero or one ordinary space.'],
  any: ['Anything', '[\\s\\S]*?', 'Allow any text, even across lines.'],
  near: ['Up to N words', '', 'Set a maximum distance measured in words.'],
  line: ['Same line', '[^\\r\\n]*?', 'Allow anything except a new line.'],
  either: ['Either order', '\\s+', 'Try both orders of this pair with whitespace in between.'],
  newline: ['Line breaks', '(?:\\r?\\n)+', 'Require one or more line breaks.'],
  punct: ['Optional punctuation', '\\s*[,.;:!?-]?\\s*', 'Allow one punctuation mark and optional whitespace.'],
} as const;
export type Link = keyof typeof links;
