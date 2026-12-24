import { api } from '@/api';
import { createSignal } from 'solid-js';
import type { PersonMatch, SearchHit } from '@shared/contract';
import { DEFAULT_SEARCH_SORT, normalizeSavedSearches, normalizeSearchSort, type SearchSort } from '@shared/searchQuery';
import { SETTINGS_KEYS } from '@shared/settings';
import { errorText } from '@/ui/format';
import { onAppEvent } from './events';
import { batchWrites } from '@plugin-sdk/renderer/containment';
import { createSetting } from '@plugin-sdk/renderer/settings';

/** Results shown in the Search panel (the phone's dropdown). */
const RESULT_LIMIT = 30;
/** Wait for a pause in typing before querying. */
const QUERY_DEBOUNCE_MS = 150;
/**
 * Plugins' search rankers (ctx.search.rerank; Jev re-rank) run only after a longer pause, when the query is likely
 * finished: one request per search, not per keystroke.
 */
const RANK_PAUSE_MS = 1000;

/** People, channels or servers listed for a `from:`, `in:` or `server:` value: as many as Discord's autocomplete lists. */
export const SEARCH_CHOICES_MAX = 10;

/** People whose name, username or a server nickname contains `query`. */
export const findSearchPeople = (query: string): Promise<PersonMatch[]> => api.core.findPeople(query, SEARCH_CHOICES_MAX);

/** People a `from:` in `query` can find, named like `name`; those in the shown channel's server first. */
export const findSearchAuthors = (name: string, query: string, shownChannelId: string | null): Promise<PersonMatch[]> =>
  api.core.findSearchAuthors(name, query, shownChannelId, SEARCH_CHOICES_MAX);

/** The person a `from:<@id>` names. */
export const searchPersonById = (id: string): Promise<PersonMatch[]> => api.core.peopleByIds([id]);

export const [searchText, setSearchText] = createSignal('');
/** The last search's results; an earlier query's stay listed while searchPending. */
export const [searchHits, setSearchHits] = createSignal<SearchHit[]>([]);
/** The search for what is typed has not settled. Every search announces itself, also one replacing another still running. */
const [searchPending, setSearchPending] = createSignal(false, { equals: false });
/** Why the last search failed; null when it answered. */
const [searchFailure, setSearchFailure] = createSignal<string | null>(null);
export { searchFailure, searchPending };
/** The dropdown is open (it covers the chat area, so the native Discord view must hide). */
export const [searchOpen, setSearchOpen] = createSignal(false);
/** The results' order; Relevance alone lets plugins' search rankers reorder them. */
export const [searchSort, storeSearchSort] = createSetting<SearchSort>(SETTINGS_KEYS.searchSort, DEFAULT_SEARCH_SORT, normalizeSearchSort);
/** A focus request no search field has taken yet. */
const [searchFocusPending, setSearchFocusPending] = createSignal(false);
export { searchFocusPending };

/** The field that took focus clears the request. */
export function searchFocusTaken(): void {
  setSearchFocusPending(false);
}

/** Requests focus when a search field is available. */
export function requestSearchFocus(): void {
  setSearchFocusPending(true);
}

/** This window's searches: each new one cancels the one before it in core, so typing never queues stale scans. */
const SEARCH_CALLER = crypto.randomUUID();

let timer: ReturnType<typeof setTimeout> | undefined;
let rankTimer: ReturnType<typeof setTimeout> | undefined;
/** The latest query's ticket: an answer to any earlier one, cleared ones included, is dropped. */
let latest = 0;

/** Ends the latest search with its results, or none and why it failed. */
const settleSearch = (hits: SearchHit[], failure: string | null = null): void => batchWrites(() => {
  setSearchHits(hits);
  setSearchFailure(failure);
  setSearchPending(false);
});

/** Debounces full-text results, then relevance rankers. Drops superseded query answers; ranker failures preserve order. */
export function querySearch(text: string): void {
  clearTimeout(timer);
  clearTimeout(rankTimer);
  const ticket = ++latest;
  const empty = !text.trim();
  batchWrites(() => {
    setSearchText(text);
    if (empty) settleSearch([]);
    else setSearchPending(true);
  });
  if (empty) return;
  const sort = searchSort();
  timer = setTimeout(() => {
    void api.core.searchMessages(text, RESULT_LIMIT, sort, SEARCH_CALLER).then((hits) => {
      if (ticket !== latest) return;
      settleSearch(hits);
      if (sort !== 'relevance' || hits.length < 2) return; // a time order stands; one hit has nothing to reorder
      rankTimer = setTimeout(() => {
        void api.core.rankSearch(text, hits).then(
          (ranked) => void (ranked && ticket === latest && setSearchHits(ranked)),
          () => undefined, // keep the full-text order
        );
      }, RANK_PAUSE_MS);
    }, (err: unknown) => {
      // An older ticket was cancelled by a newer search, or by a privacy change, which searches again.
      if (ticket === latest) settleSearch([], errorText(err));
    });
  }, QUERY_DEBOUNCE_MS);
}

/** Changes the results' order and searches again in it. */
export function setSearchSort(sort: SearchSort): void {
  storeSearchSort(sort);
  if (searchText().trim()) querySearch(searchText());
}

export const [savedSearches, setSavedSearches] = createSetting<string[]>(SETTINGS_KEYS.savedSearches, [], normalizeSavedSearches);

export const isSavedSearch = (query: string): boolean => savedSearches().includes(query.trim());

/** Saves the query (newest first), or removes it when already saved. */
export function toggleSavedSearch(query: string): void {
  const q = query.trim();
  if (!q) return;
  setSavedSearches(isSavedSearch(q) ? savedSearches().filter((s) => s !== q) : [q, ...savedSearches()]);
}

/** Changes when privacy mode does: value choices read before may name hidden people or places, or miss ones now shown. */
const [choicesRevision, setChoicesRevision] = createSignal(0);
export { choicesRevision };

// Privacy mode changed: results may be hidden or back, so none stay listed while the search runs again.
onAppEvent('privacy-changed', () => {
  setChoicesRevision((n) => n + 1);
  setSearchHits([]);
  if (searchText().trim()) querySearch(searchText());
});
