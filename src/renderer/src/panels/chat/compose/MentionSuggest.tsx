import { For, Show, type JSX } from 'solid-js';
import { hexColor } from '@/panels/chat/MessageExtras';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import type { MentionCandidate } from '@shared/contract';
import { avatarUrl } from '@shared/media';
import { LABEL_TEXT } from './labelText';
import { fitAbove } from './popoverRoom';
import styles from './Composer.module.css';

/** Who @everyone and @here reach. */
const GROUP_HINTS = {
  everyone: 'Pings all who can see this channel',
  here: 'Pings only those online now',
} as const;

/** The popup's sections, in the order the suggestions come (people first). */
const SECTIONS: { title: string; holds: (c: MentionCandidate) => boolean }[] = [
  { title: 'Members', holds: (c) => c.kind === 'user' },
  { title: 'Roles', holds: (c) => c.kind !== 'user' },
];

/** A name in a row: primary, or a role's in its colour (look.roleTinted), at the list's size. */
const NAME_CLASS = `${look.roleTinted} ${look.text}`;

/** A person's avatar, name and username; a role's name in its colour; @everyone or @here and what it does. */
function itemContent(c: MentionCandidate): JSX.Element {
  if (c.kind === 'user')
    return (
      <>
        <img class={`${styles.suggestAvatar} ${look.round}`} src={avatarUrl(c.id, c.avatar)} alt="" loading="lazy" />
        <span class={NAME_CLASS} data-size="sm">
          {c.name}
        </span>
        <Show when={c.username !== c.name && c.username}>{(u) => <Hint text={u()} />}</Show>
      </>
    );
  if (c.kind === 'role')
    return (
      <span class={NAME_CLASS} data-size="sm" data-role-color={c.color !== null} style={c.color !== null ? { '--role-color': hexColor(c.color) } : undefined}>
        @{c.name}
      </span>
    );
  return (
    <>
      <span class={NAME_CLASS} data-size="sm">
        @{c.kind}
      </span>
      <Hint text={GROUP_HINTS[c.kind]} />
    </>
  );
}

/** Muted detail at the row's end: a username, or what @everyone and @here do. */
function Hint(props: { text: string }) {
  return (
    <span class={`${styles.suggestHint} ${look.text}`} data-tone="muted" data-size="xs">
      {props.text}
    </span>
  );
}

/** Mention suggestions list members, everyone/here and roles. Private threads also explain membership changes. */
export function MentionSuggest(props: { items: MentionCandidate[]; privateThread: boolean; active: number; onHover: (i: number) => void; onPick: (c: MentionCandidate) => void }) {
  return (
    <div ref={fitAbove} class={`${styles.suggest} ${look.popover}`} onMouseDown={(e) => e.preventDefault() /* keep focus (and a phone's keyboard) in the text field */}>
      <Show when={props.privateThread}>
        <p class={`${styles.suggestNote} ${look.text}`} data-tone="muted" data-size="xs">
          <Icon name="lock" class={styles.suggestNoteIcon} />
          Private thread: mentioning someone adds them to it.
        </p>
      </Show>
      <div role="listbox" aria-label="Mentions">
        <For each={SECTIONS}>
          {(s) => {
            const held = (): MentionCandidate[] => props.items.filter(s.holds);
            return (
              <Show when={held().length}>
                <div role="group" aria-label={s.title}>
                  <p class={`${styles.suggestTitle} ${look.text}`} {...LABEL_TEXT} aria-hidden="true">
                    {s.title}
                  </p>
                  <For each={held()}>
                    {(c) => {
                      const at = (): number => props.items.indexOf(c);
                      return (
                        <div class={`${styles.suggestItem} ${look.listOption}`} role="option" aria-selected={props.active === at()} onMouseEnter={() => props.onHover(at())} onClick={() => props.onPick(c)}>
                          {itemContent(c)}
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            );
          }}
        </For>
      </div>
    </div>
  );
}
