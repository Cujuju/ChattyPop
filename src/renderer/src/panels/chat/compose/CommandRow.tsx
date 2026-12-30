// The composer's row while a command is filled in: its option bar in place of the text, and the Run button.
import { commandReady } from '@/state/commandDraft';
import { look } from '@/theme/look';
import { SolidIcon } from '@/ui/solidIcons';
import { CommandBar } from "./CommandBar";
import styles from "./Composer.module.css";

export function CommandRow(props: {
  channelId: string;
  guildId: string;
  busy: boolean;
  onRun: () => void;
}) {
  return (
    <div class={styles.row}>
      <CommandBar
        channelId={props.channelId}
        guildId={props.guildId}
        busy={props.busy}
        onRun={props.onRun}
      />
      <button
        type="button"
        class={`${styles.sendButton} ${look.sendButton}`}
        aria-label="Run command"
        title="Run command"
        disabled={props.busy || !commandReady(props.channelId)}
        onClick={() => props.onRun()}
      >
        <SolidIcon name="send" />
      </button>
    </div>
  );
}
