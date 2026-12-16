// ctx.rules.edits: changes are checked, applied only while the rule is as checked, and undone exactly; nothing is deleted.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RuleInput } from '@shared/rules';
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

  it('turns a rule off instead of deleting it, and undo turns it back on', () => {
    const id = h.rules.create(probeInput());
    const applied = edits().apply(edits().check({ op: 'turnOff', ruleId: id }));
    expect(stored(id).enabled).toBe(false);
    expect(() => edits().check({ op: 'turnOff', ruleId: id })).toThrow('already off');
    edits().undo(applied);
    expect(stored(id).enabled).toBe(true);
  });

  it('rejects malformed input, undeclared kinds, repeated action ids and managed rules', () => {
    const input = probeInput();
    expect(() => edits().check({ op: 'create', input: { ...input, spec: 'x' } as unknown as RuleInput })).toThrow('could not be read');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, actions: [{ id: 'a', type: 'nope.act', config: null }] } } })).toThrow('No rule actions kind nope.act');
    expect(() => edits().check({ op: 'create', input: { ...input, spec: { ...input.spec, actions: [probeAction(), probeAction()] } } })).toThrow('own id');
    expect(() => edits().check({ op: 'create', input: { ...input, name: ' ' } })).toThrow('Name the rule');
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

  it('refuses a plugin that does not declare editsRules', () => {
    const undeclared = ruleEdits({ ...probe, editsRules: false }, h.engine.kinds, () => true);
    expect(() => undeclared.list()).toThrow('declares no editsRules');
  });
});
