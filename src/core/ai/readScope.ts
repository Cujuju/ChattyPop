// Checks declared AI reads against current local-only policy at dispatch and tool boundaries.
import type { ReadScope } from '@shared/plugins';
import type { AiSettings, ProviderId } from '@shared/settings';
import type { Db } from '../db';
import type { PluginDb } from '../plugins/pluginDb';
import { LocalOnlyError, hostedMayReadSql, localOnlyChannelIds } from '../channelPolicy';
import type { DecisionProvider, DecisionRequest, DecisionResult, Question } from './decisions';
import type { ProviderRegistry } from './registry';
import { joined, untilRevoked } from './revocable';
import { ProviderUnavailableError, chosenModel, offReason, type CompletionRequest, type CompletionResult, type LlmProvider, type WebRequest } from './types';

export type { ReadScope };
/** A request's declared read scope. */
export interface Reads {
  reads: ReadScope;
}
/** Who a selection of sources is for: any hosted model (Jev included), or provider `provider`. */
export type AiReader = 'hosted' | { provider: ProviderId };

export { LocalOnlyError };

/** A request the local-AI-only policy refused unsent: an outcome its caller handles, never a failure. */
export interface Refused {
  readonly refused: string;
}

/** `request`'s result, or Refused when the policy refused it; other errors still reject. */
export async function refusable<T extends object>(request: Promise<T>): Promise<T | Refused> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof LocalOnlyError) return { refused: err.message };
    throw err;
  }
}

export const isRefused = (r: object): r is Refused => 'refused' in r;

/** Who a request goes to: whether it runs on this PC, and its name in a refusal. */
interface Recipient {
  local: boolean;
  label: string;
}

/** Jev always runs on OpenRouter or TypeSafe. */
const JEV: Recipient = { local: false, label: 'Jev' };

/** `reads` as a request gave it; throws TypeError when it is missing or malformed (a folder plugin is plain JavaScript). */
function declared(reads: unknown): ReadScope {
  if (reads === 'all' || (Array.isArray(reads) && reads.every((id) => typeof id === 'string'))) return reads as ReadScope;
  throw new TypeError("An AI request must declare what it reads: `reads`, channel ids or 'all'.");
}

/** Throws LocalOnlyError for hosted reads of local-only channels, including inherited policies and all-channel reads. Missing reads throws TypeError. */
export function assertMayRead(db: PluginDb, given: unknown, to: Recipient): void {
  const reads = declared(given);
  if (to.local) return;
  const localOnly = localOnlyChannelIds(db);
  if (reads === 'all') {
    if (localOnly.size) throw new LocalOnlyError(`Some channels are set to local AI only, so ${to.label} (hosted) may not read every channel.`);
    return;
  }
  const refused = [...new Set(reads)].filter((id) => localOnly.has(id));
  if (refused.length === 1) throw new LocalOnlyError(`This channel is set to local AI only, so ${to.label} (hosted) may not read it.`);
  if (refused.length) throw new LocalOnlyError(`${refused.length} of these channels are set to local AI only, so ${to.label} (hosted) may not read them.`);
}

/** Checks Jev requests: Jev is hosted. */
export const assertJevMayRead = (db: PluginDb, reads: unknown): void => assertMayRead(db, reads, JEV);

/** The registry members that say who a provider is. */
type ProviderFacts = Pick<ProviderRegistry, 'isLocal' | 'providers'>;

const recipient = (registry: ProviderFacts, id: ProviderId): Recipient => ({
  local: registry.isLocal(id),
  label: registry.providers().find((p) => p.id === id)?.label ?? id,
});

/** Checks a request to provider `id`. */
export const assertProviderMayRead = (db: Db, registry: ProviderFacts, id: ProviderId, reads: unknown): void =>
  assertMayRead(db, reads, recipient(registry, id));

/** Picks sources a reader may be sent (ctx.ai.sources). */
export interface AiSources {
  /** The channels among `ids` that `reader` may read, in order: every one for a local provider. */
  permitted(ids: readonly string[], reader: AiReader): string[];
  /** SQL condition: the channel id in `column` may be read by `reader` (always true for a local provider). */
  sql(column: string, reader: AiReader): string;
}

