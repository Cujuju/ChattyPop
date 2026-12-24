// Syntax highlighting for text attachments: Shiki, its JavaScript regex engine (the page's CSP allows no WASM), and a
// theme whose colors are --cp-code-* tokens, so each app theme colors code. Shiki and its grammars load on first use.
import type { HighlighterCore, ThemedToken } from 'shiki/core';
import { bundledLanguagesInfo } from 'shiki/langs';

/** No grammar: the text as written. */
export const PLAIN_LANGUAGE = 'text';

const THEME = 'chattypop';

/** Grammars by every name Shiki knows them by: id and aliases. */
const byName = new Map(bundledLanguagesInfo.flatMap((l) => [l.id, ...(l.aliases ?? [])].map((n) => [n, l] as const)));

/** The languages a reader can pick, by display name. */
export const LANGUAGES: readonly { id: string; name: string }[] = [
  { id: PLAIN_LANGUAGE, name: 'Plain text' },
  ...bundledLanguagesInfo.map((l) => ({ id: l.id, name: l.name })).sort((a, b) => a.name.localeCompare(b.name)),
];

/** The grammar a file ending names (Shiki id or alias), else plain text. */
export const languageFor = (extension: string): string => byName.get(extension)?.id ?? PLAIN_LANGUAGE;

async function loadHighlighter(): Promise<HighlighterCore> {
  const [{ createCssVariablesTheme, createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([import('shiki/core'), import('shiki/engine/javascript')]);
  return createHighlighterCore({ themes: [createCssVariablesTheme({ name: THEME, variablePrefix: '--cp-code-' })], langs: [], engine: createJavaScriptRegexEngine() });
}

let highlighter: Promise<HighlighterCore> | null = null;
/** One highlighter per window. A failed load is forgotten, so the next use tries again. */
const core = (): Promise<HighlighterCore> =>
  (highlighter ??= loadHighlighter().catch((err: unknown) => {
    highlighter = null;
    throw err;
  }));

/** A line's colored runs; a token's color is a var(--cp-code-…) reference. */
export type CodeLine = ThemedToken[];

/** The text as written, one run per line. */
export const plainLines = (text: string): CodeLine[] => text.split('\n').map((content) => [{ content, offset: 0 }]);

/** The text split into lines of colored runs, its grammar loaded first; plain without a grammar or when loading fails. */
export async function highlightLines(text: string, language: string): Promise<CodeLine[]> {
  const info = byName.get(language);
  if (!info) return plainLines(text);
  try {
    const h = await core();
    if (!h.getLoadedLanguages().includes(info.id)) await h.loadLanguage(info.import);
    return h.codeToTokensBase(text, { lang: info.id, theme: THEME });
  } catch {
    return plainLines(text);
  }
}
