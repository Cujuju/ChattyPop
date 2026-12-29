// The phone's "+" sheet, as Discord iOS's: a media grid (camera, recent photos and videos) and a row of actions. Picked
// media go to the draft through the composer's own attach path, so they upload, re-encode and queue as any file does.
// Photos and Files open the system photo picker and Files browser when the app has them, else `<input type=file>`.
import { DISCORD_FILES_PER_MESSAGE_MAX } from '@shared/discord';
import { saveCameraCaptures } from '@/phone/cameraCaptures';
import { filePickerOffered, photoFile, photoPickerOffered, pickFiles, pickPhotos } from '@/phone/photoLibrary';
import { draftFiles, type DraftFileInput } from '@/state/composer';
import { canStartThread } from '@/state/localCommands';
import { schedulingAvailable } from '@/state/scheduledMessages';
import { look } from '@/theme/look';
import { errorText } from '@/ui/format';
import { pullToClose } from '@/ui/pullToClose';
import { SolidIcon, type SolidIconName } from '@/ui/solidIcons';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { For, Show, createSignal, onMount } from 'solid-js';
import { assetLabel, attachChoices, shellFeatures, type AttachAction } from './attachChoices';
import { FileSheet } from './FileSheet';
import { GRID_COLUMNS, MediaGrid } from './MediaGrid';
import { createMediaLibrary } from './mediaLibrary';
import { pickMedia, pickedFiles, setPickOptions, unpickMedia, type MediaPick } from './pickedFiles';
import styles from './AttachSheet.module.css';

/** What the camera and the Photos picker may take: photos and videos. */
const MEDIA_ACCEPT = 'image/*,video/*';

const ACTION_LOOK: Record<AttachAction, { label: string; icon: SolidIconName }> = {
  photos: { label: 'Photos', icon: 'image' },
  files: { label: 'Files', icon: 'file' },
  thread: { label: 'Thread', icon: 'thread' },
  apps: { label: 'Apps', icon: 'apps' },
  poll: { label: 'Poll', icon: 'poll' },
  schedule: { label: 'Schedule', icon: 'clock' },
};

export interface AttachSheetProps {
  channelId: string;
  /** The draft has text: Apps (which starts a `/` command in its place) waits until it's cleared. */
  hasText: boolean;
  onFiles: (files: DraftFileInput[]) => void;
  /** Attaches nothing more and sends the draft. */
  onSend: () => void;
  /** Opens the `/` menu of the channel's app commands. */
  onApps: () => void;
  /** Opens the Create Poll page in the sheet's place. */
  onPoll: () => void;
  /** Opens the New Thread page in the sheet's place. */
  onThread: () => void;
  /** Opens the scheduled-send time picker in the sheet's place. */
  onSchedule: () => void;
  onClose: () => void;
}

