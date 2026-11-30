// What the chooser knows about a message and its earlier candidate parents.
import { find } from 'linkifyjs';
import { MS_PER_S } from '@shared/units';

/** One message as the chooser sees it. */
export interface ChooserMessage {
  id: string;
  authorId: string;
  ts: number;
  /** Lowercased distinctive words. */
  words: ReadonlySet<string>;
  question: boolean;
  /** Users @mentioned in the text. */
  mentions: readonly string[];
  /** Distinctive tokens from the author's username and display name. */
  authorNames?: readonly string[];
  entities?: {
    hosts?: ReadonlySet<string>;
  };
  contentCues?: {
    length: number;
    briefness: number;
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

/** Keep short technical terms and numbers, while discarding single-character words. */
export const TOPIC_WORD_MIN_LENGTH = 2;
const NAME_TOKEN_MIN_LENGTH = 3;
const STEM_MIN_LENGTH = 5;
const WORD_GRAM_LENGTH = 4;
const NEARBY_TURNS = 3;
const RECENT_TURNS = 8;
const WORD = /[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu;
const STOPWORDS = new Set(`
  am an as at be by do go he if in is it me my no of oh ok on or so to up us we
  all and any are bad but can cuz did due few for get got guy had has her hey him his how its let lol low may
  nah new nor not now off omg one our out put say see she sir the tho too try two use via was way who why yet yes you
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

const DISCORD_TOKENS = /<(?:@[!&]?\d+|#\d+|a?:\w+:\d+|t:\d+(?::\w)?)>/g;
const CUSTOM_EMOJI = /<a?:\w+:\d+>/;
const REACTION = /^(?:(?:k|ok(?:ay)?|yes|yep|yup|yeah|nah|nope|lol+|lmao+|rofl|(?:ha){2,}h?|thanks|ty|nice|wow|same|true|exactly)[.!?\s]*|[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f\s]+)$/iu;
/** Longer text gets no short-response score unless it is an acknowledgment or reaction. */
const BRIEF_REPLY_CHARS = 40;

export function topicWords(text: string): Set<string> {
  const tokens = text.toLowerCase().replaceAll('’', "'").match(WORD) ?? [];
  return new Set(tokens.filter((w) => w.length >= TOPIC_WORD_MIN_LENGTH && !STOPWORDS.has(w)));
}

export function authorNameTokens(username: string, displayName: string | null): string[] {
  return [...topicWords(displayName ? `${username} ${displayName}` : username)].filter((token) =>
    token.length >= NAME_TOKEN_MIN_LENGTH && /\p{L}/u.test(token) && !REACTION.test(token));
}

/** Content cues computed once per archive row, before it enters any candidate window. */
export function messageFeatures(content: string, hasPayloadMedia: boolean): Pick<ChooserMessage, 'words' | 'question' | 'contentCues' | 'entities'> {
  // A bare domain has a period; an explicit URL can also use a single-label host.
  const urls = content.includes('.') || content.includes('://') ? find(content, 'url') : [];
  let hosts: Set<string> | undefined;
  let withoutUrls = '';
  let end = 0;
  for (const url of urls) {
    withoutUrls += content.slice(end, url.start) + ' ';
    end = url.end;
    const host = URL.parse(url.href)?.hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (host) (hosts ??= new Set()).add(host);
  }
  withoutUrls += content.slice(end);
  const text = withoutUrls.replace(DISCORD_TOKENS, ' ').trim();
  const reaction = REACTION.test(withoutUrls.trim()) || (text === '' && CUSTOM_EMOJI.test(withoutUrls));
  return {
    words: topicWords(text),
    question: text.includes('?'),
    ...(hosts ? { entities: { hosts } } : {}),
    contentCues: {
      length: text.length,
      briefness: reaction ? 1 : Math.max(0, 1 - text.length / BRIEF_REPLY_CHARS),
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
  'burstStart',
  'burstEnd',
  'candidateReplyCount',
  'answeredByAuthor',
  'sharedAuthorReplyTarget',
  'candidateLength',
  'candidateHasMedia',
  'candidateReaction',
  'briefRecency',
  'briefQuestion',
  'sharedInflections',
  'sharedWordShare',
  'sharedWordGrams',
  'sharedHosts',
  'sameReplyTreeAsOwn',
  'latestInOwnReplyTree',
  'treeSize',
  'authorRepliedToCandidateAuthor',
  'candidateAuthorMentionedAuthor',
  'authorMentionedCandidateAuthor',
  'sharedWordsRecency',
  'unansweredAuthorReply',
  'questionUnanswered',
  'interruptedSelfContinuation',
  'mentionsAuthorByName',
  'mentionedByName',
  'isTopLexicalMatch',
  'lexicalGapOverSecond',
  'sharedWordGramsDistance',
  'sharedInflectionsDistance',
  'nearbyTurns',
  'recentTurns',
] as const;
export const FEATURE_COUNT = FEATURES.length;
const F = Object.fromEntries(FEATURES.map((name, i) => [name, i])) as Record<(typeof FEATURES)[number], number>;

const logSeconds = (ms: number): number => Math.log1p(Math.max(0, ms) / MS_PER_S);

function inflectionStem(word: string): string {
  if (word.length <= STEM_MIN_LENGTH || !/^[a-z]+$/.test(word)) return word;
  const singular = word.replace(/(ch|sh|ss|zz|x)es$/, '$1').replace(/ies$|(?<![isu])s$/, (suffix) => suffix === 'ies' ? 'y' : '');
  const base = singular.length >= STEM_MIN_LENGTH ? singular : word;
  const stem = base.replace(/(ing|ed|er|ly)$/, '');
  if (base === stem || stem.length < STEM_MIN_LENGTH) return base;
  const undoubled = stem.replace(/([bdgmnprt])\1$/, '$1');
  return undoubled.length >= STEM_MIN_LENGTH ? undoubled : stem;
}

interface LexicalIndex {
  stems: ReadonlySet<string>;
  grams: ReadonlySet<string>;
}

const lexicalCache = new WeakMap<ReadonlySet<string>, LexicalIndex>();

function lexicalIndex(words: ReadonlySet<string>): LexicalIndex {
  let index = lexicalCache.get(words);
  if (!index) {
    const stems = new Set<string>();
    const grams = new Set<string>();
    for (const word of words) {
      stems.add(inflectionStem(word));
      for (let i = 0; i + WORD_GRAM_LENGTH <= word.length; i++) grams.add(word.slice(i, i + WORD_GRAM_LENGTH));
    }
    index = { stems, grams };
    lexicalCache.set(words, index);
  }
  return index;
}

function gramSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const aIsSmaller = a.size <= b.size;
  const smaller = aIsSmaller ? a : b;
  if (!smaller.size) return 0;
  const larger = aIsSmaller ? b : a;
  let common = 0;
  for (const gram of smaller) if (larger.has(gram)) common++;
  return common / (a.size + b.size - common);
}

function sharesEntity(a?: ReadonlySet<string>, b?: ReadonlySet<string>): number {
  if (a && b) for (const item of a) if (b.has(item)) return 1;
  return 0;
}

function addressesName(words: ReadonlySet<string>, names?: readonly string[]): number {
  if (names && words.size) for (const name of names) if (words.has(name)) return 1;
  return 0;
}

/** A word unique to one candidate gets full weight; common words contribute less. */
function wordOverlap(words: ReadonlySet<string>, candidates: readonly ChooserCandidate[]) {
  if (!words.size) return undefined;
  const weights = new Float64Array(candidates.length);
  const covered = new Uint32Array(candidates.length);
  const inflections = new Uint32Array(candidates.length);
  const indexes = candidates.map((c) => lexicalIndex(c.words));
  const matches: number[] = [];
  for (const word of words) {
    matches.length = 0;
    const stem = inflectionStem(word);
    for (let i = 0; i < candidates.length; i++) {
      if (candidates[i]!.words.has(word)) {
        matches.push(i);
        covered[i]!++;
      } else if (indexes[i]!.stems.has(stem)) {
        covered[i]!++;
        inflections[i]!++;
      }
    }
    const weight = 2 / (1 + matches.length);
    for (const i of matches) weights[i]! += weight;
  }
  return { weights, covered, inflections, indexes };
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

/** The earlier message selected by the mention or continuation rule, or -1. */
export function ruleParentIndex(
  m: ChooserMessage, recent: readonly ChooserMessage[], end = recent.length, latestByAuthor?: ReadonlyMap<string, number>,
): number {
  for (const user of m.mentions) {
    if (user === m.authorId) continue;
    if (latestByAuthor) {
      const index = latestByAuthor.get(user);
      if (index !== undefined) return index;
    } else {
      for (let i = end - 1; i >= 0; i--) if (recent[i]!.authorId === user) return i;
    }
  }
  return recent[end - 1]?.authorId === m.authorId ? end - 1 : -1;
}

/** Writes one row per candidate (same order as `candidates`, oldest first) into `rows`, which holds FEATURE_COUNT numbers per row. */
export function candidateFeatures(m: ChooserMessage, candidates: readonly ChooserCandidate[], rows: Float64Array): void {
  const n = candidates.length;
  const latestByAuthor = new Map<string, number>();
  const pairTurns = new Map<string, number>();
  const pairReplies = new Map<string, number>();
  const firstOwnReplyTo = new Map<string, number>();
  const ownRepliesTo = new Set<string>();
  const ownMentions = new Set<string>();
  const mentionsToOwn = new Map<string, number>();
  const earlierById = new Map<string, number>();
  const roots = new Int32Array(n);
  const treeSizes = new Uint32Array(n);
  const treeLatest = new Int32Array(n);
  const ownTrees = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const c = candidates[i]!;
    const previousAuthor = candidates[i - 1]?.authorId;
    // A reply outside the window has no local parent. Other candidates follow the same rules as the linker.
    const parent = c.replyTo ? earlierById.get(c.replyTo) ?? -1 : ruleParentIndex(c, candidates, i, latestByAuthor);
    const root = parent < 0 ? i : roots[parent]!;
    roots[i] = root;
    treeSizes[root]!++;
    treeLatest[root] = i;
    earlierById.set(c.id, i);
    latestByAuthor.set(c.authorId, i);
    if (c.authorId === m.authorId) {
      ownTrees[root] = 1;
      if (previousAuthor !== undefined && previousAuthor !== m.authorId) increment(pairTurns, previousAuthor);
      if (c.repliesToAuthor && c.repliesToAuthor !== m.authorId) {
        increment(pairReplies, c.repliesToAuthor);
        ownRepliesTo.add(c.repliesToAuthor);
      }
      if (c.replyTo && !firstOwnReplyTo.has(c.replyTo)) firstOwnReplyTo.set(c.replyTo, i);
      for (const id of c.mentions) ownMentions.add(id);
    } else {
      if (previousAuthor === m.authorId) increment(pairTurns, c.authorId);
      if (c.repliesToAuthor === m.authorId) increment(pairReplies, c.authorId);
      if (c.mentions.includes(m.authorId)) increment(mentionsToOwn, c.authorId);
    }
  }
  const lastOwn = latestByAuthor.get(m.authorId) ?? -1;
  const cadence = medianGap(candidates);
  const overlap = wordOverlap(m.words, candidates);
  const grams = overlap ? lexicalIndex(m.words).grams : undefined;
  const receivedReplies = new Map<string, number>();
  const receivedFromAuthor = new Set<string>();
  const briefness = m.contentCues?.briefness ?? 0;
  let nextTs = m.ts;
  let largestGap = 0;
  let topLexical = 0;
  let secondLexical = 0;
  let topLexicalRow = 0;
  for (let i = n - 1; i >= 0; i--) {
    const c = candidates[i]!;
    const row = i * FEATURE_COUNT;
    const other = c.authorId !== m.authorId;
    const distance = n - i;
    const logDistance = Math.log(distance);
    const delay = Math.max(0, m.ts - c.ts);
    const latest = latestByAuthor.get(c.authorId) === i;
    const previousAuthor = candidates[i - 1]?.authorId;
    const previousSame = previousAuthor === c.authorId;
    const nextSame = candidates[i + 1]?.authorId === c.authorId;
    const content = c.contentCues;
    const mentionedBy = other && c.mentions.includes(m.authorId) ? 1 : 0;
    const answeredAuthor = other && c.repliesToAuthor === m.authorId ? 1 : 0;
    const authorSpokeSince = lastOwn > i ? 1 : 0;
    const sharedWords = Math.log1p(overlap?.weights[i] ?? 0);
    const sharedInflections = Math.log1p(overlap?.inflections[i] ?? 0);
    const candidateGrams = overlap?.indexes[i]?.grams;
    const sharedWordGrams = grams && candidateGrams ? gramSimilarity(grams, candidateGrams) : 0;
    const lexical = sharedWords + sharedInflections + sharedWordGrams;
    if (lexical > topLexical) {
      secondLexical = topLexical;
      topLexical = lexical;
      topLexicalRow = row;
    } else if (lexical > secondLexical) {
      secondLexical = lexical;
    }
    const replyCount = receivedReplies.get(c.id) ?? 0;
    const root = roots[i]!;
    const treeSize = treeSizes[root]!;
    const ownTree = treeSize > 1 && ownTrees[root] === 1;
    largestGap = Math.max(largestGap, nextTs - c.ts);
    nextTs = c.ts;

    rows[row + F.distance] = logDistance;
    rows[row + F.delay] = logSeconds(delay);
    rows[row + F.sameAuthor] = other ? 0 : 1;
    rows[row + F.mentionsAuthor] = other && m.mentions.includes(c.authorId) ? 1 : 0;
    rows[row + F.mentionedBy] = mentionedBy;
    rows[row + F.latestByAuthor] = latest ? 1 : 0;
    rows[row + F.answeredAuthor] = answeredAuthor;
    rows[row + F.followsAuthor] = other && previousAuthor === m.authorId ? 1 : 0;
    rows[row + F.question] = c.question ? 1 : 0;
    rows[row + F.sharedWords] = sharedWords;
    rows[row + F.authorSpokeSince] = authorSpokeSince;
    rows[row + F.immediatePrevious] = distance === 1 ? 1 : 0;
    rows[row + F.reciprocalDistance] = 1 / distance;
    rows[row + F.relativeDelay] = Math.log1p(delay / cadence);
    rows[row + F.interveningPause] = largestGap / (largestGap + cadence);
    rows[row + F.pairAdjacentTurns] = Math.log1p(pairTurns.get(c.authorId) ?? 0);
    rows[row + F.pairReplyTurns] = Math.log1p(pairReplies.get(c.authorId) ?? 0);
    rows[row + F.firstAfterOwn] = lastOwn >= 0 && i === lastOwn + 1 ? 1 : 0;
    rows[row + F.burstStart] = !previousSame && nextSame ? 1 : 0;
    rows[row + F.burstEnd] = previousSame && !nextSame ? 1 : 0;
    rows[row + F.candidateReplyCount] = Math.log1p(replyCount);
    rows[row + F.answeredByAuthor] = receivedFromAuthor.has(c.id) ? 1 : 0;
    rows[row + F.sharedAuthorReplyTarget] = other && c.replyTo && (firstOwnReplyTo.get(c.replyTo) ?? n) < i ? 1 : 0;
    rows[row + F.candidateLength] = Math.log1p(content?.length ?? 0);
    rows[row + F.candidateHasMedia] = content?.hasMedia ? 1 : 0;
    rows[row + F.candidateReaction] = content?.reaction ? 1 : 0;
    rows[row + F.briefRecency] = briefness / distance;
    rows[row + F.briefQuestion] = c.question ? briefness : 0;
    rows[row + F.sharedInflections] = sharedInflections;
    rows[row + F.sharedWordShare] = overlap ? overlap.covered[i]! / m.words.size : 0;
    rows[row + F.sharedWordGrams] = sharedWordGrams;
    rows[row + F.sharedHosts] = sharesEntity(m.entities?.hosts, c.entities?.hosts);
    rows[row + F.sameReplyTreeAsOwn] = ownTree ? 1 : 0;
    rows[row + F.latestInOwnReplyTree] = ownTree && treeLatest[root] === i ? 1 : 0;
    rows[row + F.treeSize] = Math.log1p(treeSize);
    rows[row + F.authorRepliedToCandidateAuthor] = ownRepliesTo.has(c.authorId) ? 1 : 0;
    rows[row + F.candidateAuthorMentionedAuthor] = other && (mentionsToOwn.get(c.authorId) ?? 0) > mentionedBy ? 1 : 0;
    rows[row + F.authorMentionedCandidateAuthor] = other && ownMentions.has(c.authorId) ? 1 : 0;
    rows[row + F.sharedWordsRecency] = sharedWords / distance;
    rows[row + F.unansweredAuthorReply] = answeredAuthor * (1 - authorSpokeSince);
    rows[row + F.questionUnanswered] = c.question && replyCount === 0 ? 1 : 0;
    rows[row + F.interruptedSelfContinuation] = other ? 0 : authorSpokeSince;
    rows[row + F.mentionsAuthorByName] = other ? addressesName(m.words, c.authorNames) : 0;
    rows[row + F.mentionedByName] = other ? addressesName(c.words, m.authorNames) : 0;
    rows[row + F.isTopLexicalMatch] = 0;
    rows[row + F.lexicalGapOverSecond] = 0;
    rows[row + F.sharedWordGramsDistance] = sharedWordGrams * logDistance;
    rows[row + F.sharedInflectionsDistance] = sharedInflections * logDistance;
    rows[row + F.nearbyTurns] = distance <= NEARBY_TURNS ? 1 : 0;
    rows[row + F.recentTurns] = distance <= RECENT_TURNS ? 1 : 0;

    if (c.replyTo) {
      increment(receivedReplies, c.replyTo);
      if (!other) receivedFromAuthor.add(c.replyTo);
    }
  }
  if (n > 1 && topLexical > secondLexical) {
    rows[topLexicalRow + F.isTopLexicalMatch] = 1;
    rows[topLexicalRow + F.lexicalGapOverSecond] = topLexical - secondLexical;
  }
}
