import type { Weights } from '@core/conversations/chooser';
import { FEATURES } from '@core/conversations/features';
import { saveChooser } from '@core/conversations/fit';
import { LINKER_VERSION } from '@core/conversations/job';
import type { Db } from '@core/db';

// The weights from 5cb2864f that the expected links and confidences were built around.
const byFeature = {
  distance: -0.58,
  delay: 0.07,
  sameAuthor: -2.18,
  mentionsAuthor: 0.21,
  mentionedBy: 2.7,
  latestByAuthor: -0.08,
  answeredAuthor: 1.93,
  followsAuthor: 0.38,
  question: 0.33,
  sharedWords: 1.08,
  authorSpokeSince: -1.56,
  immediatePrevious: 0.08,
  reciprocalDistance: 0.1,
  relativeDelay: -0.05,
  interveningPause: -0.1,
  pairAdjacentTurns: 0.1,
  pairReplyTurns: 0.2,
  firstAfterOwn: 0.2,
  burstStart: -0.1,
  burstEnd: 0.1,
  candidateReplyCount: 0.08,
  answeredByAuthor: -0.15,
  sharedAuthorReplyTarget: 0.3,
  candidateLength: 0.02,
  candidateHasMedia: 0.05,
  candidateReaction: -0.15,
  briefRecency: 0.08,
  briefQuestion: 0.08,
  sharedInflections: 0.25,
  sharedWordShare: 0.1,
  sharedWordGrams: 0.05,
  sharedHosts: 0,
  sameReplyTreeAsOwn: 0,
  latestInOwnReplyTree: 0,
  treeSize: 0,
  authorRepliedToCandidateAuthor: 0,
  candidateAuthorMentionedAuthor: 0,
  authorMentionedCandidateAuthor: 0,
  sharedWordsRecency: 0,
  unansweredAuthorReply: 0,
  questionUnanswered: 0,
  interruptedSelfContinuation: 0,
  mentionsAuthorByName: 0,
  mentionedByName: 0,
  isTopLexicalMatch: 0,
  lexicalGapOverSecond: 0,
  sharedWordGramsDistance: 0,
  sharedInflectionsDistance: 0,
  nearbyTurns: 0,
  recentTurns: 0,
} satisfies Record<(typeof FEATURES)[number], number>;

export const FIXTURE_WEIGHTS: Weights = FEATURES.map((name) => byFeature[name]);

// These archives have fewer replies than the minimum needed to refit.
export const saveFixtureChooser = (db: Db): void =>
  saveChooser(db, { weights: [...FIXTURE_WEIGHTS], replies: 0, linkerVersion: LINKER_VERSION });
