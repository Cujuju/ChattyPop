// The text a rule's pattern reads. People see a name where Discord sends `<@id>`, yet a pattern may be about the token as sent.
// Which one is decided by what the pattern does with the message, never by how the pattern is written.
import { DISCORD_TOKEN } from '@shared/discordText';

/** The fewest digits DISCORD_TOKEN takes as an id. */
const MIN_ID_DIGITS = 15;
/** The id, or a timestamp's seconds, that ends a token. */
const TOKEN_NUMBER = /-?\d+(?=(?::\w)?>$)/;
/** What tells one kind of token from another and from plain text. */
const TOKEN_SIGNS = /[@#&!:/]/g;
/** What takes a character's place in a decoy: ASCII as tokens are, and no letter, digit, space or token's sign. A pattern gets one it doesn't name. */
const BLANKS = ['`', '~', ';'] as const;
/** A long word that is also a hex code, as hashes are. */
const WORD = 'bd';

interface Token {
  /** Where it starts in the message as sent. */
  at: number;
  sent: string;
  number: string;
  /** The name people see, or null without one; undefined until first needed. */
  name?: string | null;
}

/** Turns a token as sent into text of the same length that stands for it. */
type Form = (sent: string) => string;

/** A text with its tokens written out, and where the numbers of those not shown as people read them are. */
interface Written {
  text: string;
  numbers: { start: number; end: number }[];
}

const asSent: Form = (sent) => sent;
/**
 * What a pattern that isn't about tokens can also meet inside one: a lone bracket, a sign and a number (`@45`, `#12`), digits
 * or a long word. Each is as long as the token, and none has an opening bracket with a sign, or a whole id.
 */
function decoysWith(blank: string): readonly Form[] {
  const decoy = (open: string, number: (sent: string) => string, close: string): Form => (sent) =>
    open + sent.replace(TOKEN_NUMBER, number).slice(1, -1) + close;
  const withoutSigns = (form: Form): Form => (sent) => form(sent).replace(TOKEN_SIGNS, blank);
  /** An id with the digit at `i` blanked, which leaves runs shorter than an id. */
  const cutId = (id: string, i: number): string => (id.length < MIN_ID_DIGITS ? id : id.slice(0, i) + blank + id.slice(i + 1));
  // The middle cut keeps both ends intact when a pattern requires a short number at each end.
  const cutEarly = (id: string): string => cutId(id, id.length - MIN_ID_DIGITS);
  const cutMiddle = (id: string): string => cutId(id, Math.floor(id.length / 2));
  const cutLate = (id: string): string => cutId(id, MIN_ID_DIGITS - 1);
  const asWord = (id: string): string => WORD.repeat(id.length).slice(0, id.length);
  return [
    withoutSigns(decoy('<', cutEarly, blank)), decoy(blank, cutLate, blank), decoy(blank, cutEarly, '>'),
    withoutSigns(decoy(blank, cutMiddle, blank)), withoutSigns(decoy(blank, asWord, blank)),
  ];
}
const DECOYS = BLANKS.map((blank) => ({ blank, forms: decoysWith(blank) }));
const decoysFor = (re: RegExp): readonly Form[] => (DECOYS.find(({ blank }) => !re.source.includes(blank)) ?? DECOYS[0]!).forms;

/** The token with other digits, none that `re` names: a number an id happens to have must not hide that `re` is about the token. */
function renumbered(re: RegExp): Form {
  // As in an id, the first isn't 0 and they vary.
  const unnamed = [...'1234567890'].filter((d) => !re.source.includes(d));
  const digits = unnamed.length > 1 ? unnamed : ['1', '2'];
  return (sent) => sent.replace(TOKEN_NUMBER, (number) => number.replace(/\d/g, (_digit, i: number) => digits[i % digits.length]!));
}

/** Where `re` first matches and which of its groups take part; a match that starts inside a token's number is just that. */
function outcomeOf(re: RegExp, { text, numbers }: Written): string {
  const match = re.exec(text);
  if (!match) return '';
  const number = numbers.find(({ start, end }) => match.index >= start && match.index < end);
  return number ? `in ${number.start}` : [match.index, ...match.slice(1).map((group) => group !== undefined)].join();
}

/** One message's text, for any pattern to read. */
export class PatternText {
  private readonly tokens: Token[];

  /** `readable` gives a token as the name people see, or unchanged when it has none. */
  constructor(private readonly text: string, private readonly readable: (token: string) => string) {
    this.tokens = Array.from(text.matchAll(DISCORD_TOKEN), ({ 0: sent, index: at }) => ({ at, sent, number: TOKEN_NUMBER.exec(sent)?.[0] ?? '' }));
  }

  /**
   * What `re` reads: a token as sent when `re` spells out its id, or when swapping such tokens for decoys changes what `re`
   * finds; every other token as people read it.
   */
  readBy(re: RegExp): string {
    if (!this.tokens.length) return this.text;
    const spelled = (t: Token) => t.number.length >= MIN_ID_DIGITS && re.source.includes(t.number);
    const nameless = (t: Token) => this.nameOf(t) === null;
    const mixed = () => this.tokens.some(nameless) && !this.tokens.every(nameless);
    const decoys = decoysFor(re);
    for (const number of [asSent, renumbered(re)]) {
      // A pattern that wants a name can want a token without one too, as sent.
      for (const asked of [() => true, nameless]) {
        if (asked === nameless && !mixed()) continue;
        const write = (form: Form) => this.write((t) => (spelled(t) ? t.sent : asked(t) ? form(number(t.sent)) : null));
        const outcome = outcomeOf(re, write(asSent));
        if (decoys.every((form) => outcomeOf(re, write(form)) !== outcome)) return this.write((t) => (spelled(t) || asked(t) ? t.sent : null)).text;
      }
    }
    return this.write((t) => (spelled(t) ? t.sent : null)).text;
  }

  private nameOf(token: Token): string | null {
    if (token.name === undefined) {
      const name = this.readable(token.sent);
      token.name = name === token.sent ? null : name;
    }
    return token.name;
  }

  /** A token as people read it: its name, or what is left without the brackets and number nobody sees. */
  private shown(token: Token): string {
    const name = this.nameOf(token);
    if (name !== null) return name;
    const label = token.sent.replace(TOKEN_NUMBER, '').slice(1, -1);
    // A bare mention prefix must not join the following word into a name like @here.
    const next = this.text[token.at + token.sent.length];
    return /^[@#]/.test(label) && next && /\S/.test(next) ? label + ' ' : label;
  }

  /** The message with each token in the form given, or as people read it for null. */
  private write(formOf: (token: Token) => string | null): Written {
    const numbers: Written['numbers'] = [];
    let text = '';
    let from = 0;
    for (const token of this.tokens) {
      text += this.text.slice(from, token.at);
      const form = formOf(token);
      if (form !== null && token.number) {
        const start = text.length + token.sent.search(TOKEN_NUMBER);
        numbers.push({ start, end: start + token.number.length });
      }
      text += form ?? this.shown(token);
      from = token.at + token.sent.length;
    }
    return { text: text + this.text.slice(from), numbers };
  }
}
