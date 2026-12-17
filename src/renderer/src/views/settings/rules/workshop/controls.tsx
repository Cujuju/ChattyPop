import { Show, type JSX } from 'solid-js';
import { Icon, type IconName } from '@/ui/icons';
import { Select } from '@/ui/Select';
import css from './Workshop.module.css';

export function Button(p: {
  children?: JSX.Element;
  icon?: IconName;
  label?: string;
  onClick: () => void;
  disabled?: boolean;
  plain?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      class={p.plain ? css.link : 'cp-button'}
      disabled={p.disabled}
      aria-pressed={p.active}
      aria-label={p.label}
      title={p.label}
      onClick={() => p.onClick()}
    >
      <Show when={p.icon}>{(i) => <Icon name={i()} />}</Show>
      {p.children}
    </button>
  );
}
export function Choice<T extends string>(p: { label: string; value: T; items: Record<T, string>; change: (v: T) => void }) {
  return (
    <Select
      label={p.label}
      value={p.value}
      options={(Object.keys(p.items) as T[]).map((value) => ({ value, label: p.items[value] }))}
      onChange={(v) => p.change(v as T)}
    />
  );
}
export function Check(p: { label: string; value?: boolean; change: (v: boolean) => void }) {
  return (
    <label class="cp-check">
      <input type="checkbox" checked={!!p.value} onChange={(e) => p.change(e.currentTarget.checked)} />
      {p.label}
    </label>
  );
}
export function NumberField(p: { label: string; value?: number; change: (v: number) => void; placeholder?: string }) {
  return (
    <input
      type="number"
      aria-label={p.label}
      value={Number.isFinite(p.value) ? p.value : ''}
      placeholder={p.placeholder}
      onInput={(e) => p.change(e.currentTarget.valueAsNumber)}
    />
  );
}
export function Tutor(p: { children: JSX.Element }) {
  return (
    <div class={css.tutor}>
      <Icon name="summary" />
      <div>
        <b>Regex tutor</b> {p.children}
      </div>
    </div>
  );
}
export function insert(field: HTMLTextAreaElement, value: string, change: (v: string) => void) {
  field.setRangeText(value, field.selectionStart, field.selectionEnd, 'end');
  change(field.value);
  field.focus();
}
