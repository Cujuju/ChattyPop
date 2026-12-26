// Runs gates/direct matches, then shared Jev questions and urgency. Matches fire rules; only live, urgent matches notify.
import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { RawUser } from '@shared/discord';
import type { JevRerunResult } from '@shared/jevQueries';
import type { JevFeature } from '@shared/settings';
import { interactive, sumCosts, type DecisionProvider, type Question } from '../ai/decisions';
import { MATCH_KIND, type Hit } from './hit';
import { liveAtOf, type Arrived, type LiveAt, type TextMessage } from '../arrival';
import type { Db } from '../db';
import { MESSAGES_PER_REQUEST, MessageJudge, pastLookback, type Answers, type BatchResult, type Fresh } from '../jev/messageJudge';
import { featuresOf, isRegistered, messageQuestions, type MessageQuestion, type QuestionContext } from '../jev/messageQuestions';
import type { RuleQuestion } from '../jev/questions';
import {
  directMatch,
  questionMatch,
  gatesPass,
  narrowPasses,
  scopePasses,
  type CompiledRule,
  type MessageFacts,
} from './compile';
import { hasHistory, type RuleEngine } from './engine';
import { questionSignature } from './ruleStore';
import { RuleCatchUp } from './catchUp';
import { textMessage } from '../queries/messageText';
import { CATCH_UP_TURN_ROWS } from './catchUpRead';
import { taskFailed, taskSucceeded } from '../coreTask';

/** How a message came to a check, and what is still open about it. */
interface CheckContext extends QuestionContext {
  /** Rules whose question about the text this edit replaced has no answer yet. */
  undecided?: ReadonlySet<number>;
}

/** One message's Jev request: its questions, and who acts on each answer. */
interface Request {
  eventId: number;
  jev: DecisionProvider;
  questions: Record<string, Question>;
  /** Answers the text settled on its own (MessageQuestion.certain): stored, never asked. */
  certain: Answers;
  /** Each rule asked, with its question signature when asked: an edit meanwhile makes its answer stale. */
  rules: { r: CompiledRule; q: RuleQuestion; signature: string }[];
  extras: MessageQuestion[];
  /** A subject is fresh while any of its askers still asks it unchanged. */
  fresh: Fresh;
  /** How the message arrived: a rule's gates are checked against it again when the answers come. */
  ctx: CheckContext;
}

/** `req` with only the questions `asks` keeps; null when it keeps none. */
function limited(req: Request, asks: (subject: string) => boolean): Request | null {
  const only = <T>(by: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(by).filter(([subject]) => asks(subject)));
  const questions = only(req.questions);
  const certain = only(req.certain);
  if (!Object.keys({ ...questions, ...certain }).length) return null;
  return { ...req, questions, certain, rules: req.rules.filter(({ q }) => asks(q.subject)), extras: req.extras.filter((q) => asks(q.subject)) };
}

/** How catch-up and re-asks judge a message: as a missed one. */
const PAST: CheckContext = { live: false, edit: false, mayAct: () => false };

export class RuleMatcher {
  private readonly catchUp: RuleCatchUp;
  private ended = false;
  private readonly judge: MessageJudge;
  /** The signed-in Discord user; unknown until main reports it. */
  private self: RawUser | null = null;
  /** Each message whose latest check waits for Jev, and the rules without an answer about it. */
  private readonly unanswered = new Map<string, { req: Request; rules: ReadonlySet<number> }>();

  constructor(
    private readonly db: Db,
    private readonly engine: RuleEngine,
    /** Jev when the user turned that feature on and a key pays for it; read per message so Settings apply at once. */
    private readonly jevFor: (feature: JevFeature) => DecisionProvider | null,
  ) {
    this.judge = new MessageJudge(db);
    this.catchUp = new RuleCatchUp(db, (messages, judged) => this.matchPast(messages, judged));
  }

  setSelf(user: RawUser): void {
    const first = this.self === null;
    this.self = user;
    if (first) this.requestCatchUp(); // "Aimed at you" can only be judged once the owner is known
  }

  /** The owner once known, for matches about them ("Aimed at you"). */
  owner(): RawUser | null {
    return this.self;
  }

  dispose(): void { this.ended = true; this.catchUp.dispose(); }

