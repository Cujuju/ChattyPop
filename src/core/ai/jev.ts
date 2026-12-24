// Host jev.
import { sleep } from '@shared/async';
import { errorMessage } from '@shared/errors';
import { JEV_MODEL, type OpenRouterKeyEntry } from '@shared/openrouter';
import { MS_PER_S } from '@shared/units';
import { LIVE_WINDOW_MS } from '../arrival';
import { DecisionError, type DecisionFailure, type DecisionProvider, type DecisionRequest, type DecisionResult, type Question } from './decisions';
import { OPENROUTER_API } from '@shared/openrouter';
import { OPENROUTER_APP_HEADERS, openRouterErrorText, type OpenRouterError } from './openRouterKeys';

/** OpenRouter's System One surface: TypeSafe's request/response shapes, billed to the OpenRouter key. */
const OPENROUTER_ENDPOINT = `${OPENROUTER_API}/systemone`;
/** TypeSafe's own System One endpoint (docs.typesafe.ai/api), billed to the TypeSafe account. */
const TYPESAFE_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
/** TypeSafe's versioned id for a release OpenRouter names without the patch number, e.g. jev-1.13.0 (docs.typesafe.ai/models). */
const typeSafeWireModel = (release: string): string => `${release}.0`;
const TOKENS_PER_MILLION = 1_000_000;
/** TypeSafe's published input price, $0.042 per million tokens; output is free. TypeSafe reports tokens, not cost. */
const TYPESAFE_USD_PER_INPUT_TOKEN = 0.042 / TOKENS_PER_MILLION;
/** TypeSafe answers an unknown key with 401 and a missing one with 403. */
const TYPESAFE_REJECTED = new Set([401, 403]);
/** jev-1.13 context window. */
const CONTEXT_TOKENS = 32_000;
/** Conservative for emoji, code and non-English text, which tokenize worse than prose. */
const CHARS_PER_TOKEN_LOW = 2;
/** Documented latency is 70–500 ms; this only bounds a hung request. */
const REQUEST_TIMEOUT_MS = 15_000;
/** TypeSafe asks clients to back off on 429 (rate limit) and 529 (overloaded). */
const BUSY_STATUSES = new Set([429, 529]);
/** Rejected key and no credit. A spent budget is a 403 naming its limit; any other 403 may be a content filter. */
const ACCOUNT_STATUSES = new Set([401, 402]);
const REQUEST_TIMEOUT_STATUS = 408;
const SERVER_ERROR_STATUS = 500;
/** Three tries keep a delayed live alert within its live window, even when each times out. */
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 1000;
/** No try starts later than this after the first: its answer would come too late to notify, and the wait holds a slot. */
const LAST_TRY_MS = LIVE_WINDOW_MS - REQUEST_TIMEOUT_MS;
/** Keeps 429s rare. Requests past the cap wait, and interactive ones go first. */
export const JEV_MAX_IN_FLIGHT = 4;

/** Jev rejects a whole request over one lone surrogate (half an emoji), so any that slips past cutText becomes U+FFFD. */
const wellFormed = (_key: string, v: unknown): unknown => (typeof v === 'string' ? v.toWellFormed() : v);

export interface SystemOneResponse {
  answers?: Record<string, unknown>;
  usage?: { cost?: number; input_tokens?: number; output_tokens?: number };
  error?: OpenRouterError | string;
  detail?: unknown;
}

export interface JevTokens {
  input: number;
  output: number;
}
/** One answered request: questions asked, price and tokens (null when the service didn't report them). */
export type JevSpent = (questions: number, usd: number | null, tokens: JevTokens | null) => void;

/** Where a Jev request goes and who pays: an OpenRouter key that lists Jev, or a TypeSafe key. */
export interface JevRoute {
  /** Who pays, as Settings shows it. */
  label: string;
  endpoint: string;
  /** This endpoint's id for a release (JEV_MODEL's form). */
  wireModel(release: string): string;
  headers: Record<string, string>;
  /** Error text from a failed response. */
  errorText(json: SystemOneResponse, status: number): string;
  /** USD for an answered request: the reported cost, else one computed from tokens; null when neither is known. */
  cost(usage: SystemOneResponse['usage']): number | null;
}

