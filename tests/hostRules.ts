// The host's rule services with no plugin's kinds, and rule inputs: what any plugin's rule tests build on.
import { upgradeRuleSpec } from '@shared/ruleUpgrade';
import type { RuleAction, RuleGates, RuleInput, RulePreview, RuleSpec } from '@shared/rules';
import type { ContentKind } from '@shared/messageContent';
import type { TextMatch } from '@cujuju/solidjs-pattern-workshop/engine';
import { newGates } from '@shared/ruleSpec';
import type { AppEvent } from '@shared/contract';
import type { JevFeature } from '@shared/settings';
import type { DecisionProvider } from '../src/core/ai/decisions';
import type { Db } from '../src/core/db';
import type { ActionDeps } from '../src/core/rules/hostActions';
import { createRuleActions } from '../src/core/rules/hostKinds';
import { RuleEngine } from '../src/core/rules/engine';
import { RuleMatcher } from '../src/core/rules/matcher';
import { RuleService } from '../src/core/rules/ruleService';
import { onTestFinished } from 'vitest';
import { closeArchiveReads } from '../src/core/reads/archiveReads';
import type {
  LegacyRuleMatch as RuleMatch,
  LegacyRuleNarrow as RuleNarrow,
  LegacyRuleTrigger as RuleTrigger,
} from './ruleFixtures';

/** Host actions with nothing behind them: a command action fails. */
const NO_HOST_DEPS: ActionDeps = {
  runPluginCommand: () => Promise.reject(new Error('no plugins in this test')),
};

/**
 * The host's rule services over `db`, wired as core wires them, with no plugin's kinds registered. The engine reloads
 * on every kind registration, so a plugin's kinds may follow it.
 */
export function hostRuleStack(
  db: Db,
  emit: (e: AppEvent) => void,
  jevFor: (feature: JevFeature) => DecisionProvider | null,
  deps: ActionDeps = NO_HOST_DEPS,
  now: () => number = Date.now,
) {
  const actions = createRuleActions(db, deps, emit, now);
  const engine = new RuleEngine(db, emit, actions, now);
  const matcher = new RuleMatcher(db, engine, jevFor);
  onTestFinished(async () => { matcher.dispose(); await closeArchiveReads(db); });
  const rules = new RuleService(db, emit, engine, matcher, now);
  return { engine, actions, matcher, rules };
}

/** A rule input: every new message unless `trigger`, gates, match or narrow say otherwise. */
export function ruleInput(
  actions: RuleAction[],
  o: {
    trigger?: RuleTrigger;
    gates?: Partial<RuleGates>;
    match?: RuleMatch;
    narrow?: RuleNarrow;
    discordSend?: boolean;
    name?: string;
  } = {},
): RuleInput {
  return {
    name: o.name ?? 'R',
    enabled: true,
    discordSend: o.discordSend ?? false,
    spec: {
      ...upgradeRuleSpec(
        JSON.stringify({
          v: 3,
          trigger: o.trigger ?? { kind: 'message' },
          gates: { ...newGates(), ...o.gates },
          match: o.match ?? {},
          narrow: o.narrow ?? {},
          actions: [],
        }),
      ),
      actions,
    } as unknown as RuleSpec,
  };
}

/** The editor's archive check of a draft matching `text` alone, in `gates`, carrying any of `contains`. */
export function previewText(
  rules: Pick<RuleService, 'preview'>,
  text: string | TextMatch,
  gates: Partial<RuleGates> = {},
  contains?: ContentKind[],
): RulePreview {
  const match = { text: typeof text === 'string' ? { pattern: text, spec: null } : text };
  return rules.preview(ruleInput([], { match, gates, narrow: contains ? { contains } : {} }).spec);
}

/** More runs than any rule test makes. */
const RUNS_READ = 100;

/** Each run of a rule as [message id, live, [action outcome…]], oldest first. */
export function runsOf(h: { rules: Pick<RuleService, 'runs'> }, ruleId: number): [string | null, boolean, string[]][] {
  return h.rules
    .runs(ruleId, RUNS_READ)
    .reverse()
    .map((r) => [r.messageId, r.live, r.actions.map((a) => a.outcome)]);
}
