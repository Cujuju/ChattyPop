import { For, Show, createMemo } from 'solid-js';
import { SegButton, SegGroup } from '@cujuju/solidjs-seg-buttons';
import type { DirectoryChannel, DirectoryGuild } from '@shared/contract';
import { DM_GUILD_ID, TEXT_CHANNEL_TYPES } from '@shared/discord';
import { mentionsMeInQuery } from '@shared/searchQuery';
import { channelSigil, directory, isPrivateThread, isThread, PRIVATE_THREAD_HINT, syncProgress, threadsOf } from '@/state/directory';
import { isShownChannel, openChannel } from '@/state/shownChannel';
import { showSearch } from '@/state/searchPanel';
import { openDms, unreadDms } from '@/state/dms';
import { browsingServers as browsing, setBrowsingServers as setBrowsing, setSidebarCollapsed, setSidebarMode, sidebarCollapsed, sidebarMode, type SidebarMode } from '@/state/layout';
import { channelMenu } from '@/state/channelPolicy';
import { guildPrivacyMenu } from '@/state/privacy';
import { aiSettings } from '@/state/preferences';
import { inCompanion, openContextMenu } from '@/state/ui';
import { EyeIcon } from '@/ui/EyeIcon';
import { GuildIcon } from '@/ui/GuildIcon';
import { PanelHeader, headerStyles as hs } from '@/ui/PanelHeader';
import { Browse } from './Browse';
import { Dms } from './Dms';
import { Icon } from '@/ui/icons';
import { FoldChevron, ThreadSpine, ThreadsBadge } from '@/ui/ThreadFold';
import { foldGesture, threadsShown, unseenInThreads } from '@/state/threadFolds';
import styles from './Channels.module.css';
import { Rail } from './Rail';

const isWatchedChannel = (c: DirectoryChannel): boolean => c.optedIn && !isThread(c);
const isTextChannel = (c: DirectoryChannel): boolean => TEXT_CHANNEL_TYPES.has(c.kind) && !isThread(c);

/** Server mode groups opted-in channels and offers browsing; DM mode lists owned conversations. Phone drawer selection/configuration remains read-only. */
export function ChannelsPanel() {
  const servers = (): boolean => sidebarMode() === 'servers';
  /** Browse belongs to Servers mode; DMs mode keeps it for when Servers returns. */
  const browsingServers = (): boolean => servers() && browsing();
  const guilds = (): DirectoryGuild[] => directory().filter((g) => g.id !== DM_GUILD_ID);
  const textChannels = (g: DirectoryGuild): DirectoryChannel[] => g.channels.filter(isTextChannel);
  const archivedCount = (): number => guilds().reduce((n, g) => n + textChannels(g).filter((c) => c.optedIn).length, 0);
  const knownCount = (): number => guilds().reduce((n, g) => n + textChannels(g).length, 0);
  const archivedDms = (): number => openDms().filter((c) => c.dm.archived === 'on').length;
  /** Original store guild proxies with at least one opted-in channel, so toggling a channel never remounts sibling guilds/rows. */
  const watchedGuilds = createMemo(() => directory().filter((g) => g.id !== DM_GUILD_ID && g.channels.some(isWatchedChannel)));

  return (
    <Show when={inCompanion || !sidebarCollapsed()} fallback={<Rail guilds={watchedGuilds()} />}>
      <section class="cp-panel" aria-label="Channels">
        <PanelHeader
          section="channels"
          title={browsingServers() ? 'All servers' : 'Archive'}
          meta={
            browsingServers() ? undefined : servers() ? (
              <span title={`${archivedCount()} of ${knownCount()} known text channels archived`}>
                {archivedCount()}/{knownCount()}
              </span>
            ) : (
              <span title={`${archivedDms()} of ${openDms().length} open conversations archived`}>{openDms().length} DMs</span>
            )
          }
        >
          <Show when={!inCompanion}>
            <div class={hs.actions}>
              <Show when={servers()}>
                <button
                  type="button"
                  class={hs.iconAction}
                  aria-pressed={browsing()}
                  aria-label={browsing() ? 'Done choosing channels' : 'Choose channels to archive'}
                  title={browsing() ? 'Done' : 'Choose channels to archive'}
                  onClick={() => setBrowsing(!browsing())}
                >
                  <Icon name={browsing() ? 'check' : 'plus'} />
                </button>
              </Show>
              <button type="button" class={hs.iconAction} aria-label="Collapse sidebar to icons" title="Collapse sidebar" onClick={() => setSidebarCollapsed(true)}>
                <Icon name="chevronsLeft" />
              </button>
            </div>
          </Show>
        </PanelHeader>
        <ModeSwitch />
        <Show when={servers()} fallback={<Dms />}>
          <div class={styles.body}>
            <Show when={browsing()} fallback={<Watched guilds={watchedGuilds()} onBrowse={() => setBrowsing(true)} />}>
              <Browse />
            </Show>
          </div>
        </Show>
      </section>
    </Show>
  );
}

