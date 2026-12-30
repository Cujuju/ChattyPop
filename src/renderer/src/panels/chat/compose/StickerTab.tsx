import { For, Show, createMemo, createSignal } from 'solid-js';
import { PickerSearch, PickerSection, guildOrder, normalQuery } from '@/panels/chat/compose/PickerParts';
import { directory } from '@/state/directory';
import { expressionCatalog, loaded } from '@/state/expressions';
import { look } from '@/theme/look';
import { errorText } from '@/ui/format';
import { StickerArt } from '@/ui/StickerArt';
import { canUseSticker, type GuildSticker, type Sticker } from '@shared/compose';
import styles from './ExpressionPicker.module.css';

interface Group {
  key: string;
  title: string;
  stickers: (Sticker & { guildId?: string })[];
}

/** Every server's stickers (this channel's server first), then Discord's sticker packs; clicking one sends it. */
export function StickerTab(props: { guildId: string; onPick: (stickerId: string) => void }) {
  const [query, setQuery] = createSignal('');
  const matches = (s: Sticker, q: string): boolean => !q || s.name.toLowerCase().includes(q) || s.tags.toLowerCase().includes(q);

  const groups = createMemo((): Group[] => {
    const q = normalQuery(query());
    const c = loaded(expressionCatalog);
    if (!c) return [];
    const byGuild = (id: string): GuildSticker[] => c.stickers.filter((s) => s.guildId === id && matches(s, q));
    const guildName = (id: string): string => directory().find((g) => g.id === id)?.name ?? 'Server';
    return [
      ...guildOrder(props.guildId).map((id) => ({ key: id, title: guildName(id), stickers: byGuild(id) })),
      ...c.packs.map((p) => ({ key: `pack-${p.id}`, title: p.name, stickers: p.stickers.filter((s) => matches(s, q)) })),
    ].filter((g) => g.stickers.length);
  });
  /** Stable group keys preserve <For> identity across directory refreshes. */
  const keys = (): string[] => groups().map((g) => g.key);
  const group = (key: string): Group | undefined => groups().find((g) => g.key === key);
  const usable = (s: Sticker & { guildId?: string }): boolean => {
    const perks = loaded(expressionCatalog)?.perks;
    return !!perks && canUseSticker(s, props.guildId, perks);
  };

  return (
    <>
      <PickerSearch label="Search stickers" value={query()} onInput={setQuery} />
      <div class={styles.body}>
        <Show when={expressionCatalog.error}>
          <p class="cp-error">Couldn't load stickers: {errorText(expressionCatalog.error)}</p>
        </Show>
        <For each={keys()}>
          {(key) => (
            <PickerSection title={group(key)?.title ?? ''}>
              <div class={styles.stickerGrid}>
                <For each={group(key)?.stickers}>
                  {(s) => (
                    // The art's alt text takes the button's type (look.text).
                    <button type="button" class={`${styles.sticker} ${look.pickerTile} ${look.text}`} data-tone="muted" data-size="2xs" disabled={!usable(s)} title={usable(s) ? s.name : `${s.name} · needs Nitro here`} onClick={() => props.onPick(s.id)}>
                      <StickerArt sticker={s} class={styles.stickerArt} playOnHover />
                    </button>
                  )}
                </For>
              </div>
            </PickerSection>
          )}
        </For>
        <Show when={!expressionCatalog.loading && !groups().length}>
          <p class="cp-panel-empty">{query() ? `No stickers match “${query()}”.` : 'No stickers yet.'}</p>
        </Show>
      </div>
    </>
  );
}
