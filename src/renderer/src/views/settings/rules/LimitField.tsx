// A rule's run limit: off, or at most so many runs a minute, hour or day.
import { Show } from 'solid-js';
import { NEW_RULE_LIMIT, RULE_LIMIT_RUNS_MAX, RULE_LIMIT_SPANS, type RuleLimit } from '@shared/ruleLimit';
import { Select } from '@/ui/Select';
import { Switch } from '@/ui/Switch';
import { NumberField, settingsControl as c } from '../SettingsLayout';
import { Field } from './fields';
import styles from './Rules.module.css';

const SPAN_OPTIONS = Object.entries(RULE_LIMIT_SPANS).map(([ms, unit]) => ({ value: ms, label: `a ${unit}` }));

/** Off: every matching event runs. On: events past the limit are listed in activity, not run. */
export function LimitField(props: { id: string; limit: RuleLimit | undefined; onChange: (limit: RuleLimit | undefined) => void }) {
  return (
    <Field
      label="Limit"
      for={props.id}
      hint={props.limit ? 'Messages past the limit show in activity as not run.' : 'Runs on every match.'}
    >
      <div class={styles.inline}>
        <Switch
          id={props.id}
          checked={!!props.limit}
          label="Limit how often the rule runs"
          onChange={(on) => props.onChange(on ? NEW_RULE_LIMIT : undefined)}
        />
        <Show when={props.limit}>
          {(l) => (
            <>
              <span>At most</span>
              <NumberField
                label="Runs"
                min={1}
                max={RULE_LIMIT_RUNS_MAX}
                step={1}
                value={l().runs}
                unit="times"
                onChange={(runs) => props.onChange({ ...l(), runs })}
              />
              <Select
                class={c.select}
                value={String(l().perMs)}
                label="Per"
                options={SPAN_OPTIONS}
                onChange={(ms) => props.onChange({ ...l(), perMs: Number(ms) })}
              />
            </>
          )}
        </Show>
      </div>
    </Field>
  );
}