/** Servers | DMs, full width under the header; the DMs segment carries the unread-DM count. */
function ModeSwitch() {
  return (
    <div class={styles.modeBand}>
      <SegGroup role="radiogroup" ariaLabel="Sidebar lists" class={styles.modeGroup} value={sidebarMode()} onChange={(v: SidebarMode) => setSidebarMode(v)}>
        <SegButton value="servers" label="Servers" size="sm" class={styles.modeSegment} />
        <SegButton value="dms" label="DMs" size="sm" class={styles.modeSegment} ariaLabel={unreadDms() ? `DMs, ${unreadDms()} unread` : 'DMs'}>
          DMs
          <Show when={unreadDms() > 0}>
            <span class={styles.modeCount}>{unreadDms()}</span>
          </Show>
        </SegButton>
      </SegGroup>
    </div>
  );
}

function Watched(props: { guilds: DirectoryGuild[]; onBrowse: () => void }) {
  return (
    <Show
      when={props.guilds.length > 0}
      fallback={
        <div class={styles.empty}>
          <p class={styles.emptyText}>{inCompanion ? 'No channels archived yet. Choose them on your PC.' : 'No channels archived yet.'}</p>
          <Show when={!inCompanion}>
            <button type="button" class={styles.emptyAction} onClick={() => props.onBrowse()}>
              Choose channels
            </button>
          </Show>
        </div>
      }
    >
      <For each={props.guilds}>{(g) => <WatchedGuild guild={g} />}</For>
    </Show>
  );
}

/** One watched server section; filters its own opted-in channels in a memo so unrelated guild toggles skip it. */
function WatchedGuild(props: { guild: DirectoryGuild }) {
  const g = () => props.guild;
  const channels = createMemo(() => g().channels.filter(isWatchedChannel));
  const totalText = createMemo(() => g().channels.filter(isTextChannel).length);
  return (
    <div class={styles.group}>
      <div class="cp-sidebar-heading" onContextMenu={(e) => openContextMenu(e, guildPrivacyMenu(g()))}>
        <GuildIcon id={g().id} name={g().name} icon={g().icon} />
        <span class={styles.guildName}>{g().name}</span>
        <Show when={g().hideInPrivacy}>
          <span class={styles.privateMark} title="Private: hidden, with all its channels, while privacy mode is on">
            <EyeIcon class={styles.privateIcon} />
          </span>
        </Show>
        <span class={styles.count} title="Archived / text channels in this server">
          {channels().length}/{totalText()}
        </span>
      </div>
      <For each={channels()}>{(c) => <WatchedChannel channel={c} />}</For>
    </div>
  );
}

function WatchedChannel(props: { channel: DirectoryChannel }) {
  // Folded, the open thread stays in sight; createSelector skips channels without matching threads.
  const visibleThreads = createMemo(() => {
    const threads = threadsOf(props.channel.id);
    return !threads.length || threadsShown(props.channel.id) ? threads : threads.filter((t) => isShownChannel(t.id));
  });
  return (
    <>
      <ChannelRow channel={props.channel} />
      <For each={visibleThreads()}>{(t) => <ChannelRow channel={t} />}</For>
    </>
  );
}