  /** Processes new/edited messages after derivation. arrived records text source/time; askJev false permits direct matches and text-certain answers only. */
  check(m: TextMessage, arrived: Arrived, askJev = true): void {
    const eventId = this.engine.nextEventId();
    this.engine.kinds.message(m);
    const liveAt = liveAtOf(m, arrived);
    const fired = new Set<string>();
    const ctx: CheckContext = {
      live: liveAt !== null, edit: arrived.edit, mayAct: (type) => fired.has(type),
      undecided: this.unanswered.get(m.id)?.rules,
    };
    const ask = this.evaluate(m, ctx, (r, hit) => {
      if (this.hit(r, m, hit, liveAt, eventId)) {
        for (const a of r.spec.actions) fired.add(a.type);
      }
    });
    // Jev judges text; a message without any is matched directly or not at all.
    const all = m.content || m.linked ? this.request(eventId, m, askJev ? ask : [], ctx, null, askJev) : null;
    // Past the lookback only an owner's run asks: an edit meanwhile is asked what is still open of it, and nothing else.
    const req = all && pastLookback(m) ? limited(all, (subject) => all.rules.some(({ r, q }) => q.subject === subject && ctx.undecided?.has(r.id))) : all;
    if (req) this.asking(m, req);
    const settle = () => { this.answered(m, req); this.engine.kinds.settle({ eventId, m, answers: null }); };
    const asked =
      req !== null &&
      this.judge.judge(liveAt === null ? req.jev : interactive(req.jev), m, req.questions, (a) => { this.answered(m, req); this.apply(m, a, req, liveAt); }, settle, req.certain, req.fresh);
    if (!asked) settle();
  }

  /** `req` asks about `m`'s current text, in place of any older request; the rules that one left undecided still are. */
  private asking(m: TextMessage, req: Request): void {
    if (req.rules.length) this.unanswered.set(m.id, { req, rules: new Set([...(req.ctx.undecided ?? []), ...req.rules.map(({ r }) => r.id)]) });
  }

  private answered(m: TextMessage, req: Request | null): void {
    if (this.unanswered.get(m.id)?.req === req) this.unanswered.delete(m.id);
  }

  /** Fires every rule `m` matches directly (via `onHit`); returns the rules still to ask Jev about. */
  private evaluate(m: TextMessage, ctx: CheckContext, onHit: (r: CompiledRule, hit: Hit) => void): CompiledRule[] {
    const f = this.engine.facts(m);
    const ask: CompiledRule[] = [];
    for (const r of this.engine.messageRules()) {
      if (!this.eligible(r, f, ctx) || !narrowPasses(r, f)) continue;
      const hit = directMatch(r, f, this.self);
      if (hit) onHit(r, hit);
      else if (!r.byNarrow) ask.push(r);
    }
    return ask;
  }

  /**
   * A message older than the rule is history: an Alert rule takes it on where and who (the alert lands read). Newer: the
   * gates.
   */
  private eligible(r: CompiledRule, f: MessageFacts, ctx: CheckContext): boolean {
    if (f.m.ts < r.armedAt) return hasHistory(r) && scopePasses(r, f);
    // An edit made while Jev was asked replaces the text the rule never got an answer about.
    return gatesPass(r, f, ctx.undecided?.has(r.id) ? { ...ctx, edit: false } : ctx);
  }

  /** A match: fires the rule, or for a message older than it, records history. */
  private hit(r: CompiledRule, m: TextMessage, hit: Hit, liveAt: LiveAt, eventId: number): boolean {
    if (m.ts >= r.armedAt) return this.engine.fire(r, m, hit, liveAt, eventId);
    this.engine.recordHistory(r, m, hit, eventId);
    return false;
  }

