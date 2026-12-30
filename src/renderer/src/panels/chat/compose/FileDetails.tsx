// The desktop's draft file view: the file in the viewer, as a sent one opens, its details in a movable window over it.
import { draftFiles, setFileOptions, type DraftFile } from '@/state/composer';
import { setLightbox } from '@/state/ui';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import { ALT_TEXT_MAX } from '@shared/compose';
import { fileKind } from '@shared/fileKinds';
import { createEffect, createSignal } from 'solid-js';
import styles from './FileDetails.module.css';

/** Opens `file` in the viewer with its details window; a file with no preview shows its type's icon. */
export function openFileDetails(channelId: string, file: DraftFile): void {
  const { name, type } = file.file;
  setLightbox({
    src: file.previewUrl ?? '',
    alt: file.description || name,
    caption: name,
    kind: file.previewUrl ? (type.startsWith('video/') ? 'video' : 'image') : 'file',
    fileKind: fileKind({ contentType: type || null, filename: name }),
    originalUrl: null,
    panel: { title: 'Edit attachment', content: () => <FileDetails channelId={channelId} id={file.id} /> },
  });
}

/** Name, alt text and spoiler mark. The mark saves at once; alt text when its field is left or the viewer closes. */
function FileDetails(props: { channelId: string; id: number }) {
  const file = () => draftFiles(props.channelId).find((f) => f.id === props.id);
  const [description, setDescription] = createSignal(file()?.description ?? '');
  const save = (spoiler: boolean): void => setFileOptions(props.channelId, props.id, { description: description(), spoiler });
  const saveDescription = (): void => {
    const f = file();
    if (f && f.description !== description()) save(f.spoiler);
  };
  onCleanup(saveDescription);
  // Gone from the draft: nothing left to show.
  createEffect(() => { if (!file()) setLightbox(null); });
  return (
    <div class={styles.form}>
      <label class="cp-field">
        <span class="cp-label">Filename</span>
        <input type="text" value={file()?.file.name ?? ''} disabled />
      </label>
      <label class="cp-field">
        <span class="cp-label">Description (alt text)</span>
        <textarea class={styles.description} value={description()} placeholder="Add a description" maxLength={ALT_TEXT_MAX}
          onInput={(e) => setDescription(e.currentTarget.value)} onChange={saveDescription} />
      </label>
      <label class="cp-check">
        <input type="checkbox" checked={file()?.spoiler ?? false} onChange={(e) => save(e.currentTarget.checked)} />
        Mark as spoiler
      </label>
    </div>
  );
}
