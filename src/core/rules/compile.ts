// Compiles rule gates/regexes per reload. Message facts load lazily once; gates, narrowing and direct matches require no Jev.
import type { PreparedText } from '@cujuju/solidjs-pattern-workshop/engine';
import { DISCORD_TOKEN } from '@shared/discordText';
import type { Platform } from '@shared/links';
import type { ContentKind } from '@shared/messageContent';
import { runsOnMissed, type RuleSpec } from '@shared/rules';
import { asksJev } from '@shared/ruleKinds';
import type { RawUser } from '@shared/discord';
import type { Hit } from './hit';
import type { Db } from '../db';
import { THREAD_KINDS_SQL } from '../queries/channelScope';
import { contentReader } from '../queries/messageContent';
import { readableText } from '../queries/readableText';
import { ruleText, type TextMessage } from '../arrival';
import type { QuestionContext } from '../jev/messageQuestions';
import type { RuleQuestion } from '../jev/questions';
import type { RuleKinds, PreparedMatch, PreparedFilter, MatchContext } from './kinds';
import type { LoadedRule, RuleRow } from './ruleStore';

/** A rule ready to evaluate: its spec, and its conditions as sets and a regex. */
export interface CompiledRule {
  id: number;
  name: string;
  armedAt: number;
  discordSend: boolean;
  builtin: string | null;
  spec: RuleSpec;
  guilds: Set<string> | null;
  channels: Set<string> | null;
  authors: Set<string> | null;
  managed: string | null;
  matches: PreparedMatch[];
  filters: PreparedFilter[];
  /** Nothing in its match: the gates and narrowing alone decide (e.g. every voice message). */
  byNarrow: boolean;
  /** Its match can hold without asking Jev: any direct part, or with matchAll only direct parts. */
  matchesDirectly: boolean;
}

/** In a pattern's source, what stands for the sign after a token's `<`: the sign itself, or a class or wildcard that takes it (no space or digit does). */
const TOKEN_SIGN = String.raw`(?:[@#:/.]|\\[@#:/wWDS]|a\)?\??:|t:|id:|\[(?:\^|[^\]]*(?:[@#:/]|\\[wWDS])))`;
/** Groups opened before the sign, with their earlier alternatives. */
const OPENED_GROUPS = String.raw`(?:\((?:\?:)?(?:[^()|]*\|)*)*`;
/** A pattern written for tokens as Discord sends them: `<` (not a named group's or lookbehind's) and a token's sign, an id, or that many digits. */
const WRITTEN_FOR_TOKENS = new RegExp(String.raw`(?<!\(\?|\\k)<\??${OPENED_GROUPS}${TOKEN_SIGN}|\d{15,21}|(?:\\d|\[0-9\])\{1[5-9]`);

/** The id, or a timestamp's seconds, that ends a DISCORD_TOKEN. */
const TOKEN_NUMBER = /-?\d+(?=(?::\w)?>$)/;
/** Tokens without their numbers: nobody reads those, and no word takes their place. */
const withoutTokenNumbers = (text: string): string => text.replace(DISCORD_TOKEN, (token) => token.replace(TOKEN_NUMBER, ''));

const setOf = <T>(xs: T[] | undefined): Set<T> | null => (xs?.length ? new Set(xs) : null);
/** A site as written: lowercase, without a leading "www.". */
const site = (host: string): string =>
  host
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');

/** An enabled rule whose spec reads, ready to evaluate; null otherwise. Throws never: a bad pattern was refused on save. */
export function compileRule(r: LoadedRule, kinds: RuleKinds): CompiledRule | null {
  if (!r.spec || r.row.enabled !== 1) return null;
  if (kinds.unavailableRule(r.spec)) return null;
  try {
    return compileSpec(r.row, r.spec, kinds);
  } catch {
    return null;
  }
}

/** A spec compiled for one rule row; a bad pattern throws. */
export function compileSpec(
  row: Pick<RuleRow, 'id' | 'name' | 'armed_at' | 'discord_send' | 'builtin'>,
  spec: RuleSpec,
  kinds: RuleKinds,
): CompiledRule {
  const { gates, match, narrow } = spec;
  const matches = match.map((p) => kinds.prepareMatch(p));
  return {
    id: row.id,
    name: row.name,
    armedAt: row.armed_at,
    discordSend: row.discord_send === 1,
    builtin: row.builtin,
    spec,
    guilds: setOf(gates.guildIds),
    channels: setOf(gates.channelIds),
    authors: setOf(gates.authorIds),
    managed: row.builtin,
    matches,
    filters: narrow.map((p) => kinds.prepareFilter(p)),
    byNarrow: !match.length,
    matchesDirectly: spec.matchAll
      ? match.every((p, i) => !!matches[i]!.direct && !asksJev(p))
      : matches.some((p) => !!p.direct),
  };
}

/** What one message is: where it is, what it carries, its links and tags; each read from the database once, when first asked. */
export class MessageFacts {
  private placeRow?: { guildId: string | null; parentId: string | null };
  private kinds?: Set<ContentKind>;
  private linkRows?: { platform: Platform; host: string }[];
  private readable?: string;
  private plain?: string;
  private readonly text: string;
  private readonly memoized = new Map<string, unknown>();

  constructor(
    private readonly db: Db,
    private readonly readContents: (messageId: string) => Set<ContentKind>,
    readonly m: TextMessage,
  ) {
    this.text = ruleText(m);
  }

