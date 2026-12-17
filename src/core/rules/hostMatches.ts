// Host match, filter and window-trigger implementations.
import { prepareText, type PreparedText } from '@shared/patternMatch';
import type { CustomJevQuestion } from '@shared/jevQuestion';
import type { TextConfig } from '@shared/ruleKinds/host';
import type { ContentKind } from '@shared/messageContent';
import type { Platform } from '@shared/links';
import { ruleSubject } from '@shared/rules';
import { dueWindows, type TimedTrigger } from '@shared/ruleTime';
import { queryMatch, queryRequest, specMatch } from '../jev/queries';
import { customQuestion, QUERY } from '../jev/questions';
import type { MatchContext, RuleKinds } from './kinds';

function textHit(pattern: PreparedText, { m, facts }: MatchContext) {
  if (!m.content) return null;
  const raw = pattern.check(m.content);
  const result = raw.reason ? pattern.check(facts.readableText()) : raw;
  if (result.reason) return null;
  const highlight = result.alert ? Object.assign(new RegExp(pattern.re), { excerpt: result.alert }) : pattern.re;
  return { kind: 'pattern' as const, probability: null, highlight };
}

/** Registers prepared host matching and narrowing, plus scheduled-window calculation. */
export function registerHostMatches(k: RuleKinds): void {
  const meaning = (topic: string, { rule }: MatchContext): import('../jev/questions').RuleQuestion => ({
    subject: ruleSubject(rule.id),
    features: ['topicMeaning'],
    question: queryRequest(QUERY.meaning, { vars: { topic } }),
    match: (a) => queryMatch(QUERY.meaning, a),
  });
  k.match<TextConfig, PreparedText>('text', {
    prepare: prepareText,
    direct: (pattern, ctx) => pattern.intent ? null : textHit(pattern, ctx),
    question: (pattern, ctx) => {
      if (!pattern.intent) return null;
      const hit = textHit(pattern, ctx);
      return hit ? { ...meaning(pattern.intent, ctx), highlight: hit.highlight } : null;
    },
  });
  k.match<string>('meaning', { question: meaning });
  k.match<CustomJevQuestion>('jev', {
    question: (c, { rule }) => ({
      subject: ruleSubject(rule.id),
      features: ['ruleQuestions'],
      question: customQuestion(c),
      match: specMatch(c),
    }),
  });
  k.filter<ContentKind[]>('contains', { test: (c, { facts }) => !c.length || c.some((x) => facts.contents().has(x)) });
  k.filter<Platform[]>('linkPlatforms', {
    test: (c, { facts }) => !c.length || facts.links().some((l) => c.includes(l.platform)),
  });
  k.filter<string[]>('linkDomains', {
    prepare: (c) =>
      c.map((s) =>
        s
          .trim()
          .toLowerCase()
          .replace(/^www\./, ''),
      ),
    test: (c, { facts }) =>
      !c.length || facts.links().some((l) => c.some((d) => l.host === d || l.host.endsWith(`.${d}`))),
  });
  k.windows.register('timed', {
    due: (config, state) => {
      const t = config as TimedTrigger;
      return dueWindows(t, state).map((w) => ({ ...w, timing: t.kind }));
    },
    oncePerSession: (c) => (c as TimedTrigger).kind === 'appStart',
  });
}
