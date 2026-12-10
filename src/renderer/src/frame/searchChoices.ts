// What `from:`, `mentions:`, `in:` and `server:` offer while their value is typed: archive people, archived channels and servers.
import { DM_GUILD_ID } from '@shared/discord';
import { SELF_VALUE, mentionedChannelId, mentionedUserId } from '@shared/searchQuery';
import { archivedChannelById, archivedChannels, channelSigil, directory, type ArchivedChannel } from '@/state/directory';
import type { PersonMatch } from '@shared/contract';
import { selfId } from '@/state/ownMessages';
import { shownChannelId } from '@/state/shownChannel';
import { SEARCH_CHOICES_MAX, choicesRevision, findSearchAuthors, findSearchPeople, searchPersonById, searchText } from '@/state/search';
import { serverTerm, type FilterChoice, type NamedChoiceSources, type QueryChip, type SearchFilter } from './searchFilters';

const lower = (s: string): string => s.toLowerCase();

/** Items whose name contains `partial`, those starting with it first, else in their given order (sort is stable); at most SEARCH_CHOICES_MAX. */
const best = <T>(items: readonly T[], name: (t: T) => string, partial: string): T[] => {
  const p = lower(partial);
  const later = (t: T): number => Number(!lower(name(t)).startsWith(p));
  return items
    .filter((t) => lower(name(t)).includes(p))
    .sort((a, b) => later(a) - later(b))
    .slice(0, SEARCH_CHOICES_MAX);
};

/** A person as a choice; the value is the username. */
const personChoice = (p: PersonMatch): FilterChoice => ({
  label: p.name,
  // A username names one person; one never seen with a username is named by id, as the person view links them.
  value: p.username ?? `<@${p.id}>`,
  detail: p.username ? `@${p.username}` : undefined,
  lead: { kind: 'person', id: p.id, avatar: p.avatar },
});

/** People the query can find matching what is typed (the most active before a first letter), as findSearchAuthors ranks them. */
const people = async (partial: string): Promise<FilterChoice[]> => (await findSearchAuthors(partial, searchText(), shownChannelId())).map(personChoice);

/** Anyone a finished value names, posted or not, for its chip: the one a `<@id>` names, else matches by name. */
async function person(value: string): Promise<FilterChoice[]> {
  const id = mentionedUserId(value.trim());
  return (await (id ? searchPersonById(id) : findSearchPeople(value))).map(personChoice);
}

/** What the owner is called among `mentions:` choices; typing it, or `me`, offers them. */
const YOU_LABEL = 'You';

/** The owner, as `mentions:me` names them. */
const youChoice = (): FilterChoice => {
  const id = selfId();
  return { label: YOU_LABEL, value: SELF_VALUE, detail: 'Pings you, your roles, or @everyone', lead: id ? { kind: 'person', id, avatar: null } : undefined };
};
const namesYou = (partial: string): boolean => [SELF_VALUE, lower(YOU_LABEL)].some((n) => n.startsWith(lower(partial.trim())));

/** The owner when what is typed names them, then anyone matching it (mentioned people needn't have posted). */
async function mentioned(partial: string): Promise<FilterChoice[]> {
  const people = (await findSearchPeople(partial)).map(personChoice);
  return [...(namesYou(partial) ? [youChoice()] : []), ...people].slice(0, SEARCH_CHOICES_MAX);
}

/** The person a finished `mentions:` value names: the owner for `me`, else as `from:`. */
const mentionedPerson = (value: string): FilterChoice[] | Promise<FilterChoice[]> => (lower(value.trim()) === SELF_VALUE ? [youChoice()] : person(value));

/** Archived server channels (DMs have no name `in:` matches), with their server's icon. One whose name another server's channel contains also adds `server:`. */
function channels(partial: string): FilterChoice[] {
  const all = archivedChannels().filter((c) => c.guildId !== DM_GUILD_ID);
  const sharedElsewhere = (c: (typeof all)[number]): boolean => all.some((o) => o.guildId !== c.guildId && lower(o.name).includes(lower(c.name)));
  return best(all, (c) => c.name, partial).map((c) => ({ ...channelChoice(c, c.name), narrow: sharedElsewhere(c) ? serverTerm(c.guildName) : undefined }));
}

/** A channel as a choice whose value is `value`, with its server's icon. */
function channelChoice(c: ArchivedChannel, value: string): FilterChoice {
  const icon = directory().find((g) => g.id === c.guildId)?.icon ?? null;
  return { label: c.name, value, detail: c.guildName, lead: { kind: 'server', id: c.guildId, name: c.guildName, icon }, sigil: channelSigil(c) };
}

/** The channel a finished `in:` value names, for its chip: the one a `<#id>` names, else those matching by name. */
function channel(value: string): FilterChoice[] {
  const id = mentionedChannelId(value.trim());
  if (!id) return channels(value);
  const c = archivedChannelById(id);
  return c ? [channelChoice(c, value.trim())] : [];
}

/** Servers with archived channels. */
function servers(partial: string): FilterChoice[] {
  const archived = directory().filter((g) => g.id !== DM_GUILD_ID && g.channels.some((c) => c.optedIn));
  return best(archived, (g) => g.name, partial).map((g) => ({ label: g.name, value: g.name, lead: { kind: 'server', id: g.id, name: g.name, icon: g.icon } }));
}

export const namedChoiceSources: NamedChoiceSources = { people, person, mentioned, mentionedPerson, channels, channel, servers };

/** People a chip named, picked or looked up: their lookup is a core call, so a chip shows the answer once it has one. */
const knownPeople = new Map<string, FilterChoice | null>();
/** choicesRevision the known people were read at: a privacy change forgets them, as one may now be hidden. */
let knownRevision = 0;
const knownKey = (key: string, value: string): string => `${key}:${lower(value)}`;

/** Keeps a picked person, so its chip names them at once. */
export const rememberChoice = (key: string, choice: FilterChoice): void => void (choice.lead?.kind === 'person' && knownPeople.set(knownKey(key, choice.value), choice));

/**
 * The person, place or value `chip` names, for its label: the choice its filter offers for exactly its value. A channel
 * prefers the server a `server:` chip names. Null when none is exact (free text, an unknown name).
 */
export function chipChoice(chip: QueryChip, filter: SearchFilter | undefined, chips: readonly QueryChip[]): FilterChoice | null | Promise<FilterChoice | null> {
  if (!filter || chip.problem) return null;
  // Tracked: a chip names its person again after a privacy change.
  const revision = choicesRevision();
  if (revision !== knownRevision) {
    knownPeople.clear();
    knownRevision = revision;
  }
  const known = knownPeople.get(knownKey(chip.key, chip.value));
  if (known !== undefined) return known;
  const server = chips.find((c) => c.key === 'server' && !c.negated)?.value;
  const exact = (list: readonly FilterChoice[]): FilterChoice | null => {
    if (mentionedUserId(chip.value) || mentionedChannelId(chip.value)) return list[0] ?? null;
    const named = list.filter((c) => lower(c.value) === lower(chip.value));
    return named.find((c) => server !== undefined && lower(c.detail ?? '') === lower(server)) ?? named[0] ?? null;
  };
  const list = (filter.lookup ?? filter.choices)(chip.value);
  if (!(list instanceof Promise)) return exact(list);
  return list.then(
    (l) => {
      const choice = exact(l);
      if (revision === knownRevision) knownPeople.set(knownKey(chip.key, chip.value), choice);
      return choice;
    },
    () => null,
  );
}