/** Source selection over the archive's current channel policy. */
export function aiSources(db: () => Db, isLocal: (id: ProviderId) => boolean): AiSources {
  const local = (reader: AiReader): boolean => reader !== 'hosted' && isLocal(reader.provider);
  return {
    permitted: (ids, reader) => {
      if (local(reader)) return [...ids];
      const localOnly = localOnlyChannelIds(db());
      return ids.filter((id) => !localOnly.has(id));
    },
    sql: (column, reader) => (local(reader) ? '1' : hostedMayReadSql(column)),
  };
}

/** A completion request a plugin makes: its declared reads, checked at dispatch. */
export type PluginCompletionRequest = CompletionRequest & Reads;

/** A provider as plugins get it: every completion declares what it reads. */
export interface PluginProvider extends Omit<LlmProvider, 'complete' | 'dispose'> {
  complete(req: PluginCompletionRequest): Promise<CompletionResult>;
}

/** Checks reads at dispatch and before each tool runs or returns; refusal aborts the completion. */
export function scopedProvider(provider: LlmProvider, check: (reads: unknown) => void): PluginProvider {
  const { planUsage, web } = provider;
  return {
    id: provider.id,
    maxInputChars: provider.maxInputChars,
    // A web call carries only the owner-approved query or URL, never archive text, so it declares no reads.
    ...(web ? { web: (req: WebRequest) => web.call(provider, req) } : {}),
    complete: async ({ reads, ...req }) => {
      check(reads);
      if (!req.tools?.length) return provider.complete(req);
      const refused = new AbortController();
      const signal = joined(refused.signal, req.signal);
      const admit = (): void => {
        try {
          check(reads);
        } catch (error) {
          refused.abort(error);
          throw error;
        }
      };
      const tools = req.tools.map((tool) => ({
        ...tool,
        run: async (args: unknown, signal: AbortSignal) => {
          admit();
          try {
            return await tool.run(args, signal);
          } finally {
            admit();
          }
        },
      }));
      return untilRevoked(signal, () => provider.complete({ ...req, signal, tools }));
    },
    listModels: () => provider.listModels(),
    ...(planUsage ? { planUsage: () => planUsage.call(provider) } : {}),
  };
}

/** Jev as plugins get it: every request declares what it reads. */
export interface PluginDecider {
  readonly model: string;
  readonly maxInputChars: number;
  decide<Q extends Record<string, Question>>(req: DecisionRequest<Q> & Reads): Promise<DecisionResult<Q>>;
}

/** Checks Jev read scope when queued and before sending, so queued requests respect policy changes. */
export function scopedDecider(jev: DecisionProvider, db: () => PluginDb): PluginDecider {
  return {
    model: jev.model,
    maxInputChars: jev.maxInputChars,
    decide: async ({ reads, ...req }) => {
      const admit = (): void => {
        assertJevMayRead(db(), reads);
        req.admit?.();
      };
      admit();
      return jev.decide({ ...req, admit });
    },
  };
}

/** `jev` with every request declaring `reads`: for work whose requests all read the same channels (a summary run). */
export function boundDecider(jev: PluginDecider, reads: ReadScope): DecisionProvider {
  return {
    model: jev.model,
    maxInputChars: jev.maxInputChars,
    decide: (req) => jev.decide({ ...req, reads }),
  };
}

/** A completion from the provider a folder plugin names (HostDeps.ai). */
// PluginApi is versioned separately from the descriptor SDK's chat contract.
type FolderRequest = Omit<CompletionRequest, 'model' | 'effort' | 'history' | 'tools' | 'maxToolCalls' | 'onEvent'>;
export type ScopedCompletion = (req: FolderRequest & Reads & { provider: ProviderId }) => Promise<{ text: string; json?: unknown }>;

/** Validates provider availability, settings and read scope before sending a folder plugin completion with the selected model and effort. */
export function scopedCompletion(db: () => Db, registry: ProviderFacts & Pick<ProviderRegistry, 'get' | 'unavailable'>, settings: () => AiSettings): ScopedCompletion {
  return async (given) => {
    const { reads, provider, history: _history, tools: _tools, maxToolCalls: _maxToolCalls, onEvent: _onEvent, ...req } = given as CompletionRequest & Reads & { provider: ProviderId };
    declared(reads);
    const s = settings();
    const choice = s.providers[provider];
    const why = registry.unavailable(provider) ?? offReason(provider, s);
    if (why) throw new ProviderUnavailableError(why);
    assertProviderMayRead(db(), registry, provider, reads);
    const r = await registry.get(provider, s).complete({ ...req, ...chosenModel(choice!) });
    return { text: r.text, json: r.json };
  };
}