  /** Collects current questions, excluding answered catch-up subjects. Urgency applies only to possible live alerts; askJev false keeps text-certain answers. */
  private request(
    eventId: number,
    m: TextMessage,
    ask: CompiledRule[],
    ctx: CheckContext,
    judged: Set<string> | null,
    askJev = true,
  ): Request | null {
    let jev: DecisionProvider | null = null;
    const use = (features: readonly JevFeature[]): boolean => {
      const j = features.map((f) => this.jevFor(f)).find((x) => x !== null) ?? null;
      jev ??= j;
      return j !== null;
    };
    const unasked = (subject: string): boolean => !judged?.has(`${m.id}|${subject}`);
    const questions: Record<string, Question> = {};
    const rules: Request['rules'] = [];
    const facts = this.engine.facts(m);
    for (const r of ask) {
      const q = questionMatch(r, facts, this.self);
      if (!q || !unasked(q.subject) || !use(q.features)) continue;
      questions[q.subject] = q.question;
      rules.push({ r, q, signature: questionSignature(r.spec) });
    }
    const context: QuestionContext = {
      live: ctx.live,
      edit: ctx.edit,
      mayAct: (type) => ctx.mayAct(type) || rules.some(({ r }) => r.spec.actions.some((a) => a.type === type)),
    };
    const extras: MessageQuestion[] = [];
    const certain: Answers = {};
    for (const q of messageQuestions()) {
      if (!unasked(q.subject) || !use(featuresOf(q))) continue;
      const settled = q.certain?.(m);
      if (settled) {
        certain[q.subject] = settled;
        extras.push(q);
        continue;
      }
      const question = askJev ? q.question(m, context) : null;
      if (!question) continue;
      questions[q.subject] = question;
      extras.push(q);
    }
    const fresh: Fresh = (subject) =>
      rules.some(({ r, q, signature }) => q.subject === subject && this.current(r.id, signature) !== undefined) ||
      extras.some((q) => q.subject === subject && isRegistered(q));
    return jev && Object.keys({ ...questions, ...certain }).length
      ? { eventId, jev, questions, certain, rules, extras, fresh, ctx }
      : null;
  }

  /** The rule as compiled now, if it still asks the question it asked with `signature`; undefined when off, deleted or edited. */
  private current(ruleId: number, signature: string): CompiledRule | undefined {
    const r = this.engine.find(ruleId);
    return r && questionSignature(r.spec) === signature ? r : undefined;
  }

  /**
   * Fires fresh Jev matches and handlers, then notifies new urgent alerts. Answers about text the message no longer has
   * act on nothing; a rule acts only as it is now: still asking the same question, its gates and narrowing passing.
   */
  private apply(m: TextMessage, answers: Answers, req: Request, liveAt: LiveAt): void {
    if (!this.judge.isCurrent(m)) {
      this.engine.kinds.settle({ eventId: req.eventId, m, answers: null }); // its newer text was checked on its own
      return;
    }
    const facts = this.engine.facts(m); // read now, as the rule's gates and narrowing are
    for (const { r, q, signature } of req.rules) {
      const a = answers[q.subject];
      const p = a ? q.match(a) : null;
      const current = this.current(r.id, signature); // skip rules turned off, deleted or re-asked meanwhile
      // With matchAll, its other matches must still hold as the rule now reads.
      const together = !current?.spec.matchAll || questionMatch(current, facts, this.self) !== null;
      if (p !== null && current && together && this.eligible(current, facts, req.ctx) && narrowPasses(current, facts))
        this.hit(current, m, { kind: MATCH_KIND.meaning, probability: p, highlight: q.highlight ?? null }, liveAt, req.eventId);
    }
    for (const q of req.extras) {
      const a = answers[q.subject];
      if (a && isRegistered(q)) q.onAnswer?.(m, a, liveAt);
    }
    this.engine.kinds.settle({ eventId: req.eventId, m, answers });
  }

