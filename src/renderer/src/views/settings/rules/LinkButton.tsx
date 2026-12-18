import type { JSX } from 'solid-js';
import styles from './Rules.module.css';

/** A small link-coloured text button at the start of its column (insert a placeholder, choose an emoji). Other attributes pass through. */
export const LinkButton = (props: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'class' | 'type'>) => (
  <button type="button" {...props} class={styles.linkButton} />
);