export function openRouterJevRoute(k: OpenRouterKeyEntry): JevRoute {
  return {
    label: k.label,
    endpoint: OPENROUTER_ENDPOINT,
    wireModel: (release) => release,
    headers: { authorization: `Bearer ${k.key}`, ...OPENROUTER_APP_HEADERS },
    errorText: (json, status) =>
      typeof json.error === 'string' ? json.error : json.error || !json.detail ? openRouterErrorText(json.error, status, k.label) : JSON.stringify(json.detail),
    cost: (u) => (typeof u?.cost === 'number' ? u.cost : null),
  };
}

export function typeSafeJevRoute(key: string): JevRoute {
  return {
    label: 'TypeSafe',
    endpoint: TYPESAFE_ENDPOINT,
    wireModel: typeSafeWireModel,
    headers: { authorization: `Bearer ${key}` },
    errorText: (json, status) => {
      if (TYPESAFE_REJECTED.has(status)) return 'TypeSafe rejected the key. Check it in Settings → Jev.';
      const d = json.detail as { message?: unknown } | undefined;
      return `TypeSafe: ${typeof d?.message === 'string' ? d.message : d ? JSON.stringify(d) : `HTTP ${status}`}`;
    },
    cost: (u) => (typeof u?.cost === 'number' ? u.cost : typeof u?.input_tokens === 'number' ? u.input_tokens * TYPESAFE_USD_PER_INPUT_TOKEN : null),
  };
}

function failureOf(json: SystemOneResponse, status: number): DecisionFailure {
  if (BUSY_STATUSES.has(status)) return 'busy';
  if (status >= SERVER_ERROR_STATUS || status === REQUEST_TIMEOUT_STATUS) return 'down';
  const limited = typeof json.error === 'object' && json.error.metadata?.limit_source !== undefined;
  return limited || ACCOUNT_STATUSES.has(status) ? 'account' : 'content';
}

/** Retry-After in seconds, as both services send it; null when absent or a date. */
function retryAfterMs(res: Response): number | null {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * MS_PER_S : null;
}

const isProb = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;

/** A probability map: a plain object whose every key passes `isKey` and every value is a probability. */
const isProbabilities = (v: unknown, isKey: (k: string) => boolean): boolean =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.entries(v).every(([k, p]) => isKey(k) && isProb(p));

/** Drops malformed answers, so callers can rely on "present = well-formed, absent = no judgment". */
function isAnswerTo(q: Question, a: unknown): boolean {
  if (typeof a !== 'object' || a === null) return false;
  const r = a as Record<string, unknown>;
  if (r['type'] !== q.type) return false;
  switch (q.type) {
    case 'noul':
      return isProb(r['noul']);
    case 'choice': {
      const isOption = (k: unknown): boolean => typeof k === 'string' && Object.hasOwn(q.criteria, k);
      return isOption(r['choice']) && isProb(r['confidence']) && isProbabilities(r['probabilities'], isOption);
    }
    case 'score': {
      // Levels are 0 to one less than the question's level count; the score may fall between two.
      const top = q.criteria.length - 1;
      const isLevel = (k: string): boolean => /^\d+$/.test(k) && Number(k) <= top;
      const s = r['score'];
      return typeof s === 'number' && s >= 0 && s <= top && isProb(r['confidence']) && isProbabilities(r['probabilities'], isLevel);
    }
  }
}

/** Shares Jev across routes with a global in-flight cap. Release-based model names preserve judgments and thresholds across routes. */
export class JevProvider {
  readonly model = JEV_MODEL;
  /** @param spent every answered request: its question count, price and tokens (each null when unknown). */
  constructor(private readonly spent: JevSpent) {}

  readonly maxInputChars = CONTEXT_TOKENS * CHARS_PER_TOKEN_LOW;
  private inFlight = 0;
  /** Requests waiting for a slot, each list oldest first. */
  private readonly waitingInteractive: (() => void)[] = [];
  private readonly waiting: (() => void)[] = [];
  /** Most recent failure, for Settings; cleared by the next success. */
  lastError: { message: string; at: number } | null = null;
  /** The last request to finish found Jev down: until one is answered, each request nobody waits for gets one try. */
  private down = false;

