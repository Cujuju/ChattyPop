import { batchWrites, onCleanup } from '@plugin-sdk/renderer/containment';
import { For, Show, createEffect, createMemo, createSignal, on, onMount } from 'solid-js';
import type { UnreadMark } from '@shared/contract';
import { FORUM_CHANNEL_TYPE } from '@shared/discord';
import {
  archiveChannelId, archiveDensity, archiveLoads, archiveOpening, archiveState, atNewest,
  focusMessageId, keepArchivePlace, loadNewer, loadOlder, openArchive, openRestoredArchive,
  openingPlace, readArchivePlaceWith,
} from '@/state/archive';
import { createArchiveUnread } from '@/state/archiveUnread';
import { attachFiles } from '@/state/composer';
import { clearTicks, selectThrough, selecting, stopSelecting, toggleSelected } from '@/state/messageSelection';
import { preloadExpressions } from '@/state/expressions';
import { preloadEmojiPictures } from './compose/EmojiTab';
import { dismissUnreadBanner, unreadBanner, watchArchive } from '@/state/lastRead';
import { firstUnreadAbove } from '@/state/lastReadRules';
import { listen } from '@/ui/listen';
import { editingId } from '@/state/ownMessages';
import { postingUnlocked } from '@/state/posting';
import { archivedChannelById, archivedChannels, channelById } from '@/state/directory';
import { isDmChannel, isReadOnlyDm, type DmChannel } from '@/state/dmRules';
import { JumpToNewest } from '@/ui/JumpToNewest';
import { UnreadBanner, UnreadBannerAction } from '@/ui/UnreadBanner';
import { onUserScroll, onUserScrollNewer } from '@/ui/scrollIntent';
import { createShown, createWindowFocused } from '@/ui/seen';
import { overlayOpen } from '@/state/overlay';
import { typing } from '@/state/typing';
import { phoneDirectory } from '@/state/phoneDirectory';
import { inCompanion } from '@/state/ui';
import type { PanelId } from '@/panels/titles';
import { chatFooterItems } from '@/plugins/slots';
import { noteKeyboardHeight } from '@/ui/keyboardPlace';
import { createTallestBox } from '@/ui/tallestBox';
import { HOST_FOOTER } from './archiveFooter';
import { NotArchived, NotArchivingBar } from './DmState';
import { ArchiveRows, createArchiveRows } from './ArchiveRows';
import { SelectionBar } from './SelectionBar';
import { TypingLine } from './TypingLine';
import { createFollowBottom } from '@/ui/followBottom';
import { createVirtualLog } from '@/ui/virtualLog';
import styles from './Archive.module.css';

/** Initial row-height estimates cover authored/grouped messages and day dividers. Drawn measurements correct estimates during scrolling. */
const ESTIMATED_ROW_PX = 44;
const ESTIMATED_GROUPED_PX = 26;
const ESTIMATED_DAY_PX = 32;
/** Load older messages when the top is within this many rows. */
const LOAD_OLDER_THRESHOLD_ROWS = 10;
/** At the newest within this: an engine keeping whole-pixel offsets leaves a sub-pixel remainder. */
const AT_NEWEST_SLOP_PX = 1;

