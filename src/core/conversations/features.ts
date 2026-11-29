// What the chooser knows about a message and its earlier candidate parents.
import { find } from 'linkifyjs';
import { MS_PER_S } from '@shared/units';

/** One message as the chooser sees it. */
export interface ChooserMessage {
  id: string;
  authorId: string;
  ts: number;
  /** Lowercased words long enough to carry a topic. */
  words: ReadonlySet<string>;
  question: boolean;
  /** Users @mentioned in the text. */
  mentions: readonly string[];
  contentCues?: {
    length: number;
    briefness: number;
    endsWithQuestion: boolean;
    hasMedia: boolean;
    reaction: boolean;
  };
}

/** Earlier messages can contribute their own archived reply facts. */
export interface ChooserCandidate extends ChooserMessage {
  replyTo: string | null;
  /** The author of the message this one replies to, when it is a Discord reply to a stored message. */
  repliesToAuthor: string | null;
}

/** Shorter words are mostly function words ("the", "and", "you"), which say nothing about a topic. */
export const TOPIC_WORD_MIN_LENGTH = 4;
const WORD = /[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu;
const STOPWORDS = new Set(`
  about above across after again against almost already also although always among another anyone anything around
  because before being below between both could didn't does doesn't doing don't down during each either else enough
  even ever every everyone everything first from going gonna gotta hadn't hasn't haven't having have here here's
  hers herself himself however into isn't it's itself just kinda know last least less like likely maybe might more
  most much must myself need neither never next none nothing once only onto other ought ours ourselves over really
  same seems shall should since some somebody someone something sometimes still such sure than thank thanks that
  that's their theirs them themselves then there there's these they they're thing things think this those though
  through thus together totally under unless until upon used using very wanna want wasn't well went were weren't
  we're we've what what's whatever when whenever where wherever whether which while whoever whom whose will wish
  with within without won't would wouldn't yeah you're you've your yours yourself yourselves
`.trim().split(/\s+/));

const DISCORD_TOKENS = /<(?:[@#][!&]?\d+|a?:[\w]+:\d+|t:\d+(?::\w)?)>/g;
const REACTION = /^(?:(?:k|ok(?:ay)?|yes|yep|yup|yeah|nah|nope|lol+|lmao+|rofl|(?:ha){2,}h?|thanks|ty|nice|wow|same|true|exactly)[.!?\s]*|[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\s]+)$/iu;
/** Longer text gets no short-response score unless it is an acknowledgment or reaction. */
const BRIEF_REPLY_CHARS = 40;

export function topicWords(text: string): Set<string> {
  const tokens = text.toLowerCase().replaceAll('’', "'").match(WORD) ?? [];
  return new Set(tokens.filter((w) => w.length >= TOPIC_WORD_MIN_LENGTH && !STOPWORDS.has(w)));
}

/** Content cues computed once per archive row, before it enters any candidate window. */
export function messageFeatures(content: string, hasPayloadMedia: boolean): Pick<ChooserMessage, 'words' | 'question' | 'contentCues'> {
  // A bare domain has a period; an explicit URL can also use a single-label host.
  const urls = content.includes('.') || content.includes('://') ? find(content, 'url') : [];
  let withoutUrls = '';
  let end = 0;
  for (const url of urls) {
    withoutUrls += content.slice(end, url.start) + ' ';
    end = url.end;
  }
  withoutUrls += content.slice(end);
  const text = withoutUrls.replace(DISCORD_TOKENS, ' ').trim();
  const reaction = REACTION.test(withoutUrls.trim()) || (text === '' && /<a?:[\w]+:\d+>/.test(withoutUrls));
  return {
    words: topicWords(text),
    question: text.includes('?'),
    contentCues: {
      length: text.length,
      briefness: reaction ? 1 : Math.max(0, 1 - text.length / BRIEF_REPLY_CHARS),
      endsWithQuestion: text.endsWith('?'),
      hasMedia: hasPayloadMedia || urls.length > 0,
      reaction,
    },
  };
}

/** Feature names, in vector order. */
export const FEATURES = [
  /** log of how many messages back the candidate is (the previous message: 0). */
  'distance',
  /** log seconds between the candidate and the message. */
  'delay',
  'sameAuthor',
  /** The message @mentions the candidate's author. */
  'mentionsAuthor',
  /** The candidate @mentions the message's author. */
  'mentionedBy',
  /** The candidate is its author's latest message among the candidates. */
  'latestByAuthor',
  /** The candidate replied to the message's author. */
  'answeredAuthor',
  /** The message's author spoke just before the candidate: a back-and-forth. */
  'followsAuthor',
  'question',
  /** log(1 + shared topic words weighted by their rarity in the window). */
  'sharedWords',
  /** The message's author spoke after the candidate. */
  'authorSpokeSince',
  'immediatePrevious',
  'reciprocalDistance',
  /** Delay relative to the median gap within this channel window. */
  'relativeDelay',
  /** Largest gap between the candidate and the new message, relative to the window cadence. */
  'interveningPause',
  'pairAdjacentTurns',
  'pairReplyTurns',
  'firstAfterOwn',
  'latestByAuthorAfterOwn',
  'burstStart',
  'burstEnd',
  'candidateReplyCount',
  'answeredByAuthor',
  'sharedAuthorReplyTarget',
  'candidateLength',
  'candidateHasMedia',
  'candidateReaction',
  'endsWithQuestion',
  'briefRecency',
  'briefQuestion',
  'briefMedia',
] as const;
export const FEATURE_COUNT = FEATURES.length;
const F = Object.fromEntries(FEATURES.map((name, i) => [name, i])) as Record<(typeof FEATURES)[number], number>;

const logSeconds = (ms: number): number => Math.log1p(Math.max(0, ms) / MS_PER_S);

/** A word unique to one candidate gets full weight; common words contribute less. */
function sharedWordWeights(words: ReadonlySet<string>, candidates: readonly ChooserCandidate[]): Float64Array | undefined {
  if (!words.size) return undefined;
  const weights = new Float64Array(candidates.length);
  const matches: number[] = [];
  for (const word of words) {
    matches.length = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i]!.words.has(word)) matches.push(i);
    }
    const weight = 2 / (1 + matches.length);
    for (const i of matches) weights[i]! += weight;
  }
  return weights;
}

