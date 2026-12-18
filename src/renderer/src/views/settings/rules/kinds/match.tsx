// Keyword and Jev match editors and summaries.
import { Show } from 'solid-js';
import { PatternBuilder, type PreviewProps } from '@cujuju/solidjs-pattern-workshop';
import { onCleanup } from '@plugin-sdk/renderer/containment';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import { asksJev } from '@shared/ruleKinds';
import { MESSAGE_TRIGGER, type TextConfig } from '@shared/ruleKinds/host';
import type { HostJevFeature } from '@shared/settings';
import { aiSettings } from '@/state/preferences';
import { setOverlayCover } from '@/state/windows';
import { conditionWording, JevQuestionField } from '@/ui/JevQuestionField';
import { JEV_FEATURE_INFO } from '@/views/settings/jevFeatures';
import { ArchivePreview } from '../ArchivePreview';
import type { KindProps, KindView } from './types';
import styles from '../Rules.module.css';

const JEV_WORDING = {
  ...conditionWording('Match', 'Jev question', 'e.g. Does `message` announce a sale?'),
  yes: 'Minimum confidence for “Yes”',
  choice: 'Minimum confidence for selected answers',
  tick: 'Match this answer',
  choiceHint: 'Select the answers that should count as a match.',
};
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
  // props.spec holds the rule's other matches.
  const canAskJev = () => !props.spec || (props.spec.trigger.type === MESSAGE_TRIGGER && !props.spec.match.some((p) => asksJev(p)));
  // The pattern dialog checks this pattern alone, in the rule's scope and filters; Conditions' Test it checks them all.
  const preview = (slot: PreviewProps) => (
    <Show when={props.spec}>
      {(spec) => <ArchivePreview spec={{ ...spec(), match: [{ type: 'text', config: slot.value }], matchAll: undefined }} />}
    </Show>
  );
  // The toolkit opens a native modal inside the Settings window and rule form.
  onCleanup(() => setOverlayCover('patternWorkshop', null));
  return (
    <div
      on:beforetoggle={{
        capture: true,
        handleEvent(e) {
          if (e.target instanceof HTMLDialogElement) setOverlayCover('patternWorkshop', e.newState === 'open' ? 'window' : null);
        },
      }}
      onKeyDown={(e) => {
        if (!e.target.closest('dialog:modal')) return;
        if (e.key === 'Escape') e.stopPropagation();
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
      onClick={(e) => {
        if (e.target instanceof HTMLDialogElement) e.target.requestClose();
      }}
    >
      <PatternBuilder
        value={props.config}
        onChange={props.onChange}
        preview={preview}
        tester={!props.spec}
        meaningBlocked={canAskJev() ? undefined : 'Similar meaning requires a message trigger and no other Jev question in this rule.'}
        meaningHint={aiSettings().jev.topicMeaning ? undefined : `Enable “${JEV_FEATURE_INFO.topicMeaning.label}” in Settings → Jev.`}
      />
    </div>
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
        roomy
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
