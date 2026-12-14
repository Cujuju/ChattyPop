import { dayLabel } from './dates';
import styles from './LogParts.module.css';

export { dayLabel };

export function DayDivider(props: { label: string }) {
  return (
    <div class={styles.day} role="separator">
      {props.label}
    </div>
  );
}
