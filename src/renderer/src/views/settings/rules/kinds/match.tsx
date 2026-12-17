// Keyword and Jev match editors and summaries.
import { Show } from 'solid-js';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import { asksJev } from '@shared/ruleKinds';
import { MESSAGE_TRIGGER, type TextConfig } from '@shared/ruleKinds/host';
import type { ContentKind } from '@shared/messageContent';
import type { HostJevFeature } from '@shared/settings';
import { aiSettings } from '@/state/preferences';
import { conditionWording, JevQuestionField } from '@/ui/JevQuestionField';
import { JEV_FEATURE_INFO } from '@/views/settings/jevFeatures';
import { PatternBuilder } from '../PatternBuilder';
import type { KindProps, KindView } from './types';
import styles from '../Rules.module.css';

const JEV_WORDING = conditionWording('Match', 'Jev question', 'e.g. Does `message` announce a sale?');
/** Names the Settings → Jev switch a match needs while it is off. */
function NeedsSwitch(props: { feature: HostJevFeature }) {
  return (
    <Show when={!aiSettings().jev[props.feature]}>
      <p class="cp-note">Turn on “{JEV_FEATURE_INFO[props.feature].label}” in Settings → Jev to use it.</p>
    </Show>
  );
}
// Each editor edits a match the If step added (kind.create()); the step's field removes it.
function TextEditor(props: KindProps<TextConfig>) {
  return (
    <PatternBuilder
      value={props.config}
      canAskJev={!props.spec || (props.spec.trigger.type === MESSAGE_TRIGGER && !props.spec.match.some(p=>p.type!=='text' && asksJev(p)))}
      onChange={props.onChange}
      where={props.spec?.gates ?? {}}
      contains={(props.spec?.narrow.find((p) => p.type === 'contains')?.config as ContentKind[] | undefined) ?? null}
    />
  );
}
function MeaningEditor(props: KindProps<string>) {
  return (
    <>
      <textarea
        id={props.id}
        class={styles.textarea}
        rows={2}
        placeholder="e.g. a keyboard group buy opening or closing"
        value={props.config}
        onInput={(e) => props.onChange(e.currentTarget.value)}
      />
      <NeedsSwitch feature="topicMeaning" />
    </>
  );
}
function JevEditor(props: KindProps<CustomJevQuestion>) {
  return (
    <>
      <JevQuestionField
        value={props.config}
        wording={JEV_WORDING}
        legendHidden
        optional={false}
        onChange={(q) => q && props.onChange(q)}
      />
      <NeedsSwitch feature="ruleQuestions" />
    </>
  );
}
const view = <C,>(v: KindView<C>): KindView => v as KindView;
/** Editors and summaries for direct, meaning, custom Jev and managed alert matches. */
export const matchViews: Record<string, KindView> = {
  text: view({ Editor: TextEditor, summary: () => 'keywords' }),
  meaning: view({
    label: () => (
      <>
        By meaning <span class={styles.jevTag}>Jev</span>
      </>
    ),
    Editor: MeaningEditor,
    summary: () => 'meaning (Jev)',
  }),
  jev: view({ Editor: JevEditor, summary: () => 'Jev question' }),
};