export function AttachSheet(props: AttachSheetProps) {
  // The Attach button constructs this sheet synchronously during its tap.
  performance.mark('cp:sheet:tap');
  let dialog!: HTMLDialogElement;
  let photosInput!: HTMLInputElement;
  let filesInput!: HTMLInputElement;
  let cameraInput!: HTMLInputElement;
  let grid: HTMLDivElement | undefined;
  const choices = () => attachChoices({ ...shellFeatures(), thread: canStartThread(props.channelId), poll: true, schedule: schedulingAvailable(props.channelId) });
  const library = choices().library ? createMediaLibrary() : null;
  /** Picked items with their options, in the order picked. */
  const [picks, setPicks] = createSignal<MediaPick[]>([]);
  const picked = (): string[] => picks().map((p) => p.id);
  /** The pick whose file sheet is open. */
  const [sheetId, setSheetId] = createSignal<string | null>(null);
  const sheetPick = () => picks().find((p) => p.id === sheetId());
  const sheetAsset = () => library?.assets().find((a) => a.id === sheetId());
  /** A long press picks the item (room allowing) and opens its file sheet. */
  const openFile = (id: string): void => {
    setPicks((p) => pickMedia(p, id, room()));
    if (picked().includes(id)) setSheetId(id);
  };
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** A system picker is open, or what it picked is being read. */
  const [preparing, setPreparing] = createSignal(false);
  /** Pulled up to full height (the grid's larger detent). */
  const [expanded, setExpanded] = createSignal(false);
  let footer!: HTMLDivElement;
  /** The floating footer's height, which the grid's end clears. */
  const [footerHeight, setFooterHeight] = createSignal(0);
  const room = (): number => DISCORD_FILES_PER_MESSAGE_MAX - draftFiles(props.channelId).length;

  onMount(() => {
    const measure = new ResizeObserver(() => setFooterHeight(footer.offsetHeight));
    measure.observe(footer);
    onCleanup(() => measure.disconnect());
    dialog.showModal();
    pullToClose(dialog, () => dialog.close(), grid, grid ? { expanded, setExpanded } : undefined);
  });

  /** The input's files, then cleared so choosing the same file again fires change. */
  const take = (input: HTMLInputElement): File[] => {
    const files = [...(input.files ?? [])];
    input.value = '';
    return files;
  };
  const attachAndClose = (files: File[]): void => {
    if (files.length) props.onFiles(files);
    dialog.close();
  };

  /** Reads each picked item in turn (a long video takes a while), then attaches them all, and sends when asked. */
  const usePicked = async (send: boolean): Promise<void> => {
    setError(null);
    let files: DraftFileInput[];
    try {
      files = await pickedFiles(picks(), (id) => {
        setBusyId(id);
        return photoFile(id);
      });
    } catch (err) {
      setError(errorText(err));
      return;
    } finally {
      setBusyId(null);
    }
    props.onFiles(files);
    if (send) props.onSend();
    dialog.close();
  };

  /** A system picker's choice, attached; a cancel leaves the sheet open, as the inputs' does. */
  const useSystemPicker = async (pick: () => Promise<File[]>): Promise<void> => {
    setError(null);
    setPreparing(true);
    try {
      const files = await pick();
      if (files.length) attachAndClose(files);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPreparing(false);
    }
  };

  const run = (a: AttachAction): void => {
    if (a === 'photos') {
      if (photoPickerOffered()) void useSystemPicker(() => pickPhotos(room()));
      else photosInput.click();
    } else if (a === 'files') {
      if (filePickerOffered()) void useSystemPicker(pickFiles);
      else filesInput.click();
    } else if (a === 'thread') props.onThread();
    else if (a === 'apps') {
      dialog.close();
      props.onApps();
    } else if (a === 'schedule') props.onSchedule();
    else props.onPoll();
  };
  const reading = (): string => {
    const at = picked().indexOf(busyId() ?? '') + 1;
    return `Preparing ${at} of ${picked().length}…`;
  };

  return (
    <>
      <dialog
        ref={dialog}
        class={`${styles.sheet} ${look.sheet}`}
        data-tone="deep"
        style={{ '--attach-columns': GRID_COLUMNS, '--attach-footer-h': `${footerHeight()}px` }}
        aria-label="Attach"
        data-grid={choices().camera || choices().library}
        data-expanded={expanded()}
        onClose={() => props.onClose()}
        // The content fills the dialog's box, so a click on the dialog itself is on its backdrop.
        onClick={(e) => e.target === dialog && dialog.close()}
      >
        {/* Takes the opening focus, so no cell shows a focus ring until the owner moves focus. */}
        <div class={`${styles.body} ${look.silentFocus}`} tabIndex={-1} autofocus>
        <div class={`${styles.grabber} ${look.sheetGrabber}`} aria-hidden="true" />
        <Show when={choices().camera || library}>
          <MediaGrid
            ref={(el) => (grid = el)}
            camera={choices().camera}
            onCamera={() => cameraInput.click()}
            library={library}
            picked={picked()}
            onToggle={(id) => setPicks((p) => (p.some((x) => x.id === id) ? unpickMedia(p, id) : pickMedia(p, id, room())))}
            onFile={openFile}
            busyId={busyId()}
          />
        </Show>
        <Show when={preparing()}>
          <p class={look.text} data-size="sm" data-tone="secondary" aria-live="polite">
            Preparing…
          </p>
        </Show>
        <Show when={error()}>
          <p class="cp-error" role="alert">
            {error()}
          </p>
        </Show>
        {/* Both stay laid out in one cell (the hidden one unseen and unfocusable), so the grid keeps its height. */}
        <div ref={footer} class={`${styles.footer} ${look.sheetBar}`}>
          <div class={styles.actions} data-shown={picked().length === 0}>
            <For each={choices().actions}>
              {(a) => (
                <button type="button" class={styles.action} disabled={preparing() || (a === 'apps' && props.hasText)} onClick={() => run(a)}>
                  <span class={`${styles.disc} ${look.actionDisc}`}>
                    <SolidIcon name={ACTION_LOOK[a].icon} class={styles.discIcon} />
                  </span>
                  <span class={look.text} data-size="xs" data-weight="medium" data-tone="secondary">
                    {ACTION_LOOK[a].label}
                  </span>
                </button>
              )}
            </For>
          </div>
          <div class={styles.pickBar} data-shown={picked().length > 0}>
            <span class={look.text} data-size="sm" data-tone="secondary" aria-live="polite">
              {picked().length ? (busyId() ? reading() : `${picked().length} of ${room()} picked`) : ''}
            </span>
            <button type="button" class={`${styles.pickButton} ${look.button}`} data-variant="raised" disabled={busyId() !== null} onClick={() => void usePicked(false)}>
              Add
            </button>
            <button type="button" class={`${styles.pickButton} ${look.button}`} data-variant="primary" disabled={busyId() !== null} onClick={() => void usePicked(true)}>
              Send
            </button>
          </div>
        </div>
        </div>
        <input ref={photosInput} type="file" accept={MEDIA_ACCEPT} multiple hidden onChange={(e) => attachAndClose(take(e.currentTarget))} />
        <input ref={filesInput} type="file" multiple hidden onChange={(e) => attachAndClose(take(e.currentTarget))} />
        {/* `capture` opens the camera itself (rear first), not the library. */}
        <input
          ref={cameraInput}
          type="file"
          accept={MEDIA_ACCEPT}
          capture="environment"
          hidden
          onChange={(e) => {
            const files = take(e.currentTarget);
            saveCameraCaptures(files);
            attachAndClose(files);
          }}
        />
      </dialog>
      <Show when={sheetPick()}>
        {(pick) => (
          <FileSheet
            name={sheetAsset() ? assetLabel(sheetAsset()!) : ''}
            assetId={pick().id}
            description={pick().description}
            spoiler={pick().spoiler}
            onOptions={(options) => setPicks((p) => setPickOptions(p, pick().id, options))}
            onRemove={() => {
              setPicks((p) => unpickMedia(p, pick().id));
              setSheetId(null);
            }}
            onClose={() => setSheetId(null)}
          />
        )}
      </Show>
    </>
  );
}
