// ctx.rules.edits: changes are checked, applied only while the rule is as checked, and undone exactly; nothing is deleted.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineCorePlugin, type CoreContext } from '@plugin-sdk/core';
import { testPlugin } from '@plugin-sdk/core/testing';
import { AFTER_MESSAGE, definePlugin, defineRuleAction } from '@plugin-sdk/shared';
import { RULE_SPEC_VERSION, type RuleInput } from '@shared/rules';
import { sameRuleInput } from '@shared/ruleEdits';
import { insertRule } from '../src/core/rules/ruleStore';
import { ruleEdits } from '../src/core/plugins/ruleEdits';
import { probe } from './pluginRuleDescriptor';
import { includeProbe, probeAction, probeInput, startProbe } from './pluginRuleProbe';

let remove: () => void;
let h: ReturnType<typeof startProbe>;
const edits = () => h.context().rules.edits;
const stored = (id: number): RuleInput => {
  const r = edits().list().find((rule) => rule.id === id)!;
  return { name: r.name, enabled: r.enabled, discordSend: r.discordSend, spec: r.spec };
};

beforeEach(() => {
  remove = includeProbe();
  h = startProbe();
});
afterEach(async () => {
  await h.host.setEnabled('ruleprobe', false);
  remove();
});

describe('rule edits', () => {
  it('creates through the rule service and undoes a create by removing that rule', () => {
    const checked = edits().check({ op: 'create', input: { ...probeInput(), name: '  New  ' } });
    expect(checked).toMatchObject({ op: 'create', ruleId: null, before: null, actsAsYou: false });
    expect(h.rules.list()).toHaveLength(0);
    const applied = edits().apply(checked);
    expect(stored(applied.ruleId)).toMatchObject({ name: 'New', enabled: true });
    expect(h.edits.at(-1)).toMatchObject({ ruleId: applied.ruleId, deleted: false });
    edits().undo(applied);
    expect(h.rules.list()).toHaveLength(0);
  });

  it('reads a rule in an older format, as a plugin built against an older SDK writes it', () => {
    const input = probeInput();
    const checked = edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, v: RULE_SPEC_VERSION - 1 } as never } });
    expect(checked.after.spec.v).toBe(RULE_SPEC_VERSION);
  });

  it('updates only while the rule is as checked, and undo restores the earlier rule', () => {
    const id = h.rules.create(probeInput());
    const before = stored(id);
    const change = edits().check({ op: 'update', ruleId: id, input: { ...before, name: 'Renamed', spec: { ...before.spec, actions: [probeAction('after')] } } });
    h.rules.update(id, { ...before, name: 'Owner edit' });
    expect(() => edits().apply(change)).toThrow('changed since');
    h.rules.update(id, before);
    const applied = edits().apply(change);
    expect(stored(id).spec.actions.map((a) => a.type)).toEqual(['ruleprobe.after']);
    edits().undo(applied);
    expect(sameRuleInput(stored(id), before)).toBe(true);
  });

  it('refuses undo once the rule changed after the apply', () => {
    const id = h.rules.create(probeInput());
    const applied = edits().apply(edits().check({ op: 'update', ruleId: id, input: { ...stored(id), name: 'AI' } }));
    h.rules.update(id, { ...stored(id), name: 'Owner' });
    expect(() => edits().undo(applied)).toThrow('changed since');
    expect(stored(id).name).toBe('Owner');
  });

  it('refuses an undo record whose earlier rule or operation was altered', () => {
    const id = h.rules.create(probeInput());
    const applied = edits().apply(edits().check({ op: 'update', ruleId: id, input: { ...stored(id), name: 'AI' } }));
    const widened = { ...applied.before!, spec: { ...applied.before!.spec, gates: { ...applied.before!.spec.gates, channelIds: 1234 } } };
    for (const bad of [{ ...applied, before: widened }, { ...applied, before: {} }, { ...applied, op: 'create' }]) {
      expect(() => edits().undo(bad as never)).toThrow('could not be read');
    }
    expect(stored(id).name).toBe('AI');
  });

  it('undoes changes to a stored rule whose part has no config, through a JSON round trip', () => {
    const input = probeInput();
    const id = insertRule(h.db, { ...input, spec: { ...input.spec, trigger: { type: input.spec.trigger.type } as never } }, Date.now());
    const roundTrip = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    const before = stored(id);
    edits().undo(roundTrip(edits().apply(roundTrip(edits().check({ op: 'turnOff', ruleId: id })))));
    expect(sameRuleInput(stored(id), before)).toBe(true);
    edits().undo(roundTrip(edits().apply(roundTrip(edits().check({ op: 'update', ruleId: id, input: { ...input, name: 'AI' } })))));
    expect(sameRuleInput(stored(id), before)).toBe(true);
  });

  it('undoes a turn-off only to the same rule switched back on', () => {
    const input = probeInput();
    const id = h.rules.create({ ...input, spec: { ...input.spec, gates: { ...input.spec.gates, channelIds: ['111111111111111111'] } } });
    const applied = edits().apply(edits().check({ op: 'turnOff', ruleId: id }));
    const everywhere = { ...applied.before!, spec: { ...applied.before!.spec, gates: { ...applied.before!.spec.gates, channelIds: undefined } } };
    expect(() => edits().undo({ ...applied, before: everywhere })).toThrow('could not be read');
    expect(stored(id).enabled).toBe(false);
  });

  it('turns a rule off instead of deleting it, and undo turns it back on', () => {
    const id = h.rules.create(probeInput());
    expect(() => edits().apply({ ...edits().check({ op: 'turnOff', ruleId: id }), after: null } as never)).toThrow('could not be read');
    expect(stored(id).enabled).toBe(true);
    const applied = edits().apply(edits().check({ op: 'turnOff', ruleId: id }));
    expect(stored(id).enabled).toBe(false);
    expect(() => edits().check({ op: 'turnOff', ruleId: id })).toThrow('already off');
    edits().undo(applied);
    expect(stored(id).enabled).toBe(true);
  });

  it('rejects malformed input, undeclared kinds, repeated action ids and managed rules', () => {
    const input = probeInput();
    expect(() => edits().check({ op: 'create', input: { ...input, spec: 'x' } as unknown as RuleInput })).toThrow('could not be read');
    for (const bad of [null, { op: 'create' }, { op: 'create', input: { ...input, spec: { ...input.spec, gates: { ...input.spec.gates, channelIds: 1234 } } } },
      { op: 'create', input: { ...input, spec: { ...input.spec, match: [{ type: 'meaning', config: null }] } } },
      { op: 'create', input: { ...input, spec: { ...input.spec, trigger: { type: input.spec.trigger.type, config: undefined } } } }]) {
      expect(() => edits().check(bad as never)).toThrow('could not be read');
    }
    expect(() => edits().apply({ op: 'create', ruleId: null, before: null } as never)).toThrow('could not be read');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, actions: [{ id: 'a', type: 'nope.act', config: null }] } } })).toThrow('No rule actions kind nope.act');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, actions: [probeAction(), probeAction()] } } })).toThrow('could not be read');
    expect(() => edits().check({ op: 'create', input: { ...input, name: ' ' } })).toThrow('Name the rule');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, gates: { ...input.spec.gates, channels: ['1'] } } } as never })).toThrow('Unknown field channels');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, gates: { ...input.spec.gates, '': null, channels: ['1'] } } } as never })).toThrow('Unknown field');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, trigger: { type: 'timed', config: { kind: 'weekly' } } } } })).toThrow('Pick when it runs');
    expect(() => edits().check({ op: 'delete', ruleId: 1 } as never)).toThrow('could not be read');
    const managed = insertRule(h.db, input, Date.now(), 'ruleprobe.kept');
    expect(() => edits().check({ op: 'turnOff', ruleId: managed })).toThrow('manages this rule');
  });

  it('lists every declared kind with its default config and availability', () => {
    const kinds = edits().kinds();
    expect(kinds.find((k) => k.type === 'ruleprobe.filter')).toMatchObject({ section: 'filters', defaultConfig: 1, unavailable: null });
    expect(kinds.find((k) => k.type === 'ruleprobe.instant')).toMatchObject({ section: 'actions', actsAsYou: false, targets: ['message'] });
    expect(kinds.some((k) => k.section === 'triggers' && k.event === 'message')).toBe(true);
  });

  it('refuses a plugin that does not declare editsRules, and every call once it is off', async () => {
    const undeclared = ruleEdits({ ...probe, editsRules: false }, h.engine.kinds, () => true);
    expect(() => undeclared.list()).toThrow('declares no editsRules');
    expect(() => undeclared.check({ op: 'create', input: probeInput() })).toThrow('declares no editsRules');
    const held = edits();
    await h.host.setEnabled('ruleprobe', false);
    expect(() => held.check({ op: 'create', input: probeInput() })).toThrow(/not active|inactive|off/i);
  });

  it('uses the kinds installed in the testing host', () => {
    const kindPlugin = definePlugin({ manifest: { id: 'kindprobe', name: 'Kind probe', version: '1', description: '' },
      rules: { actions: [defineRuleAction({ ...AFTER_MESSAGE, type: 'kindprobe.go', label: 'Go', hint: '', create: () => 'x', validate() {} })] } });
    const editor = definePlugin({ manifest: { id: 'editprobe', name: 'Edit probe', version: '1', description: '' }, editsRules: true });
    let ctx!: CoreContext<typeof editor>;
    testPlugin(defineCorePlugin(editor, (c) => { ctx = c; }), { with: [kindPlugin] });
    expect(ctx.rules.edits.kinds().find((k) => k.type === 'kindprobe.go')).toMatchObject({ section: 'actions', defaultConfig: 'x' });
    const input = probeInput({ actions: [{ id: 'go', type: 'kindprobe.go', config: 'x' }] });
    expect(ctx.rules.edits.apply(ctx.rules.edits.check({ op: 'create', input })).ruleId).toBeGreaterThan(0);
  });

  it('holds installed kinds to their rule-level checks', () => {
    const kindPlugin = definePlugin({ manifest: { id: 'kindprobe', name: 'Kind probe', version: '1', description: '' },
      rules: { actions: [defineRuleAction({ ...AFTER_MESSAGE, actsAsYou: true, type: 'kindprobe.post', label: 'Post', hint: '', create: () => 'x', validate() {} })] } });
    const editor = definePlugin({ manifest: { id: 'editprobe', name: 'Edit probe', version: '1', description: '' }, editsRules: true });
    let ctx!: CoreContext<typeof editor>;
    testPlugin(defineCorePlugin(editor, (c) => { ctx = c; }), { with: [kindPlugin] });
    const input = probeInput({ actions: [{ id: 'post', type: 'kindprobe.post', config: 'x' }] });
    expect(() => ctx.rules.edits.check({ op: 'create', input })).toThrow('Post to Discord as you');
    expect(ctx.rules.edits.check({ op: 'create', input: { ...input, discordSend: true } }).actsAsYou).toBe(true);
  });
});
