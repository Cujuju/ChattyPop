// The composer's "+" button: on the desktop a menu, as Discord's (Upload a File, Create Thread, Create Poll, Use Apps);
// on the phone the "+" sheet, as Discord iOS's. Both open the same New Thread page; Create Poll is a window on the
// desktop and a page on the phone.
import { Match, Show, Switch, createSignal } from "solid-js";
import { canStartThread } from '@/state/localCommands';
import { openCreatePoll } from '@/state/createPoll';
import { replyTarget } from '@/state/reply';
import { schedulingAvailable, setScheduledTime } from '@/state/scheduledMessages';
import { inCompanion, openMenuAt, type MenuItem } from '@/state/ui';
import { look } from '@/theme/look';
import { SolidIcon } from '@/ui/solidIcons';
import { schedulePresets, scheduleWindowError } from '@shared/scheduledMessages';
import { AttachSheet, type AttachSheetProps } from "./AttachSheet";
import { PollPage } from "./PollPage";
import { ThreadPage } from "./ThreadPage";
import { openScheduleDialog } from "./ScheduleControls";
import styles from "./Composer.module.css";

/** `onFiles` gets picked files, camera captures and library media alike; the rest are the phone sheet's. */
export function AttachButtons(props: Omit<AttachSheetProps, "onClose" | "onPoll" | "onThread" | "onSchedule">) {
  let fileInput!: HTMLInputElement;
  /** What is open: the phone's "+" sheet, or a page opened from it (or New Thread from the desktop menu). */
  const [sheet, setSheet] = createSignal<"attach" | "poll" | "thread" | null>(null);

  /** Discord's presets that fit the send window (a reply's is shorter), then a custom time. */
  const scheduleItems = (): MenuItem[] => {
    const replyId = replyTarget()?.channelId === props.channelId ? replyTarget()?.id : undefined;
    const presets = schedulePresets().filter((p) => !scheduleWindowError(Date.parse(p.timestamp), Date.now(), replyId));
    return [
      ...presets.map((p): MenuItem => ({ label: p.label, icon: "clock", run: () => {
        // A short-delay choice starts when clicked, even if the submenu was left open.
        const fresh = p.label.startsWith("In ") ? schedulePresets().find((value) => value.label === p.label)?.timestamp : p.timestamp;
        if (fresh) setScheduledTime(props.channelId, fresh);
      } })),
      { label: "Custom Time…", icon: "edit", run: () => openScheduleDialog(props.channelId, "picker") },
    ];
  };

  /** The desktop menu's items; Use Apps waits for an empty draft, which the `/` it starts would replace. */
  const menuItems = (): MenuItem[] => {
    const items: MenuItem[] = [{ label: "Upload a File", icon: "upload", run: () => fileInput.click() }];
    if (canStartThread(props.channelId)) items.push({ label: "Create Thread", icon: "thread", run: () => void setSheet("thread") });
    items.push({ label: "Create Poll", icon: "poll", run: () => openCreatePoll(props.channelId) });
    if (!props.hasText) items.push({ label: "Use Apps", icon: "apps", run: props.onApps });
    if (schedulingAvailable(props.channelId)) items.push({ label: "Schedule Message", icon: "clock", submenu: [{ items: scheduleItems() }] });
    return items;
  };

  return (
    <>
      <button
        type="button"
        class={`${styles.iconButton} ${look.boxButton}`}
        aria-label="Attach"
        title="Attach"
        aria-haspopup={inCompanion ? "dialog" : "menu"}
        aria-pressed={inCompanion ? sheet() !== null : undefined}
        onClick={(e) => (inCompanion ? setSheet("attach") : openMenuAt(e.currentTarget, [{ items: menuItems() }]))}
      >
        <SolidIcon name="attach" />
      </button>
      <Show when={!inCompanion}>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            // Cleared so choosing the same file again fires change.
            e.currentTarget.value = "";
            props.onFiles(files);
          }}
        />
      </Show>
      <Switch>
        <Match when={sheet() === "attach"}>
          <AttachSheet {...props} onPoll={() => setSheet("poll")} onThread={() => setSheet("thread")} onSchedule={() => {
            setSheet(null);
            openScheduleDialog(props.channelId, "picker");
          }} onClose={() => setSheet(null)} />
        </Match>
        <Match when={sheet() === "poll"}>
          <PollPage channelId={props.channelId} onClose={() => setSheet(null)} />
        </Match>
        <Match when={sheet() === "thread"}>
          <ThreadPage channelId={props.channelId} onClose={() => setSheet(null)} />
        </Match>
      </Switch>
    </>
  );
}
