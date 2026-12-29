import { For, Show, createMemo } from 'solid-js';
import type { MenuItem, MenuSection } from '@/state/commands';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { OPTION } from '@shared/commands';
import { appIconUrl } from '@shared/media';
import { fitAbove } from './popoverRoom';
import styles from './Command.module.css';

/** ChattyPop's icon (the one the phone install uses), marking its own commands. Relative, so it resolves in every window. */
const OWN_APP_ICON = './install/icon-192.png';

/** The menu's lines in order, as keyboard selection counts them. */
export const menuLines = (sections: MenuSection[]): MenuItem[] => sections.flatMap((s) => s.items);

/** A section's or command's mark: the app's icon, a clock for frequently used, else the name's first letter. */
function Mark(props: { mark: MenuSection['mark']; class: string | undefined }) {
  return (
    <Show
      when={props.mark.kind === 'app' && props.mark.app?.icon ? props.mark : null}
      fallback={
        <Show
          when={props.mark.kind === 'frequent'}
          fallback={
            <Show when={props.mark.kind !== 'own'} fallback={<img class={`${styles.appIcon} ${look.round} ${props.class ?? ''}`} src={OWN_APP_ICON} alt="" />}>
              <span class={`${styles.appMark} ${look.letterMark} ${props.class ?? ''}`}>{(props.mark.kind === 'app' && props.mark.app?.name.slice(0, 1)) || '/'}</span>
            </Show>
          }
        >
          <Icon name="clock" class={`${styles.clock} ${look.glyphMark} ${props.class ?? ''}`} />
        </Show>
      }
    >
      {(m) => {
        const app = (m() as Extract<MenuSection['mark'], { kind: 'app' }>).app!;
        return <img class={`${styles.appIcon} ${look.round} ${props.class ?? ''}`} src={appIconUrl(app.id, app.icon!)} alt="" loading="lazy" />;
      }}
    </Show>
  );
}

const itemMark = (item: MenuItem): MenuSection['mark'] => (item.kind === 'app' ? { kind: 'app', app: item.app } : item.kind === 'own' ? { kind: 'own' } : { kind: 'builtin' });

/** Slash menu groups commands by frequent use, ChattyPop and app, with a navigation rail and descriptions. */
export function CommandMenu(props: {
  sections: MenuSection[];
  active: number;
  loading: boolean;
  error: string | null;
  onHover: (i: number) => void;
  onPick: (item: MenuItem) => void;
}) {
  let list!: HTMLDivElement;
  /** Each section's first line in the flat order. */
  const starts = createMemo(() => props.sections.reduce<number[]>((acc, s, i) => [...acc, i ? acc[i - 1]! + props.sections[i - 1]!.items.length : 0], []));
  const activeSection = (): number => starts().findLastIndex((s) => s <= props.active);
  // App commands and /thread, /msg are entries (filled in); ChattyPop's and the text built-ins are typed.
  const entry = (item: MenuItem) => (item.kind === 'app' || item.kind === 'local' ? item.entry : null);
  const name = (item: MenuItem): string => (item.kind === 'own' ? item.prefix : `/${entry(item)?.fullName ?? (item.kind === 'builtin' ? item.command.name : '')}`);
  const description = (item: MenuItem): string => entry(item)?.description ?? (item.kind === 'own' ? item.description : item.kind === 'builtin' ? item.command.description : '');
  const optional = (item: MenuItem): number =>
    entry(item)?.options.filter((o) => !o.required && o.type !== OPTION.subcommand).length ?? (item.kind === 'builtin' && item.command.messageOptional ? 1 : 0);
  const jump = (i: number): void => {
    props.onHover(starts()[i]!);
    list.querySelector(`[data-section="${i}"]`)?.scrollIntoView({ block: 'start' });
  };

  return (
    <div ref={fitAbove} class={`${styles.menu} ${look.popover}`} onMouseDown={(e) => e.preventDefault() /* keep focus in the text field */}>
      <Show when={props.sections.length > 1}>
        <nav class={`${styles.rail} ${look.base}`} aria-label="Command groups">
          <For each={props.sections}>
            {(s, i) => (
              <button type="button" class={`${styles.railItem} ${look.railButton}`} data-active={activeSection() === i()} title={s.title} aria-label={s.title} onClick={() => jump(i())}>
                <Mark mark={s.mark} class={styles.railMark} />
              </button>
            )}
          </For>
        </nav>
      </Show>
      <div ref={list} class={styles.menuList} role="listbox" aria-label="Commands">
        <For each={props.sections}>
          {(s, si) => (
            <section data-section={si()}>
              <h3 class={`${styles.menuHeading} ${look.popoverHead} ${look.text}`} data-tone="primary" data-size="sm" data-weight="semibold">
                <Mark mark={s.mark} class={styles.headingMark} />
                {s.title}
              </h3>
              <For each={s.items}>
                {(item, ii) => {
                  const index = (): number => starts()[si()]! + ii();
                  return (
                    <div
                      class={`${styles.menuItem} ${look.listOption}`}
                      role="option"
                      aria-selected={props.active === index()}
                      data-active={props.active === index()}
                      onMouseEnter={() => props.onHover(index())}
                      onClick={() => props.onPick(item)}
                    >
                      <Mark mark={itemMark(item)} class={undefined} />
                      <span class={styles.menuText}>
                        <span class={styles.menuNameLine}>
                          <span class={look.text} data-tone="primary" data-weight="semibold">
                            {name(item)}
                          </span>
                          <Show when={optional(item)}>
                            {(n) => (
                              <span class={`${styles.menuOptional} ${look.ruleStart} ${look.text}`} data-tone="muted" data-size="sm">
                                +{n()} optional
                              </span>
                            )}
                          </Show>
                        </span>
                        <span class={`${styles.menuDescription} ${look.text}`} data-tone="muted" data-size="sm">
                          {description(item)}
                        </span>
                      </span>
                    </div>
                  );
                }}
              </For>
            </section>
          )}
        </For>
        <Show when={!props.sections.length}>
          <p class={`${styles.menuEmpty} ${look.text}`} data-tone="muted" data-size="sm">{props.error ?? (props.loading ? 'Loading commands…' : 'No matching commands')}</p>
        </Show>
      </div>
    </div>
  );
}
