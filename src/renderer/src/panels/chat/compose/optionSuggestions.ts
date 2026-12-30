// Option suggestions include choices, booleans, entities and app results. Tags each response to exclude stale values.
import { suggest } from '@/state/commandDraft';
import { entityKind, entityQuery, listedChoices, type FilledOption } from '@/state/commandOptions';
import { searchEntities } from '@/state/commands';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import type { CommandOption } from '@shared/commands';
import { createEffect, createMemo, createResource, createSignal, on, type Accessor } from 'solid-js';

/** Debounces paced app-suggestion requests. */
const AUTOCOMPLETE_DEBOUNCE_MS = 300;

export interface Suggestion {
  label: string;
  /** A person's account name beside their display name. */
  hint: string | null;
  filled: FilledOption;
}

/** Suggestions for `option` as `query` is typed; `pending` while an answer for the current text is on its way. */
export interface OptionSuggestions {
  items: Accessor<Suggestion[]>;
  pending: Accessor<boolean>;
  error: Accessor<string | null>;
}

interface Ask {
  option: CommandOption;
  query: string;
  /** The other options' values: an app's suggestions may depend on them. */
  context: string;
}

const sameAsk = (a: Ask | null, b: Ask | null): boolean => a?.option.name === b?.option.name && a?.query === b?.query && a?.context === b?.context;

export function createOptionSuggestions(o: {
  channelId: string;
  guildId: string;
  option: Accessor<CommandOption | undefined>;
  query: Accessor<string>;
  context: Accessor<string>;
}): OptionSuggestions {
  // Only options whose list is looked up; one question per option and text.
  const current = createMemo(
    (): Ask | null => {
      const option = o.option();
      return option && (entityKind(option) || option.autocomplete) ? { option, query: o.query(), context: option.autocomplete ? o.context() : '' } : null;
    },
    null,
    { equals: sameAsk },
  );
  // Entity searches read local data and go at once; an app is asked after a pause in typing.
  const [asked, setAsked] = createSignal<Ask | null>(null, { equals: sameAsk });
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  createEffect(
    on(current, (ask) => {
      clearTimeout(timer);
      if (!ask || !ask.option.autocomplete) return void setAsked(ask);
      timer = setTimeout(() => setAsked(ask), AUTOCOMPLETE_DEBOUNCE_MS);
    }),
  );
  const [found] = createResource(asked, async (ask) => {
    const kind = entityKind(ask.option);
    const list: Suggestion[] = kind
      ? (await searchEntities(kind, o.guildId, entityQuery(ask.query), ask.option.channelTypes)).map((c) => ({ label: c.label, hint: c.hint, filled: { value: c.id, label: c.label } }))
      : (await suggest(o.channelId, o.guildId, ask.option, ask.query)).map((c) => ({ label: c.name, hint: null, filled: { value: c.value, label: c.name } }));
    return { ask, list };
  });
  const answered = (): boolean => !found.error && sameAsk(found.latest?.ask ?? null, current());

  return {
    items: () => {
      const option = o.option();
      if (!option) return [];
      if (!current()) return listedChoices(option, o.query()).map((filled) => ({ label: filled.label, hint: null, filled }));
      return answered() ? found.latest!.list : [];
    },
    pending: () => current() !== null && !answered() && !found.error,
    error: () => (found.error && current() ? (found.error instanceof Error ? found.error.message : String(found.error)) : null),
  };
}