  place(): { guildId: string | null; parentId: string | null } {
    this.placeRow ??= (this.db
      .prepare(
        `SELECT guild_id AS guildId, CASE WHEN kind IN (${THREAD_KINDS_SQL}) THEN parent_id END AS parentId FROM channels WHERE id = ?`,
      )
      .get(this.m.channelId) as { guildId: string | null; parentId: string | null } | undefined) ?? {
      guildId: null,
      parentId: null,
    };
    return this.placeRow;
  }

  contents(): Set<ContentKind> {
    this.kinds ??= this.readContents(this.m.id);
    return this.kinds;
  }

  links(): { platform: Platform; host: string }[] {
    this.linkRows ??= (
      this.db
        .prepare(
          'SELECT l.platform, l.url FROM message_links ml JOIN links l ON l.id = ml.link_id WHERE ml.message_id = ?',
        )
        .all(this.m.id) as { platform: Platform; url: string }[]
    ).map((l) => ({ platform: l.platform, host: hostOf(l.url) }));
    return this.linkRows;
  }

  /** Its text as people read it: mentions as the names Discord shows (readableText). */
  readableText(): string {
    this.readable ??= readableText(this.db, this.m.channelId, this.text);
    return this.readable;
  }

  /** The conditions in the editor and live rules, over the text as people read it: none meets an id. A pattern written for tokens reads them as sent, so one it excludes counts. */
  checkText(pattern: PreparedText, now = Date.now()) {
    if (!this.text) return null;
    const text = WRITTEN_FOR_TOKENS.test(pattern.re.source) ? this.text : (this.plain ??= withoutTokenNumbers(this.readableText()));
    const result = pattern.check(text, now);
    return result.reason ? null : result;
  }

  /** Reads once per message, including a result of undefined. */
  memo<T>(key: string, read: () => T): T {
    if (!this.memoized.has(key)) this.memoized.set(key, read());
    return this.memoized.get(key) as T;
  }

  /** A view whose memo keys belong to one plugin; host reads retain their shared cache. */
  scoped(pluginId: string): MessageFacts {
    const view = Object.create(this) as MessageFacts;
    view.place = this.place.bind(this);
    view.contents = this.contents.bind(this);
    view.links = this.links.bind(this);
    view.readableText = this.readableText.bind(this);
    view.memo = (key, read) => this.memo(`${pluginId}\0${key}`, read);
    return view;
  }
}

function hostOf(url: string): string {
  try {
    return site(new URL(url).hostname);
  } catch {
    return '';
  }
}

/** Builds MessageFacts for messages of one database; the contents query is prepared once. */
export const factsReader = (db: Db): ((m: TextMessage) => MessageFacts) => {
  const read = contentReader(db);
  return (m) => new MessageFacts(db, read, m);
};

/** Checks armed time, edits, missed messages, author and location in cost order. Missed messages require both acceptance and an applicable action. */
export function gatesPass(r: CompiledRule, f: MessageFacts, a: QuestionContext): boolean {
  const { m } = f;
  const g = r.spec.gates;
  if (m.ts < r.armedAt || (a.edit && !g.edits)) return false;
  if (!a.live && !(g.missed && r.spec.actions.some(runsOnMissed))) return false;
  return scopePasses(r, f);
}

/** Where and who only: the gates a message older than the rule (history) is held to. */
export function scopePasses(r: CompiledRule, f: MessageFacts): boolean {
  if (r.authors && r.authors.has(f.m.authorId) === !!r.spec.gates.authorsNot) return false;
  return placePasses(r, f);
}

/** Where: a picked channel (or a thread of one) or any channel of a picked server, a union as the picker offers them (inPlacesSql). */
function placePasses(r: Pick<CompiledRule, 'channels' | 'guilds'>, f: MessageFacts): boolean {
  if (!r.channels && !r.guilds) return true;
  const { guildId, parentId } = f.place();
  return !!(r.channels?.has(f.m.channelId) || (parentId !== null && r.channels?.has(parentId)) || (guildId !== null && r.guilds?.has(guildId)));
}

/** Every narrowing filter must hold. */
export function narrowPasses(r: CompiledRule, facts: MessageFacts): boolean {
  return r.filters.every((f) => f.test(f.config, { m: facts.m, facts }));
}

/** The message, cached facts and rule identity available to direct matches and Jev questions. */
export const matchContext = (r: CompiledRule, facts: MessageFacts, self: RawUser | null = null): MatchContext => ({
  m: facts.m,
  facts,
  rule: r,
  self,
});
/**
 * A match needing no Jev after gates and narrowing pass: any direct hit, or with matchAll a direct hit from every part
 * (the first one's hit returned); narrowing alone when no match parts exist.
 */
export function directMatch(r: CompiledRule, facts: MessageFacts, self: RawUser | null = null): Hit | null {
  if (r.byNarrow) return { kind: 'pattern', probability: null, highlight: null };
  const ctx = matchContext(r, facts, self);
  let first: Hit | null = null;
  for (const p of r.matches) {
    const hit = p.direct?.(p.config, ctx) ?? null;
    if (hit && !r.spec.matchAll) return hit;
    if (!hit && r.spec.matchAll) return null;
    first ??= hit;
  }
  return first;
}

/**
 * The rule’s Jev question, or null when no registered match asks one; built-in owner questions require the owner to be
 * known. With matchAll, every part that asks nothing must hit directly first.
 */
export function questionMatch(r: CompiledRule, facts: MessageFacts, self: RawUser | null) {
  const ctx = matchContext(r, facts, self);
  let asked: RuleQuestion | null = null;
  for (const p of r.matches) {
    const question = p.question?.(p.config, ctx) ?? null;
    if (question && !r.spec.matchAll) return question;
    if (question) asked ??= question;
    else if (r.spec.matchAll && !p.direct?.(p.config, ctx)) return null;
  }
  return asked;
}
