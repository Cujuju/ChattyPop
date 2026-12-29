// The composer's GIF, sticker and emoji buttons, which open and close the expression picker.
import { For } from "solid-js";
import { inCompanion } from '@/state/ui';
import { look } from '@/theme/look';
import { SolidIcon } from '@/ui/solidIcons';
import type { PickerTab } from "./ExpressionPicker";
import styles from "./Composer.module.css";

/** A picker button: opens the picker on `tab`, reads pressed while the picker shows any of `owns`, and then closes it. */
interface PickerButton {
  tab: "gif" | "sticker" | "emoji";
  label: string;
  owns: readonly PickerTab[];
}

/** Desktop shows separate expression buttons; phone shows emoji with GIF and sticker tabs. Nearest Send first: the composer lays them out from the right. */
const PICKER_BUTTONS: readonly PickerButton[] = inCompanion
  ? [
      {
        tab: "emoji",
        label: "Emoji, GIFs and stickers",
        owns: ["gif", "sticker", "emoji", "system"],
      },
    ]
  : [
      { tab: "emoji", label: "Search emoji", owns: ["emoji", "system"] },
      { tab: "sticker", label: "Search stickers", owns: ["sticker"] },
      { tab: "gif", label: "Search GIFs", owns: ["gif"] },
    ];

/** `picker` is the tab the picker shows, null while closed; `onPicker` opens it on a tab or closes it (null). */
export function PickerButtons(props: {
  picker: PickerTab | null;
  onPicker: (tab: PickerTab | null) => void;
}) {
  const pickerShows = (b: PickerButton): boolean => {
    const tab = props.picker;
    return tab !== null && b.owns.includes(tab);
  };
  const togglePicker = (b: PickerButton): void =>
    props.onPicker(pickerShows(b) ? null : b.tab);
  return (
    <For each={PICKER_BUTTONS}>
      {(b) => (
        <button
          type="button"
          class={`${styles.iconButton} ${look.boxButton}`}
          aria-label={b.label}
          title={b.label}
          aria-pressed={pickerShows(b)}
          onClick={() => togglePicker(b)}
        >
          <SolidIcon name={b.tab} />
        </button>
      )}
    </For>
  );
}
