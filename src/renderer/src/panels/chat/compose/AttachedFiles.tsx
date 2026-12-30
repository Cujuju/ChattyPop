// The composer's attached files: one tile each, with its preview, name and remove button.
import { For, Show, createSignal } from "solid-js";
import { draftFiles, removeFile, setFileOptions, type DraftFile } from '@/state/composer';
import { inCompanion } from '@/state/ui';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import { openFileDetails } from "./FileDetails";
import { FileSheet } from "./FileSheet";
import styles from "./Composer.module.css";

/** The files attached to the channel's draft; nothing while there are none. */
export function AttachedFiles(props: { channelId: string }) {
  /** The draft file whose file sheet is open (the phone; the desktop opens the viewer). */
  const [selected, setSelected] = createSignal<number | null>(null);
  const current = () => draftFiles(props.channelId).find((f) => f.id === selected());
  return (
    <>
      <Show when={draftFiles(props.channelId).length}>
        <ul class={`${styles.files} ${look.ruleBelow}`} data-rule="subtle" aria-label="Attached files">
          <For each={draftFiles(props.channelId)}>
            {(f) => (
              <FileTile
                file={f}
                onOpen={() => (inCompanion ? setSelected(f.id) : openFileDetails(props.channelId, f))}
                onRemove={() => removeFile(props.channelId, f.id)}
              />
            )}
          </For>
        </ul>
      </Show>
      <Show when={current()}>
        {(file) => (
          <FileSheet
            name={file().file.name}
            previewUrl={file().previewUrl}
            video={file().file.type.startsWith("video/")}
            description={file().description}
            spoiler={file().spoiler}
            onOptions={(options) => setFileOptions(props.channelId, file().id, options)}
            onRemove={() => {
              removeFile(props.channelId, file().id);
              setSelected(null);
            }}
            onClose={() => setSelected(null)}
          />
        )}
      </Show>
    </>
  );
}

function FileTile(props: { file: DraftFile; onOpen: () => void; onRemove: () => void }) {
  const isVideo = (): boolean => props.file.file.type.startsWith("video/");
  return (
    <li class={`${styles.file} ${look.fileTile}`}>
      <button type="button" class={styles.fileOpen} aria-label={`Modify ${props.file.file.name}`} onClick={props.onOpen}>
        <Show
          when={props.file.previewUrl}
          fallback={<span class={`${styles.fileIcon} ${look.filePreview}`} data-state="blank" aria-hidden="true" />}
        >
          {(src) => (
            <Show
              when={isVideo()}
              fallback={<img class={`${styles.filePreview} ${look.filePreview}`} src={src()} alt="" />}
            >
              <video class={`${styles.filePreview} ${look.filePreview}`} src={src()} muted />
            </Show>
          )}
        </Show>
        <span class={`${styles.fileName} ${look.text}`} data-tone="secondary" data-size="xs" title={props.file.file.name}>
          {props.file.file.name}
        </span>
      </button>
      <button
        type="button"
        class={`${styles.fileRemove} ${look.removeBadge}`}
        aria-label={`Remove ${props.file.file.name}`}
        title="Remove"
        onClick={() => props.onRemove()}
      >
        <Icon name="close" />
      </button>
    </li>
  );
}