/** The layout panel the Archive is the body of (the phone's Archive section shares its id). */
const CHAT_PANEL: PanelId = 'chat';
/** ChattyPop's offline rendering of the archive for one channel. */
export function ArchiveView() {
  const rows = createArchiveRows();
  const unread = inCompanion ? undefined : createArchiveUnread();
  // Measures overlaid footer height to clear log content/overlays. Channel-keyed remounts re-observe it.
  const footer = createTallestBox();
  // A footer item's sheet in the keyboard's place: the view keeps the footer and the log's box above it (Archive.module.css).
  const [sheetHeld, setSheetHeld] = createSignal(false);
  const holdSheetPlace = (held: boolean): void => {
    if (held) noteKeyboardHeight();
    setSheetHeld(held);
  };

  // `log` is declared below (it reads vlog.holding); only read once rows are measured.
  const vlog = createVirtualLog({
    rows,
    estimatePx: (r) => (r.kind === 'day' ? ESTIMATED_DAY_PX : r.grouped ? ESTIMATED_GROUPED_PX : ESTIMATED_ROW_PX),
    olderThresholdRows: LOAD_OLDER_THRESHOLD_ROWS,
    loadOlder: pageOlder,
    following: () => log.following(),
    hasOlder: () => !archiveState.reachedStart,
    // After a jump, the window may stop short of the newest message: page newer ones in toward it.
    hasNewer: () => !atNewest(),
    loadNewer,
    layoutKey: archiveDensity,
    // The footer lies over the log's bottom: the log ends above it, its own top padding clearing the newest row.
    endPadPx: footer.height,
  });

  // The log prefetches two screens. Wait for upward scrolling unless the first window leaves the viewport short.
  async function pageOlder(): Promise<void> {
    if (archiveState.viewportWindow && scroller && vlog.log.distanceFromBottom() <= AT_NEWEST_SLOP_PX) {
      const first = archiveState.items[0];
      if (first && (vlog.log.bottomOf(first.id) ?? 0) >= scroller.clientHeight) return;
    }
    await loadOlder();
  }

  const channels = () => archivedChannels({ threads: true });
  const current = createMemo(() => archivedChannelById(archiveChannelId() ?? ''));
  /** A DM open without archiving on (docs/dms.md §3.6): 'stopped' shows its history read-only, 'never' an offer to archive it. */
  const openDm = (): DmChannel | undefined => {
    const c = channelById(archiveChannelId() ?? '');
    return c && isDmChannel(c) ? c : undefined;
  };
  const unarchivedDm = (): DmChannel | undefined => {
    const c = openDm();
    return c?.dm.archived !== 'on' ? c : undefined;
  };
  const hasArchive = () => current() !== undefined || channels().length > 0 || !!unarchivedDm();
  const dmIn = (state: DmChannel['dm']['archived']): DmChannel | undefined => (unarchivedDm()?.dm.archived === state ? unarchivedDm() : undefined);
  /** The channel the composer posts to; a forum holds only posts (threads), and a group left or a message request takes none. */
  const postable = () => {
    const c = current();
    return c && c.kind !== FORUM_CHANNEL_TYPE && !isReadOnlyDm(c) ? c : undefined;
  };
  // Files dropped anywhere on the view attach to the composer's draft, as in Discord; none while posting is locked.
  const [dropping, setDropping] = createSignal(false);
  const dropTarget = () => (postingUnlocked() ? postable() : undefined);
  const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') === true;

  // Ticks belong to the channel shown; select mode ends with the view.
  createEffect(on(archiveChannelId, clearTicks, { defer: true }));
  onCleanup(stopSelecting);
  /** While selecting, a click on a message ticks it (Shift: through to it) instead of reaching what it holds. */
  const tickRow = (e: MouseEvent): void => {
    if (!selecting()) return;
    const key = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey : undefined;
    const message = archiveState.items.find((m) => m.id === key);
    if (!message) return;
    e.preventDefault();
    e.stopPropagation();
    // The last channel's rows stay drawn while the next one opens: not tickable.
    if (message.channelId !== archiveChannelId()) return;
    if (e.shiftKey) selectThrough(message, archiveState.items);
    else toggleSelected(message);
  };

  // Budget one screen of short grouped messages plus the older-page threshold.
  const initialRows = inCompanion ? Math.ceil(window.innerHeight / ESTIMATED_GROUPED_PX) + LOAD_OLDER_THRESHOLD_ROWS : undefined;
  createEffect(() => openRestoredArchive(channels(), initialRows));
  const [preloadReady, setPreloadReady] = createSignal(!inCompanion);
  const preloadGuild = () => preloadReady() ? current()?.guildId : undefined;
  preloadExpressions(preloadGuild);
  preloadEmojiPictures(preloadGuild);

  // Hidden views retain their reading position; visible unfocused windows keep following.
  const [offScreen, setOffScreen] = createSignal(false);
  const log = createFollowBottom(() => !atNewest() || vlog.holding() || offScreen());

  // The open last placed (held or scrolled to the newest): until then the rows and following may be the last open's.
  const [placed, setPlaced] = createSignal(archiveLoads());
  // After every open (channel switch or jump): hold the focused message centered, following again once the user is back
  // at the bottom; with none, go to the newest.
  createEffect(
    on(archiveLoads, (n) => {
      queueMicrotask(() => {
        const focus = focusMessageId();
        const place = openingPlace();
        // Nothing newer than the place's message: the owner was at the newest, so follow it again.
        const caughtUp = place !== null && atNewest() && archiveState.items.at(-1)?.id === place.messageId;
        if (vlog.holdRow(focus)) log.detach();
        else if (place && !caughtUp && vlog.holdRow(place.messageId, { bottom: place.bottom })) log.detach();
        else if (!focus) log.scrollToNewest();
        setPlaced(n);
      });
    }),
  );
  /** The last open is loaded and placed: the rows and following are its own. */
  const settled = (): boolean => !archiveOpening() && placed() === archiveLoads();
  // Where the owner is, to reopen there (a restart, a phone reload): the newest message in view and its bottom edge, the
  // newest message at the newest; unknown while an open lands.
  onCleanup(
    readArchivePlaceWith(() => {
      const channelId = archiveChannelId();
      if (!channelId || !settled()) return undefined;
      const atBottom = atNewest() && !vlog.holding() && vlog.log.distanceFromBottom() <= AT_NEWEST_SLOP_PX;
      const key = vlog.log.inViewKey();
      const row = atBottom || key === null ? undefined : vlog.rowByKey(key);
      // A day divider stands for the message it heads; a message not yet sent has no place to reopen at.
      const messageId = atBottom ? archiveState.items.at(-1)?.id : row?.kind === 'day' ? row.messageId : row?.kind === 'msg' ? row.message.id : undefined;
      const bottom = messageId === undefined ? null : vlog.log.bottomOf(messageId);
      return messageId !== undefined && bottom !== null ? { channelId, messageId, bottom } : undefined;
    }),
  );
  /** The newest message the owner can see: the last row, while the view follows the bottom of a settled open. */
  const seenNewest = (): string | undefined => (settled() && log.following() ? archiveState.items.at(-1)?.id : undefined);

  // The message being edited comes into view (Up may pick one scrolled away); one opened from another panel is focused instead.
  createEffect(
    on(editingId, (id) => {
      if (id !== null) vlog.scrollToKey(id);
    }),
  );

  const jumpToNewest = async (): Promise<void> => {
    acknowledge();
    const channelId = archiveChannelId();
    // A jump far back loads only a window around its message; reload the newest page first.
    if (!atNewest() && channelId) await openArchive(channelId);
    else {
      vlog.holdRow(null);
      log.scrollToNewest();
    }
  };

  // The open channel's last-read mark moves while the view is on screen; it shows what was unread when the channel came on.
  let root!: HTMLDivElement;
  let scroller: HTMLDivElement | undefined;
  /** The owner can look at the Archive: set once the view is on the page. */
  let lookable: () => boolean = () => false;
  let acknowledged: () => boolean = () => true;
  let acknowledge: () => void = () => undefined;
  const dismissBanner = (): void => { acknowledge(); dismissUnreadBanner(); };
  onMount(() => {
    const shown = createShown(root, () => CHAT_PANEL);
    if (inCompanion) onCleanup(phoneDirectory.release);
    const focused = createWindowFocused();
    // Read only while the owner can look at it: on screen, the window focused, nothing over the chat area.
    lookable = () => shown() && focused() && !overlayOpen();
    // Not deferred: a view that starts hidden must not follow.
    createEffect(
      on(shown, (now, previous) => {
        if (inCompanion && previous && !now) phoneDirectory.release();
        if (!now) return void setOffScreen(true);
        if (!offScreen()) return;
        // Back on screen: follow again only from the bottom, before following resumes and scrolls there.
        batchWrites(() => {
          log.detach();
          setOffScreen(false);
        });
      }),
    );
    // Leave the interactive read pool to the first window until its rows have had a frame to paint.
    if (inCompanion) createEffect(() => {
      if (preloadReady() || !shown() || !settled() || !archiveLoads() || !hasArchive()) return;
      const empty = archiveState.items.length === 0;
      if (!empty && vlog.log.inViewKey() === null) return;
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          performance.mark(empty ? 'cp:archive:empty' : 'cp:archive:first-row-frame');
          phoneDirectory.release();
          setPreloadReady(true);
        });
      });
      onCleanup(() => cancelAnimationFrame(frame));
    });
    const reading = watchArchive(lookable, seenNewest, inCompanion);
    acknowledged = reading.acknowledged;
    acknowledge = reading.acknowledge;
    if (!inCompanion) {
      keepArchivePlace(lookable);
      // Moving between displays can change border snapping without resizing the tile.
      const [scale, setScale] = createSignal(devicePixelRatio);
      createEffect(() => {
        root.style.setProperty('--cp-device-pixel', `${1 / scale()}px`);
        const query = matchMedia(`(resolution: ${scale()}dppx)`);
        const changed = () => setScale(devicePixelRatio);
        query.addEventListener('change', changed);
        onCleanup(() => query.removeEventListener('change', changed));
      });
    }
    // After the rows are drawn, measured or moved (startOf tracks every re-layout; shift translates them): positions
    // are read from the page.
    createEffect(() => {
      const b = unreadBanner();
      if (!b) return;
      void [lookable(), acknowledged(), settled(), rows(), vlog.log.keys(), vlog.extent(), vlog.log.shift(), vlog.log.startOf(b.firstId)];
      requestAnimationFrame(checkBanner);
    });
  });
  /** The banner points up to its first unread: once that is on screen, or below the view, it has nothing to point to. */
  const checkBanner = (): void => {
    const b = unreadBanner();
    if (!b || !scroller?.isConnected || !lookable() || !acknowledged() || !settled()) return;
    const view = scroller;
    const above = firstUnreadAbove(b, rows().find((r) => r.kind === 'msg')?.message.ts, vlog.log.keys(), vlog.rowByKey, () => {
      const row = view.querySelector(`[data-row-key="${CSS.escape(b.firstId)}"]`);
      return !!row && row.getBoundingClientRect().top < view.getBoundingClientRect().top;
    });
    if (!above) dismissUnreadBanner();
  };
  const jumpToUnread = (mark: UnreadMark): void => {
    dismissBanner();
    void openArchive(mark.channelId, mark.firstId);
  };

  return (
    // Structural geometry only: the scroller must own the remaining height for virtualization to work.
    <div
      ref={root}
      class={styles.root}
      data-archive-density={archiveDensity()}
      data-dropping={dropping()}
      data-jump={!log.following()}
      data-sheet-held={sheetHeld()}
      style={{ display: 'flex', 'flex-direction': 'column', 'min-height': 0, position: 'relative', '--cp-composer-box-h': `${footer.height()}px` }}
      onDragOver={(e) => {
        if (!dropTarget() || !hasFiles(e)) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(e) => {
        setDropping(false);
        const c = dropTarget();
        if (!c || !hasFiles(e)) return;
        e.preventDefault();
        attachFiles(c.id, [...(e.dataTransfer?.files ?? [])]);
      }}
    >
      <Show when={hasArchive()} fallback={<p class="cp-panel-empty">Opt in a channel to start the archive.</p>}>
        <Show when={dmIn('stopped')}>{(c) => <NotArchivingBar channel={c()} />}</Show>
        <Show when={unread?.active()} keyed>
          {(entry) => <entry.Component {...entry.props} />}
        </Show>
        {/* The log's own box, so "Jump to newest" sits over the log, above the composer. */}
        <div style={{ position: 'relative', display: 'flex', 'flex-direction': 'column', flex: '1 1 0', 'min-height': 0 }}>
          <div
            class={styles.scroller}
            ref={(el) => {
              scroller = el;
              // Scrolling, and the view resizing, move the banner's first unread against it.
              listen(el, 'scroll', checkBanner, { passive: true });
              const resized = new ResizeObserver(() => {
                // Message actions share the composer's right edge, beyond the rows' scrollbar inset.
                el.style.setProperty('--cp-log-scrollbar-w', `${el.offsetWidth - el.clientWidth}px`);
                checkBanner();
              });
              resized.observe(el);
              onCleanup(() => resized.disconnect());
              vlog.ref(el);
              log.ref(el);
              if (!inCompanion) onUserScroll(el, () => { acknowledge(); checkBanner(); });
              onUserScrollNewer(el, dismissUnreadBanner);
              // Before any handler in a row.
              listen(el, 'click', tickRow, true);
            }}
            onScroll={() => void vlog.onScroll()}
            style={{ flex: '1 1 0', 'min-height': 0, 'overflow-y': 'auto' }}
          >
            <ArchiveRows log={vlog} />
          </div>
          <Show when={selecting()}>
            <SelectionBar />
          </Show>
          <Show when={!selecting() && unreadBanner()}>
            {(mark) => (
              <UnreadBanner count={mark().count} sinceTs={mark().firstTs} onJump={() => jumpToUnread(mark())} onDismiss={dismissBanner}>
                <Show when={unread && !unread.active()}>
                  <For each={unread?.items()}>
                    {(item) => <UnreadBannerAction label={item.label} onClick={() => unread?.open(item, mark())} />}
                  </For>
                </Show>
              </UnreadBanner>
            )}
          </Show>
          <Show when={!log.following()}>
            <JumpToNewest label="Jump to newest message" onClick={() => void jumpToNewest()} />
          </Show>
          {/* Over the log, which stays mounted (its virtual list keeps its element): nothing is stored to show. */}
          <Show when={dmIn('never')}>{(c) => <NotArchived channel={c()} />}</Show>
        </div>
        {/* The footer column: who is typing (a read, so always), then the slot's items. Keyed on the id: each directory
            refetch makes new channel objects. */}
        <Show when={postable()?.id} keyed>
          <div ref={footer.observe} class={styles.footer} data-typing={typing().length > 0}>
            <TypingLine />
            <For each={chatFooterItems(HOST_FOOTER)}>
              {(item) => <item.Component channel={postable()!} measure={footer.observe} holdSheetPlace={holdSheetPlace} />}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