/** A channel, or a thread nested under its parent. A channel with threads folds them (state/threadFolds.ts). */
function ChannelRow(props: { channel: DirectoryChannel }) {
  const c = () => props.channel;
  const foldable = (): boolean => !isThread(c()) && threadsOf(c().id).length > 0;
  /** Its folded threads' unseen messages and mentions; none while they show. */
  const folded = () => (foldable() && !threadsShown(c().id) ? unseenInThreads(c().id) : { newCount: 0, mentionCount: 0 });
  const mentions = (): number => c().mentionCount + folded().mentionCount;
  const fold = (e: MouseEvent | KeyboardEvent): boolean => foldable() && foldGesture(e, c().id);
  const countTitle = () => `${c().newCount} new since you last opened it · ${c().messageCount} archived`;
  const mentionsTitle = (): string =>
    `${mentions()} mentioning you since you last opened it${folded().mentionCount > 0 ? `, ${folded().mentionCount} in its threads` : ''}. Click to search messages that ping you here.`;
  // A row holding a second button (the @ badge): the name is the row's button, and a click anywhere else opens it too.
  return (
    <div
      class={isThread(c()) ? `${styles.channel} ${styles.thread}` : styles.channel}
      aria-current={isShownChannel(c().id)}
      data-local-only={c().localAiOnly}
      onClick={(e) => { if (fold(e)) e.stopPropagation(); else openChannel(c()); }}
      onDblClick={fold}
      onContextMenu={(e) => openContextMenu(e, channelMenu(c()))}
    >
      <Show when={!isThread(c())} fallback={<ThreadSpine />}>
        <FoldChevron foldable={foldable()} open={threadsShown(c().id)} />
        <span class={styles.channelHash} aria-hidden="true">
          {channelSigil(c())}
        </span>
      </Show>
      <button type="button" class={styles.channelName} title={!inCompanion && c().newCount === 0 ? countTitle() : undefined} aria-expanded={foldable() ? threadsShown(c().id) : undefined} onKeyDown={fold}>
        {c().name}
      </button>
      <Show when={isPrivateThread(c())}>
        <span class={styles.privateMark} title={PRIVATE_THREAD_HINT} aria-label="Private thread">
          <Icon name="lock" class={styles.privateIcon} />
        </span>
      </Show>
      <Show when={c().hideInPrivacy}>
        <span class={styles.privateMark} title="Private: hidden, with its threads, while privacy mode is on">
          <EyeIcon class={styles.privateIcon} />
        </span>
      </Show>
      <Show when={c().localAiOnly}>
        <span class={`cp-micro-tag ${styles.policyTag}`} title="Local AI only: hosted AI and Jev skip this channel">
          local
        </span>
      </Show>
      <Show when={syncProgress[c().id]?.phase === 'backfill'}>
        <span class={`cp-micro-tag ${styles.backfillTag}`}>backfill</span>
      </Show>
      <Show when={aiSettings().jev.catchUpBadges && c().notableCount > 0}>
        <span class={`cp-micro-tag ${styles.policyTag}`} title={`${c().notableCount} notable (Jev) since you last opened it`}>
          ★{c().notableCount}
        </span>
      </Show>
      <Show when={mentions() > 0}>
        <button
          type="button"
          class={styles.mentions}
          title={mentionsTitle()}
          onClick={(e) => {
            e.stopPropagation();
            showSearch(mentionsMeInQuery(c().id));
          }}
          onDblClick={(e) => e.stopPropagation()}
        >
          @{mentions()}
        </button>
      </Show>
      <Show when={folded().newCount > 0}>
        <ThreadsBadge count={folded().newCount} />
      </Show>
      <span class={styles.count} data-new={c().newCount > 0} title={countTitle()}>
        {c().newCount}
      </span>
    </div>
  );
}
