// The three archive text indexes, shared by app and plugin search.
import { linkMetadataAllowedSql } from './linkMetadata';
import { pluginLinkTextSql } from './messageText';

/** A word's last FTS5 token needs this many characters to match as a prefix; shorter ones (ai, go, C) match whole words only. */
export const FTS_PREFIX_MIN_CHARS = 3;
/** FTS5's default unicode61 tokenizer splits text on characters other than letters and numbers. */
const TOKEN_SEPARATOR = /[^\p{L}\p{N}]+/u;

/** One literal FTS5 phrase; `prefix` lets it match longer words once its last token is FTS_PREFIX_MIN_CHARS long. */
export function ftsTerm(word: string, prefix: boolean): string {
  const last = word.split(TOKEN_SEPARATOR).filter(Boolean).at(-1) ?? '';
  return `"${word.replace(/"/g, '""')}"${prefix && [...last].length >= FTS_PREFIX_MIN_CHARS ? '*' : ''}`;
}

/** The text indexes a search reads. */
export const SEARCH_INDEXES = ['fts_messages', 'fts_derived_texts', 'fts_links'] as const;

/** Builds a parameterized union over message, derived and link text, selecting over message alias `m`; `hit` is the index row's id. */
export function searchIndexUnion(
  query: string,
  select: (fts: string, hit: string) => string,
  joins: string,
  filters: string,
  params: readonly (string | number)[],
  metadataScope: { sql: string; params: readonly (string | number)[] },
): { sql: string; params: (string | number)[] } {
  // CROSS JOIN keeps each FTS index ahead of candidate lookups, regardless of channel size or planner statistics.
  const sources = [
    ['fts_messages', 'f', 'fts_messages f CROSS JOIN messages m ON m.seq = f.rowid'],
    ['fts_derived_texts', 'fd', 'fts_derived_texts fd CROSS JOIN derived_texts d ON d.seq = fd.rowid CROSS JOIN messages m ON m.id = d.message_id'],
    ['fts_links', 'fl', 'fts_links fl CROSS JOIN links l ON l.id = fl.rowid CROSS JOIN message_links ml ON ml.link_id = fl.rowid CROSS JOIN messages m ON m.id = ml.message_id'],
  ] as const;
  return {
    sql: sources.map(([fts, alias, from]) => `${select(fts, `${alias}.rowid`)} FROM ${from} ${joins} WHERE ${fts} MATCH ?${filters}${fts === 'fts_links' ?
      ` AND (${pluginLinkTextSql('l')} IS NOT NULL OR ((${linkMetadataAllowedSql('l', 'title', metadataScope.sql)} OR l.title IS NULL)
        AND (${linkMetadataAllowedSql('l', 'description', metadataScope.sql)} OR l.description IS NULL)))` : ''}`).join(' UNION ALL '),
    params: sources.flatMap(([fts]) => [query, ...params, ...(fts === 'fts_links' ? [...metadataScope.params, ...metadataScope.params] : [])]),
  };
}
