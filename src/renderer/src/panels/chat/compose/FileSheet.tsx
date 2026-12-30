// The phone's one file sheet for a library pick and an already-attached draft file; the desktop uses FileDetails.
import { photoThumbUrl } from '@/phone/photoLibrary';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { pullToClose } from '@/ui/pullToClose';
import { SolidIcon } from '@/ui/solidIcons';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { ALT_TEXT_MAX, type FileOptions } from '@shared/compose';
import { Show, createSignal, onMount } from 'solid-js';
import styles from './FileSheet.module.css';

export interface FileSheetProps extends FileOptions {
  name: string;
  previewUrl?: string | null;
  assetId?: string;
  video?: boolean;
  onOptions: (options: FileOptions) => void;
  onRemove: () => void;
  onClose: () => void;
}

export function FileSheet(props: FileSheetProps) {
  let dialog!: HTMLDialogElement;
  let body!: HTMLDivElement;
  let descriptionButton: HTMLButtonElement | undefined;
  const [editing, setEditing] = createSignal(false);
  const [description, setDescription] = createSignal('');
  const [thumbPx, setThumbPx] = createSignal(0);
  const preview = () => props.assetId ? (thumbPx() ? photoThumbUrl(props.assetId, thumbPx()) : null) : props.previewUrl;
  const back = () => {
    setEditing(false);
    queueMicrotask(() => descriptionButton?.focus());
  };
  onMount(() => {
    const measure = new ResizeObserver(() => setThumbPx(Math.ceil(dialog.clientWidth * devicePixelRatio)));
    measure.observe(dialog);
    onCleanup(() => measure.disconnect());
    dialog.showModal();
    pullToClose(dialog, () => editing() ? back() : dialog.close(), body);
  });
  return (
    <dialog ref={dialog} class={`${styles.sheet} ${editing() ? look.page : look.sheet}`} data-tone="deep" data-editing={editing()} aria-label={editing() ? "Image Description" : props.name}
      onClose={props.onClose} onCancel={(e) => { if (editing()) { e.preventDefault(); back(); } }}
      onClick={(e) => e.target === dialog && dialog.close()}>
      <div ref={body} class={`${styles.body} ${look.silentFocus}`} tabIndex={-1} autofocus>
        <Show when={!editing()}><div class={`${styles.grabber} ${look.sheetGrabber}`} aria-hidden="true" /></Show>
        <Show when={editing()} fallback={
          <>
            <h2 class={`${styles.title} ${look.text}`} data-size="lg" data-weight="semibold">{props.name}</h2>
            <div class={`${styles.preview} ${look.filePreview}`}>
              <Show when={preview()} fallback={<SolidIcon name="file" class={styles.fileIcon} />}>
                {(src) => <Show when={props.video && !props.assetId} fallback={<img src={src()} alt={props.description} draggable={false} />}>
                  <video src={src()} controls aria-label={props.description || props.name} />
                </Show>}
              </Show>
            </div>
            <button ref={descriptionButton} type="button" class={`${styles.row} ${look.row} ${look.ruleBelow}`} data-rule="subtle"
              onClick={() => { setDescription(props.description); setEditing(true); }}>
              <span class={styles.value}>
                <span class={look.text} data-size="base">Image Description</span>
                <Show when={props.description}><span class={`${styles.description} ${look.text}`} data-size="sm" data-tone="secondary">{props.description}</span></Show>
              </span>
              <Icon name="chevronRight" />
            </button>
            <label class={`${styles.row} ${look.row} ${look.toggleLabel}`}>
              <span class={look.text} data-size="base">Mark as spoiler</span>
              <input type="checkbox" checked={props.spoiler} onChange={(e) => props.onOptions({ description: props.description, spoiler: e.currentTarget.checked })} />
            </label>
            <button type="button" class={`${styles.remove} ${look.button} ${look.text}`} data-tone="danger" data-size="base" onClick={props.onRemove}>Remove file</button>
          </>
        }>
          <header class={styles.row}>
            <button type="button" class={look.iconButton} aria-label="Back" onClick={back}><Icon name="arrowLeft" /></button>
            <h2 class={`${styles.title} ${look.text}`} data-size="lg" data-weight="semibold">Image Description</h2>
          </header>
          <textarea ref={(el) => queueMicrotask(() => el.focus())} class={styles.field} aria-label="Image Description" value={description()} maxLength={ALT_TEXT_MAX}
            onInput={(e) => setDescription(e.currentTarget.value)} />
          <div class={styles.row}>
            <button type="button" class={`${styles.action} ${look.button}`} data-variant="raised" onClick={back}>Cancel</button>
            <button type="button" class={`${styles.action} ${look.button}`} data-variant="primary" onClick={() => {
              props.onOptions({ description: description(), spoiler: props.spoiler }); back();
            }}>Save</button>
          </div>
        </Show>
      </div>
    </dialog>
  );
}
