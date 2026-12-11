// A rule's run limit: at most so many runs a minute, hour or day. Unset, every matching event runs.
import { RULE_LIMIT_RUNS_MAX, RULE_LIMIT_SPANS, type RuleLimit } from '@shared/ruleLimit';
import { Select } from '@/ui/Select';
import { NumberField } from '../SettingsLayout';
import { Field } from './fields';
import styles from './Rules.module.css';

const SPAN_OPTIONS = Object.entries(RULE_LIMIT_SPANS).map(([ms, span]) => ({ value: ms, label: span.per }));

/** A set limit's controls; removing it lets every matching event run. Events past it are listed in activity, not run. */
export function LimitField(props: { id: string; limit: RuleLimit; onChange: (limit: RuleLimit | undefined) => void }) {
  return (
    <Field
      label="Limit"
      for={props.id}
      hint="Messages past the limit show in activity as not run."
      removeLabel="Remove the limit"
      onRemove={() => props.onChange(undefined)}
    >
      <div class={styles.inline}>
        <span>At most</span>
        <NumberField
          id={props.id}
          label="Runs"
          min={1}
          max={RULE_LIMIT_RUNS_MAX}
          step={1}
          value={props.limit.runs}
          unit="times"
          onChange={(runs) => props.onChange({ ...props.limit, runs })}
        />
        <Select
          value={String(props.limit.perMs)}
          label="Per"
          options={SPAN_OPTIONS}
          onChange={(ms) => props.onChange({ ...props.limit, perMs: Number(ms) })}
        />
      </div>
    </Field>
  );
}
