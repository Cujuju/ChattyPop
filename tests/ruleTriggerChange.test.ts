import { expect, it } from 'vitest';
import { triggerChange } from '../src/renderer/src/views/settings/rules/triggerChange';
import { newRuleInput } from '@shared/ruleSpec';
import { newTimedTrigger } from '@shared/ruleTime';
import { NEW_RULE_LIMIT } from '@shared/ruleLimit';

const schedule = { type: 'timed', config: newTimedTrigger('daily') };

it('names the settings a scheduled rule cannot keep without mutating the draft or dropping channels and actions', () => {
  const { spec } = newRuleInput();
  spec.gates = { channelIds: ['123'], authorIds: ['456'], authorsNot: true, edits: true, missed: true };
  spec.match = [{ type: 'text', config: { pattern: 'release', spec: null } }];
  spec.narrow = [{ type: 'contains', config: ['link'] }];
  spec.limit = NEW_RULE_LIMIT;
  const before = structuredClone(spec);
  const { patch, removed } = triggerChange(spec, schedule);
  expect(spec).toEqual(before);
  expect(removed).toEqual(['matches', 'edited messages', 'filters', 'people', 'missed messages', 'run limit']);
  expect({ ...spec, ...patch }).toEqual({
    ...spec, trigger: schedule, gates: { channelIds: ['123'], edits: false, missed: false },
    match: [], narrow: [], limit: undefined,
  });
});

it('keeps local matches for another message event and warns only about lost Jev and edit settings', () => {
  const { spec } = newRuleInput();
  spec.gates = { edits: true, missed: true };
  const text = { type: 'text', config: { pattern: 'sale', spec: null } };
  spec.match = [text, { type: 'meaning', config: 'new offer' }];
  const { patch, removed } = triggerChange(spec, { type: 'probe.tag', config: null });
  expect(removed).toEqual(['Jev conditions', 'edited messages']);
  expect(patch.match).toEqual([text]);
  expect(patch.gates).toEqual({ edits: false, missed: true });
});

it('needs no confirmation when only channels are restricted', () => {
  const { spec } = newRuleInput();
  spec.gates.channelIds = ['123'];
  expect(triggerChange(spec, schedule).removed).toEqual([]);
});