  /** A decision provider sending every request over `route`. */
  via(route: JevRoute): DecisionProvider {
    return { model: this.model, maxInputChars: this.maxInputChars, decide: (req) => this.decide(route, req) };
  }

  private async decide<Q extends Record<string, Question>>(route: JevRoute, req: DecisionRequest<Q>): Promise<DecisionResult<Q>> {
    await this.acquire(req.interactive ?? false);
    try {
      // Cancelled while it waited for a slot (its plugin turned off): never sent, never paid for.
      req.signal?.throwIfAborted();
      const { result, tokens } = await this.post(route, req);
      this.lastError = null;
      this.down = false;
      this.spent(Object.keys(req.questions).length, result.costUsd, tokens);
      return result;
    } catch (err) {
      // A cancel or a refusal by the read scope is not Jev failing.
      if (err instanceof DecisionError) {
        this.lastError = { message: errorMessage(err), at: Date.now() };
        this.down = err.failure === 'down';
      }
      throw err;
    } finally {
      this.release();
    }
  }

  private async post<Q extends Record<string, Question>>(route: JevRoute, req: DecisionRequest<Q>): Promise<{ result: DecisionResult<Q>; tokens: JevTokens | null }> {
    const body = JSON.stringify({ model: route.wireModel(req.release ?? JEV_MODEL), state: req.state, questions: req.questions }, wellFormed);
    const lastTryAt = Date.now() + LAST_TRY_MS;
    for (let attempt = 1; ; attempt++) {
      req.admit?.();
      let json: SystemOneResponse;
      try {
        json = await this.send(route, body, req.signal);
      } catch (err) {
        const wait = err instanceof DecisionError ? this.retryWait(err, attempt, req.interactive ?? false) : null;
        if (wait === null || Date.now() + wait > lastTryAt) throw err;
        await sleep(wait, req.signal);
        continue;
      }
      const answers: Record<string, unknown> = {};
      for (const [id, q] of Object.entries(req.questions)) if (isAnswerTo(q, json.answers?.[id])) answers[id] = json.answers![id];
      const u = json.usage;
      return {
        result: { answers: answers as DecisionResult<Q>['answers'], costUsd: route.cost(u) },
        tokens: typeof u?.input_tokens === 'number' && typeof u.output_tokens === 'number' ? { input: u.input_tokens, output: u.output_tokens } : null,
      };
    }
  }

  /** How long to wait before asking again; null when asking again can't help. */
  private retryWait(err: DecisionError, attempt: number, interactive: boolean): number | null {
    const mayPass = err.failure === 'busy' || (err.failure === 'down' && (interactive || !this.down));
    if (!mayPass || attempt === MAX_ATTEMPTS) return null;
    return err.retryAfterMs ?? RETRY_BASE_MS * 2 ** (attempt - 1);
  }

  /** Sends one request. Throws DecisionError when Jev fails it, or the cancel's own reason. */
  private async send(route: JevRoute, body: string, cancel: AbortSignal | undefined): Promise<SystemOneResponse> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    let res: Response;
    let json: SystemOneResponse;
    try {
      res = await fetch(route.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...route.headers },
        signal,
        body,
      });
      // An unreadable body reads as no answers. One cut off (a dropped connection, a cancel, the timeout) is a failure.
      json = (await res.json().catch((err: unknown) => {
        if (err instanceof SyntaxError) return {};
        throw err;
      })) as SystemOneResponse;
    } catch (err) {
      cancel?.throwIfAborted();
      throw new DecisionError(errorMessage(err), 'down', null, { cause: err });
    }
    if (!res.ok || json.error) throw new DecisionError(`Jev: ${route.errorText(json, res.status)}`, failureOf(json, res.status), retryAfterMs(res));
    return json;
  }

  private async acquire(interactive: boolean): Promise<void> {
    if (this.inFlight < JEV_MAX_IN_FLIGHT) {
      this.inFlight++;
      return;
    }
    await new Promise<void>((r) => (interactive ? this.waitingInteractive : this.waiting).push(r));
  }

  /** Hands the slot straight to the next waiter, so the count never drops below the cap while work is queued. */
  private release(): void {
    const next = this.waitingInteractive.shift() ?? this.waiting.shift();
    if (next) next();
    else this.inFlight--;
  }
}
