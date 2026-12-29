// Rule handlers: storage, the engine's reload, Alert history, Jev re-asks and the change events, kept together
// so every path does all of them.
import { DISCORD_POSTS_PER_HOUR_MAX } from '@shared/discord';
import { MS_PER_HOUR } from '@shared/units';
import type { AppEvent } from '@shared/contract';
import { ruleSubject, type Rule, type RuleInput, type RulePreview, type RuleRun, type RuleSpec } from '@shared/rules';
import type { Db } from '../db';
import { previewRule } from '../rulePreview';
import { syncManagedRules } from './managed';
import type { RuleEngine } from './engine';
import type { RuleMatcher } from './matcher';
import { deleteRule, insertRule, listRules, managedRuleId, ruleRuns, setRuleGroup, storedSpec, updateRule } from './ruleStore';

/** Stores rule edits, recompiles rules and synchronizes dependent state. */
export class RuleService {
  constructor(
    private readonly db: Db,
    private readonly emit: (e: AppEvent) => void,
    private readonly engine: RuleEngine,
    private readonly matcher: RuleMatcher,
    private readonly now: () => number = Date.now,
  ) {
    engine.kinds.bindManaged({
      sync: (list) => {
        const changed = syncManagedRules(db, list, now());
        if (changed.length) {
          this.changed();
          for (const ruleId of changed) this.edited(ruleId, false);
          matcher.requestCatchUp();
        }
        return changed.length > 0;
      },
      ruleId: (key) => managedRuleId(db, key),
    });
    engine.kinds.bindWrites(this);
  }

  /** The core writer reserves synchronously before dispatch. Failed and pending writes keep their slots. */
  claimAutomaticPost(): void {
    const at = this.now();
    this.db.prepare('DELETE FROM automatic_post_attempts WHERE at <= ?').run(at - MS_PER_HOUR);
    if (this.automaticPostAttempts(at) >= DISCORD_POSTS_PER_HOUR_MAX)
      throw new Error(`Automatic Discord posting limit reached (${DISCORD_POSTS_PER_HOUR_MAX} attempts in the last hour across all plugins).`);
    this.db.prepare('INSERT INTO automatic_post_attempts (at) VALUES (?)').run(at);
    this.emit({ type: 'rules-changed' });
  }

  automaticPostAttempts(at = this.now()): number {
    return this.db.prepare('SELECT count(*) FROM automatic_post_attempts WHERE at > ?').pluck().get(at - MS_PER_HOUR) as number;
  }

  recordAutomaticPost(id: string): void {
    const at = this.now();
    this.db.prepare('DELETE FROM automatic_posts WHERE posted_at <= ?').run(at - MS_PER_HOUR);
    const inserted = this.db.prepare('INSERT OR IGNORE INTO automatic_posts (message_id, posted_at) VALUES (?, ?)').run(id, at);
    if (inserted.changes) this.emit({ type: 'rules-changed' });
  }

  automaticPostsThisHour(): number {
    return this.db.prepare('SELECT count(*) FROM automatic_posts WHERE posted_at > ?').pluck().get(this.now() - MS_PER_HOUR) as number;
  }

  /** Tells rule-kind owners a stored rule changed, with its spec after the edit. */
  private edited(ruleId: number, matchChanged: boolean): void {
    this.engine.kinds.edited({ ruleId, matchChanged, deleted: false, spec: storedSpec(this.db, ruleId) });
  }

  private changed(): void {
    this.engine.reload();
    this.emit({ type: 'rules-changed' });
  }

  /** After a rule's match may have changed: its history over the archive, and the lookback window asked again. */
  private rematch(id: number, jevChanged: boolean): void {
    if (jevChanged) this.matcher.forget(ruleSubject(id)); // answers to the old question no longer apply
    this.matcher.requestCatchUp();
  }

  list(): Rule[] {
    return listRules(this.db).map((rule) => ({
      ...rule,
      error: rule.error ?? this.engine.kinds.unavailableRule(rule.spec),
    }));
  }

  create(input: RuleInput): number {
    const id = insertRule(this.db, input, this.now());
    this.changed();
    this.edited(id, false);
    this.rematch(id, false);
    return id;
  }

  update(id: number, input: RuleInput): void {
    const { jevChanged, matchChanged } = updateRule(this.db, id, input, this.now());
    this.changed();
    this.edited(id, matchChanged);
    this.rematch(id, jevChanged);
  }

  /** Display only: the engine's rules don't change, so only the list refreshes. */
  setGroup(ids: readonly number[], group: string | null): void {
    setRuleGroup(this.db, ids, group);
    this.emit({ type: 'rules-changed' });
  }

  remove(id: number): void {
    deleteRule(this.db, id);
    this.engine.kinds.edited({ ruleId: id, matchChanged: false, deleted: true, spec: null }); // its runs and plugin rows cascade
    this.matcher.forget(ruleSubject(id));
    this.changed();
  }

  runs(ruleId: number, limit: number): RuleRun[] {
    return ruleRuns(this.db, ruleId, limit);
  }

  /** A draft's conditions checked on recent archived messages, with the kinds installed now. */
  preview(spec: RuleSpec): RulePreview {
    return previewRule(this.db, this.engine.kinds, spec, this.matcher.owner(), this.now());
  }
}
