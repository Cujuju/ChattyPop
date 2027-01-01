// A provider driven through the owner's signed-in CLI (Claude Code, Codex): available while the CLI is on PATH.
import { errorMessage } from '@shared/errors';
import { sessionModels } from './modelCache';
import { resolveCliAsync } from './asyncCli';
import type { AccountLinkIo, LlmProvider, ModelOption, ProviderAccount, ProviderChoice, ProviderImpl, ProviderReport } from './types';

/** A CLI ChattyPop drives: its command, its npm package (to follow a Windows shim) and its display name. */
export interface CliSpec {
  bin: string;
  npm: string;
  name: string;
}

/** How a CLI provider reads and checks the owner's API key. */
export interface CliKeyAuth {
  /** The stored key now; null = the CLI's own sign-in pays. */
  apiKey(): string | null;
  /** Rejects a key the vendor doesn't accept. */
  check(key: string): Promise<void>;
}

/** Every reader of `raw`'s models (Settings, plugins) shares one listing: it starts the CLI. `payer` names who pays and where requests go; a change lists again. */
function sharedModels(raw: LlmProvider, payer: () => string | null) {
  const fresh = () => sessionModels(() => raw.listModels());
  let kept = fresh();
  let keptFor = payer();
  const models = (refresh: boolean): Promise<ModelOption[]> => {
    const now = payer();
    if (now !== keptFor) {
      keptFor = now;
      kept = fresh();
    }
    return kept(refresh);
  };
  const provider: LlmProvider = {
    id: raw.id,
    get maxInputChars() { return raw.maxInputChars; },
    complete: (req) => raw.complete(req),
    ...(raw.web ? { web: (req) => raw.web!(req) } : {}),
    ...(raw.planUsage ? { planUsage: () => raw.planUsage!() } : {}),
    listModels: () => models(false),
    dispose: () => raw.dispose?.(),
  };
  return { provider, models, forget: () => { kept = fresh(); } };
}

/** Registers a CLI provider, retaining its model list until refresh or a change of payment key. */
export function signedInCli(cli: CliSpec, provider: LlmProvider, auth?: CliKeyAuth): ProviderImpl & {
  create(choice: ProviderChoice): LlmProvider;
  status(choice: ProviderChoice, refresh: boolean): Promise<ProviderReport>;
} {
  const shared = sharedModels(provider, () => auth?.apiKey() ?? null);
  return {
    create: () => shared.provider,
    ...(auth ? { checkApiKey: auth.check } : {}),
    status: async (_choice, refresh): Promise<ProviderReport> => {
      if (!await resolveCliAsync(cli.bin, cli.npm, refresh)) return { available: false, detail: `${cli.name} not found on PATH`, models: null };
      const key = auth?.apiKey() ?? null;
      try {
        return { available: true, detail: key ? 'Uses your API key' : `Uses your ${cli.name} sign-in`, models: await shared.models(refresh) };
      } catch (err) {
        return { available: true, detail: `Installed, but listing models failed: ${errorMessage(err)}`, models: null };
      }
    },
  };
}

/** A CLI-driven provider's account adapters. */
export interface CliAccountsSpec {
  cli: CliSpec;
  provider(account: ProviderAccount): LlmProvider;
  checkApiKey(key: string): Promise<void>;
  signedIn(account: ProviderAccount): Promise<{ signedIn: boolean; who: string | null }>;
  linkAccount(account: ProviderAccount, io: AccountLinkIo): Promise<void>;
  signOut(account: ProviderAccount): Promise<void>;
}

/** Retains one provider and model cache per account; removal and unload dispose retained instances. */
export function cliAccounts(spec: CliAccountsSpec): ProviderImpl {
  /** `identity`: the sign-in last reported; null until then. */
  interface Held extends ReturnType<typeof sharedModels> { identity: string | null; }
  const held = new Map<string, Held>();
  const get = (account: ProviderAccount): Held => {
    let h = held.get(account.id);
    if (!h) {
      h = { ...sharedModels(spec.provider(account), () => JSON.stringify([account.apiKey(), account.proxy?.() ?? null])), identity: null };
      held.set(account.id, h);
    }
    return h;
  };
  return {
    create: (_choice, account) => get(account).provider,
    checkApiKey: spec.checkApiKey,
    linkAccount: async (account, io) => { await spec.linkAccount(account, io); const h = held.get(account.id); if (h) { h.identity = null; h.forget(); } },
    removeAccount: async (account) => {
      held.get(account.id)?.provider.dispose?.();
      held.delete(account.id);
      if (account.auth === 'signIn') await spec.signOut(account);
    },
    dispose: () => { for (const h of held.values()) h.provider.dispose?.(); held.clear(); },
    status: async (_choice, refresh, account) => {
      if (!await resolveCliAsync(spec.cli.bin, spec.cli.npm, refresh)) return { available: false, detail: `${spec.cli.name} not found on PATH`, models: null };
      const h = get(account);
      let detail = `Uses your ${spec.cli.name} sign-in`;
      let available = true;
      let signedIn: boolean | undefined;
      if (account.auth === 'apiKey') {
        const key = account.apiKey();
        available = key !== null;
        detail = key ? 'Uses your API key' : 'Add an API key to use this account';
      } else if (account.auth === 'signIn') {
        const status = await spec.signedIn(account);
        signedIn = status.signedIn;
        available = signedIn;
        const identity = JSON.stringify([signedIn, status.who]);
        if (h.identity !== null && identity !== h.identity) h.forget();
        h.identity = identity;
        detail = signedIn ? (status.who ? `Signed in as ${status.who}` : 'Signed in') : 'Not signed in';
      }
      const authReport = signedIn === undefined ? {} : { signedIn };
      if (!available) return { available, detail, models: null, ...authReport };
      try { return { available, detail, models: await h.models(refresh), ...authReport }; }
      catch (err) { return { available, detail: `${detail}. Listing models failed: ${errorMessage(err)}`, models: null, ...authReport }; }
    },
  };
}
