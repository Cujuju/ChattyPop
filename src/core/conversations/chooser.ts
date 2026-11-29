// Ranks a message's candidate parents: a softmax over linear scores, fitted to the archive's own Discord replies.
import { candidateFeatures, FEATURE_COUNT, FEATURES, type ChooserCandidate, type ChooserMessage } from './features';

export type Weights = readonly number[];

/** The archive's earlier fit plus conservative priors for the new features. */
const DEFAULT_BY_FEATURE = {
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
export const DEFAULT_WEIGHTS: Weights = FEATURES.map((name) => DEFAULT_BY_FEATURE[name]);

export interface Choice {
  /** Index into the candidates. */
  index: number;
  /** The chooser's probability that it is the parent, given that one of the candidates is. */
  probability: number;
}

/** Fills `p` with the softmax over `count` rows of `rows`; a row holds one value per weight. */
function softmax(rows: Float64Array, count: number, w: Weights, p: Float64Array): void {
  const width = w.length;
  let max = -Infinity;
  for (let j = 0; j < count; j++) {
    const row = j * width;
    let s = 0;
    for (let k = 0; k < width; k++) s += w[k]! * rows[row + k]!;
    p[j] = s;
    if (s > max) max = s;
  }
  let sum = 0;
  for (let j = 0; j < count; j++) sum += p[j] = Math.exp(p[j]! - max);
  for (let j = 0; j < count; j++) p[j]! /= sum;
}

/** Each candidate's probability of being the parent of `m`, given one of them is (same order as `candidates`). */
export function probabilities(
  m: ChooserMessage, candidates: readonly ChooserCandidate[], w: Weights,
  rows: Float64Array = new Float64Array(candidates.length * FEATURE_COUNT),
): Float64Array {
  const count = candidates.length;
  candidateFeatures(m, candidates, rows);
  const p = new Float64Array(count);
  softmax(rows, count, w, p);
  return p;
}

/** The index of the largest value (the first on a tie). */
export const argmax = (xs: ArrayLike<number>): number => {
  let best = 0;
  for (let j = 1; j < xs.length; j++) if (xs[j]! > xs[best]!) best = j;
  return best;
};

/** The most probable parent of `m` among `candidates` (oldest first, at least one). */
export function choose(m: ChooserMessage, candidates: readonly ChooserCandidate[], w: Weights): Choice {
  const p = probabilities(m, candidates, w);
  const best = argmax(p);
  return { index: best, probability: p[best]! };
}

/** One training example: its candidates' rows (one value per weight) and which is the parent. */
export interface FitSample { rows: Float64Array; count: number; label: number }

export function fitSample(m: ChooserMessage, candidates: readonly ChooserCandidate[], parentIndex: number): FitSample {
  const rows = new Float64Array(candidates.length * FEATURE_COUNT);
  candidateFeatures(m, candidates, rows);
  return { rows, count: candidates.length, label: parentIndex };
}

/** Shrink overlapping features toward their priors; a feature that never varies keeps its prior weight. */
export const PRIOR_STRENGTH = 2;
/** Newton steps; the fit usually settles in under ten. */
export const FIT_STEPS_MAX = 50;
/** Stop when a step improves the average loss by less than this. */
export const FIT_TOLERANCE = 1e-9;
/** Halvings of a step that would raise the loss before giving up. */
const LINE_SEARCH_MAX = 30;

/** Maximum a-posteriori fit (log-loss plus a Gaussian prior around `prior`), by Newton's method with a backtracking line search. Rows hold `prior.length` values. */
export function fitWeights(samples: readonly FitSample[], prior: Weights = DEFAULT_WEIGHTS): number[] {
  let w = [...prior];
  let current = loss(samples, w, prior);
  for (let step = 0; step < FIT_STEPS_MAX && samples.length; step++) {
    const { gradient, hessian } = derivatives(samples, w, prior);
    const delta = solveSpd(hessian, gradient);
    let scale = 1;
    let next = w;
    let nextLoss = Infinity;
    for (let tries = 0; tries < LINE_SEARCH_MAX; tries++, scale /= 2) {
      next = w.map((v, k) => v - scale * delta[k]!);
      nextLoss = loss(samples, next, prior);
      if (nextLoss <= current) break;
    }
    if (!(nextLoss <= current)) break;
    const gain = (current - nextLoss) / samples.length;
    w = next;
    current = nextLoss;
    if (gain < FIT_TOLERANCE) break;
  }
  return w;
}

function loss(samples: readonly FitSample[], w: Weights, prior: Weights): number {
  let total = 0;
  const p = new Float64Array(maxCount(samples));
  for (const s of samples) {
    softmax(s.rows, s.count, w, p);
    total -= Math.log(Math.max(p[s.label]!, Number.MIN_VALUE));
  }
  for (let k = 0; k < w.length; k++) total += (PRIOR_STRENGTH / 2) * (w[k]! - prior[k]!) ** 2;
  return total;
}

function derivatives(samples: readonly FitSample[], w: Weights, prior: Weights): { gradient: number[]; hessian: Float64Array[] } {
  const gradient = w.map((v, k) => PRIOR_STRENGTH * (v - prior[k]!));
  const hessian = gradient.map((_, i) => {
    const row = new Float64Array(i + 1);
    row[i] = PRIOR_STRENGTH;
    return row;
  });
  const p = new Float64Array(maxCount(samples));
  const width = w.length;
  const mean = new Float64Array(width);
  const active = new Int32Array(width);
  for (const s of samples) {
    softmax(s.rows, s.count, w, p);
    mean.fill(0);
    for (let j = 0; j < s.count; j++) {
      const row = j * width;
      const probability = p[j]!;
      let activeCount = 0;
      for (let a = 0; a < width; a++) {
        const xa = s.rows[row + a]!;
        if (!xa) continue;
        active[activeCount++] = a;
        const weighted = probability * xa;
        mean[a]! += weighted;
        // Cholesky needs only the lower triangle. Zero-valued features contribute nothing.
        const covariance = hessian[a]!;
        for (let k = 0; k < activeCount; k++) {
          const b = active[k]!;
          covariance[b]! += weighted * s.rows[row + b]!;
        }
      }
    }
    const label = s.label * width;
    for (let a = 0; a < width; a++) {
      const average = mean[a]!;
      gradient[a]! += average - s.rows[label + a]!;
      if (!average) continue;
      const covariance = hessian[a]!;
      for (let b = 0; b <= a; b++) covariance[b]! -= average * mean[b]!;
    }
  }
  return { gradient, hessian };
}

const maxCount = (samples: readonly FitSample[]): number => samples.reduce((n, s) => Math.max(n, s.count), 1);

/** Solves A x = b for a symmetric positive-definite A (the prior keeps the Hessian so), by Cholesky. */
function solveSpd(a: readonly Float64Array[], b: readonly number[]): number[] {
  const n = b.length;
  const l = a.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = a[i]![j]!;
      for (let k = 0; k < j; k++) s -= l[i]![k]! * l[j]![k]!;
      l[i]![j] = i === j ? Math.sqrt(Math.max(s, Number.MIN_VALUE)) : s / l[j]![j]!;
    }
  }
  const y = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= l[i]![k]! * y[k]!;
    y[i] = s / l[i]![i]!;
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < n; k++) s -= l[k]![i]! * x[k]!;
    x[i] = s / l[i]![i]!;
  }
  return x;
}