  /** Re-asks enabled subjects over past messages, in bounded turns, and processes answers as missed-message results. */
  async rejudge(messages: TextMessage[], subjects: Set<string>): Promise<JevRerunResult> {
    const runs: Promise<BatchResult>[] = [];
    const send = (due: { m: TextMessage; req: Request }[]): void => {
      const run = this.judgeAll(due, runs.at(-1));
      run.catch(() => undefined); // Handled now: it may fail turns before the caller gets it from Promise.all.
      runs.push(run);
    };
    /** Messages to ask Jev about, kept across turns so each request is full. */
    let due: { m: TextMessage; req: Request }[] = [];
    let asked = 0;
    for (let at = 0; at < messages.length; at += CATCH_UP_TURN_ROWS) {
      if (at > 0) await yieldTurn();
      if (this.ended || !this.db.open) break;
      for (const { id } of messages.slice(at, at + CATCH_UP_TURN_ROWS)) {
        const m = textMessage(this.db, id); // read in its own turn: it may have been edited since the run began
        const req = m && this.rerunRequest(m, subjects);
        if (!req) continue;
        this.asking(m, req);
        if (!Object.keys(req.questions).length) {
          send([{ m, req }]); // settled by its text: costs no request, so it doesn't count as asked
          continue;
        }
        asked++;
        due.push({ m, req });
        if (due.length < MESSAGES_PER_REQUEST) continue;
        send(due);
        due = [];
      }
    }
    if (!this.ended && this.db.open) send(due);
    const done = await Promise.all(runs);
    return {
      asked,
      failed: done.reduce((n, r) => n + r.failed.size, 0),
      costUsd: sumCosts(done.flatMap((r) => r.costs).filter((c): c is number => c !== null)),
    };
  }

  /** `m`'s request for `subjects` only; null, and settled, when none of them applies to it. */
  private rerunRequest(m: TextMessage, subjects: Set<string>): Request | null {
    const eventId = this.engine.nextEventId();
    // Its text may have gone since the run picked it.
    const all = m.content || m.linked ? this.request(eventId, m, this.evaluate(m, PAST, () => undefined), PAST, null) : null;
    const req = all && limited(all, (subject) => subjects.has(subject));
    if (!req) this.engine.kinds.settle({ eventId, m, answers: null });
    return req;
  }

  /** Coalesces catch-up until synchronous plugin activation and settings callbacks finish. */
  requestCatchUp(): void {
    this.background('rule catch-up', this.catchUp.request(true));
  }

  private background(task: string, work: Promise<unknown>): void {
    void work.then(() => taskSucceeded(task), (error: unknown) => {
      if (!this.ended && this.db.open) taskFailed(task, error);
    });
  }

  /** Rematches lookback and asks unanswered subjects after interruptions, disablement, rule edits or newly known owner identity. */
  catchUpJudgments(): Promise<void> { return this.catchUp.request(true); }

  private matchPast(recent: TextMessage[], judged: Set<string>): void {
    const due: { m: TextMessage; req: Request }[] = [];
    for (const m of recent) {
      const eventId = this.engine.nextEventId();
      const fired = new Set<string>();
      const ctx = { ...PAST, mayAct: (type: string) => fired.has(type) };
      const ask = this.evaluate(m, ctx, (r, hit) => {
        if (this.hit(r, m, hit, null, eventId)) {
          for (const a of r.spec.actions) fired.add(a.type);
        }
      });
      const req = m.content || m.linked ? this.request(eventId, m, ask, ctx, judged) : null;
      if (req) {
        this.asking(m, req);
        due.push({ m, req });
      } else this.engine.kinds.settle({ eventId, m, answers: null });
    }
    if (due.length) this.background('rule catch-up judgments', this.judgeAll(due));
  }

  /** Batches past-message judgments and processes results as missed messages, a turn after the group `before` it: a limited rule takes messages in order. All feature questions share the first request’s provider route. */
  private async judgeAll(due: { m: TextMessage; req: Request }[], before?: Promise<unknown>): Promise<BatchResult> {
    const jev = due[0]?.req.jev;
    if (!jev) return { answers: new Map(), failed: new Set(), costs: [] };
    let r: BatchResult;
    try {
      r = await this.judge.judgeMany(
        jev,
        due.map(({ m, req }) => ({ m, questions: req.questions, certain: req.certain, fresh: req.fresh, onDone: () => this.answered(m, req) })),
      );
      if (before) {
        await before.catch(() => undefined);
        await yieldTurn();
      }
    } finally {
      for (const { m, req } of due) this.answered(m, req);
    }
    if (this.ended || !this.db.open) return r;
    for (const { m, req } of due) {
      const a = r.answers.get(m.id);
      if (a) this.apply(m, a, req, null);
      else this.engine.kinds.settle({ eventId: req.eventId, m, answers: null });
    }
    return r;
  }

  /** Drops a rule's stored Jev answers (its question or meaning changed), so the lookback window is asked again. */
  forget(subject: string): void {
    this.judge.forget(subject);
  }

}
