// The text a rule's pattern reads. People see a name where Discord sends `<@id>`, yet a pattern may be about the token as sent.
// Which one is decided by what the pattern does with the message, never by how the pattern is written.
import { DISCORD_TOKEN } from '@shared/discordText';

/** The fewest digits DISCORD_TOKEN takes as an id. */
const MIN_ID_DIGITS = 15;
/** The id, or a timestamp's seconds, that ends a token. */
const TOKEN_NUMBER = /-?\d+(?=(?::\w)?>$)/;
/** What tells one kind of token from another and from plain text. */
const TOKEN_SIGNS = /[@#&!:/]/g;
/** Takes the place of a character in a decoy: like the signs, neither a letter, a digit nor a space. */
const BLANK = '·';

interface Token {
  /** Where it starts in the message as sent. */
  at: number;
  sent: string;
  number: string;
  /** The name people see, or null without one; undefined until first needed. */
  name?: string | null;
}

/** Turns one token into the text that stands for it. */
type Form = (token: Token) => string;

/** A text with its tokens written out, and where the numbers of those written as sent are. */
interface Written {
  text: string;
  numbers: { start: number; end: number }[];
}

const decoy = (open: string, number: (sent: string) => string, close: string): Form => ({ sent }) =>
  open + sent.replace(TOKEN_NUMBER, number).slice(1, -1) + close;
/** An id with the digit at `i` blanked, which leaves runs shorter than an id. */
const cutId = (id: string, i: number): string => (id.length < MIN_ID_DIGITS ? id : id.slice(0, i) + BLANK + id.slice(i + 1));
/** The two cuts are far apart, so any short run of digits is whole after one of them. */
const cutEarly = (id: string): string => cutId(id, id.length - MIN_ID_DIGITS);
const cutLate = (id: string): string => cutId(id, MIN_ID_DIGITS - 1);
const withoutSigns = (form: Form): Form => (token) => form(token).replace(TOKEN_SIGNS, BLANK);

/**
 * What a pattern that isn't about tokens can also meet inside one: a lone bracket, a sign and a number (`@45`, `#12`), digits
 * or a long word. Each is as long as the token, and none has an opening bracket with a sign, or a whole id.
 */
const DECOYS: readonly Form[] = [
  withoutSigns(decoy('<', cutEarly, BLANK)),
  decoy(BLANK, cutEarly, BLANK),
  decoy(BLANK, cutLate, '>'),
  withoutSigns(decoy(BLANK, (id) => 'x'.repeat(id.length), BLANK)),
];

/** Where `re` first matches, or -1; anywhere inside a token's number is one place. */
function placeOf(re: RegExp, text: string, numbers: Written['numbers']): number {
  const at = re.exec(text)?.index ?? -1;
  return numbers.find(({ start, end }) => at >= start && at < end)?.start ?? at;
}

/** One message's text, for any pattern to read. */
export class PatternText {
  private readonly tokens: Token[];

  /** `readable` gives a token as the name people see, or unchanged when it has none. */
  constructor(private readonly text: string, private readonly readable: (token: string) => string) {
    this.tokens = Array.from(text.matchAll(DISCORD_TOKEN), ({ 0: sent, index: at }) => ({ at, sent, number: TOKEN_NUMBER.exec(sent)?.[0] ?? '' }));
  }

  /**
   * What `re` reads: a token as sent when `re` spells out its id, or when swapping such tokens for decoys changes whether or
   * where `re` matches; every other token as people read it.
   */
  readBy(re: RegExp): string {
    if (!this.tokens.length) return this.text;
    const spelled = (t: Token) => t.number.length >= MIN_ID_DIGITS && re.source.includes(t.number);
    const nameless = (t: Token) => this.nameOf(t) === null;
    return this.aboutTokens(re, spelled, () => true)
      // A pattern that wants a name can want a token without one too, as sent.
      ?? (this.tokens.some(nameless) && !this.tokens.every(nameless) ? this.aboutTokens(re, spelled, nameless) : null)
      ?? this.write((t) => (spelled(t) ? t.sent : this.shown(t))).text;
  }

  /** The text with the `asked` tokens as sent, or null when `re` does the same with a decoy in their place. */
  private aboutTokens(re: RegExp, spelled: (t: Token) => boolean, asked: (t: Token) => boolean): string | null {
    const write = (form: Form) => this.write((t) => (spelled(t) ? t.sent : asked(t) ? form(t) : this.shown(t)));
    const { text, numbers } = write((t) => t.sent);
    const place = placeOf(re, text, numbers);
    return DECOYS.some((form) => placeOf(re, write(form).text, numbers) === place) ? null : text;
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
    return this.nameOf(token) ?? token.sent.replace(TOKEN_NUMBER, '').slice(1, -1);
  }

  private write(form: Form): Written {
    const numbers: Written['numbers'] = [];
    let text = '';
    let from = 0;
    for (const token of this.tokens) {
      text += this.text.slice(from, token.at);
      const written = form(token);
      if (written === token.sent && token.number) {
        const start = text.length + written.search(TOKEN_NUMBER);
        numbers.push({ start, end: start + token.number.length });
      }
      text += written;
      from = token.at + token.sent.length;
    }
    return { text: text + this.text.slice(from), numbers };
  }
}