function medianGap(candidates: readonly ChooserCandidate[]): number {
  const gaps = [];
  for (let i = 1; i < candidates.length; i++) gaps.push(candidates[i]!.ts - candidates[i - 1]!.ts);
  gaps.sort((a, b) => a - b);
  const middle = Math.floor(gaps.length / 2);
  const median = gaps.length % 2 ? gaps[middle]! : ((gaps[middle - 1] ?? 0) + (gaps[middle] ?? 0)) / 2;
  // A burst can have identical timestamps. Keep the cadence scale at least one second.
  return Math.max(MS_PER_S, median);
}

function increment(counts: Map<string, number>, id: string): void {
  counts.set(id, (counts.get(id) ?? 0) + 1);
}

/** Writes one row per candidate (same order as `candidates`, oldest first) into `rows`, which holds FEATURE_COUNT numbers per row. */
export function candidateFeatures(m: ChooserMessage, candidates: readonly ChooserCandidate[], rows: Float64Array): void {
  const n = candidates.length;
  const latestByAuthor = new Map<string, number>();
  const pairTurns = new Map<string, number>();
  const pairReplies = new Map<string, number>();
  const firstOwnReplyTo = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const c = candidates[i]!;
    const previousAuthor = candidates[i - 1]?.authorId;
    latestByAuthor.set(c.authorId, i);
    if (c.authorId === m.authorId) {
      if (previousAuthor !== undefined && previousAuthor !== m.authorId) increment(pairTurns, previousAuthor);
      if (c.repliesToAuthor && c.repliesToAuthor !== m.authorId) increment(pairReplies, c.repliesToAuthor);
      if (c.replyTo && !firstOwnReplyTo.has(c.replyTo)) firstOwnReplyTo.set(c.replyTo, i);
    } else {
      if (previousAuthor === m.authorId) increment(pairTurns, c.authorId);
      if (c.repliesToAuthor === m.authorId) increment(pairReplies, c.authorId);
    }
  }
  const lastOwn = latestByAuthor.get(m.authorId) ?? -1;
  const cadence = medianGap(candidates);
  const shared = sharedWordWeights(m.words, candidates);
  const receivedReplies = new Map<string, number>();
  const receivedFromAuthor = new Set<string>();
  const briefness = m.contentCues?.briefness ?? 0;
  let nextTs = m.ts;
  let largestGap = 0;
  for (let i = n - 1; i >= 0; i--) {
    const c = candidates[i]!;
    const row = i * FEATURE_COUNT;
    const other = c.authorId !== m.authorId;
    const distance = n - i;
    const delay = Math.max(0, m.ts - c.ts);
    const latest = latestByAuthor.get(c.authorId) === i;
    const previousAuthor = candidates[i - 1]?.authorId;
    const previousSame = previousAuthor === c.authorId;
    const nextSame = candidates[i + 1]?.authorId === c.authorId;
    const content = c.contentCues;
    largestGap = Math.max(largestGap, nextTs - c.ts);
    nextTs = c.ts;

    rows[row + F.distance] = Math.log(distance);
    rows[row + F.delay] = logSeconds(delay);
    rows[row + F.sameAuthor] = other ? 0 : 1;
    rows[row + F.mentionsAuthor] = other && m.mentions.includes(c.authorId) ? 1 : 0;
    rows[row + F.mentionedBy] = other && c.mentions.includes(m.authorId) ? 1 : 0;
    rows[row + F.latestByAuthor] = latest ? 1 : 0;
    rows[row + F.answeredAuthor] = other && c.repliesToAuthor === m.authorId ? 1 : 0;
    rows[row + F.followsAuthor] = other && previousAuthor === m.authorId ? 1 : 0;
    rows[row + F.question] = c.question ? 1 : 0;
    rows[row + F.sharedWords] = Math.log1p(shared?.[i] ?? 0);
    rows[row + F.authorSpokeSince] = lastOwn > i ? 1 : 0;
    rows[row + F.immediatePrevious] = distance === 1 ? 1 : 0;
    rows[row + F.reciprocalDistance] = 1 / distance;
    rows[row + F.relativeDelay] = Math.log1p(delay / cadence);
    rows[row + F.interveningPause] = largestGap / (largestGap + cadence);
    rows[row + F.pairAdjacentTurns] = Math.log1p(pairTurns.get(c.authorId) ?? 0);
    rows[row + F.pairReplyTurns] = Math.log1p(pairReplies.get(c.authorId) ?? 0);
    rows[row + F.firstAfterOwn] = lastOwn >= 0 && i === lastOwn + 1 ? 1 : 0;
    rows[row + F.latestByAuthorAfterOwn] = lastOwn >= 0 && i > lastOwn && latest ? 1 : 0;
    rows[row + F.burstStart] = !previousSame && nextSame ? 1 : 0;
    rows[row + F.burstEnd] = previousSame && !nextSame ? 1 : 0;
    rows[row + F.candidateReplyCount] = Math.log1p(receivedReplies.get(c.id) ?? 0);
    rows[row + F.answeredByAuthor] = receivedFromAuthor.has(c.id) ? 1 : 0;
    rows[row + F.sharedAuthorReplyTarget] = other && c.replyTo && (firstOwnReplyTo.get(c.replyTo) ?? n) < i ? 1 : 0;
    rows[row + F.candidateLength] = Math.log1p(content?.length ?? 0);
    rows[row + F.candidateHasMedia] = content?.hasMedia ? 1 : 0;
    rows[row + F.candidateReaction] = content?.reaction ? 1 : 0;
    rows[row + F.endsWithQuestion] = content?.endsWithQuestion ? 1 : 0;
    rows[row + F.briefRecency] = briefness / distance;
    rows[row + F.briefQuestion] = c.question ? briefness : 0;
    rows[row + F.briefMedia] = content?.hasMedia ? briefness : 0;

    if (c.replyTo) {
      increment(receivedReplies, c.replyTo);
      if (!other) receivedFromAuthor.add(c.replyTo);
    }
  }
}
