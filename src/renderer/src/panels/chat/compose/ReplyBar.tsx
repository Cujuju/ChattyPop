// The composer's reply bar: who is being answered, Discord's @ON/@OFF ping choice, and cancel.
import { cancelReply, replyPing, setReplyPing } from '@/state/reply';
import { look } from '@/theme/look';
import { Icon } from '@/ui/icons';
import type { ArchiveMessage } from '@shared/contract';
import styles from "./Composer.module.css";

export function ReplyBar(props: { target: ArchiveMessage }) {
  return (
    <div class={`${styles.replyBar} ${look.replyBand}`}>
      <span class={`${styles.replyTo} ${look.text}`} data-tone="muted">
        Replying to{" "}
        <span class={look.text} data-tone="secondary" data-weight="semibold">{props.target.author.name}</span>
      </span>
      <button
        type="button"
        class={look.pingToggle}
        aria-pressed={replyPing()}
        title={
          replyPing()
            ? `${props.target.author.name} will be notified`
            : `${props.target.author.name} won't be notified`
        }
        onClick={() => setReplyPing(!replyPing())}
      >
        @{replyPing() ? "ON" : "OFF"}
      </button>
      <button
        type="button"
        class={look.quietButton}
        aria-label="Cancel reply"
        onClick={cancelReply}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
