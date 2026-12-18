# ChattyPop

Electron + SolidJS desktop app: Discord archive, AI summaries, topic alerts, media-link feed, plugins.
Design and decisions: `docs/research.md` (read §0 Decisions and §10 UI architecture first).

## Architecture laws
1. **Redesign touches only the view layer.** Stores own data; panels (`src/renderer/src/panels/<id>/`) read stores only, never IPC; layout is data (`src/renderer/src/layout/`).
2. **No style literals outside `src/renderer/src/theme/`.** Colors, sizes, fonts, radii, shadows and durations are `--cp-*` tokens. Panels use CSS Modules. The theme owns how things look; a plugin's CSS modules hold structure only (layout and box geometry), and its look comes from the theme's look vocabulary (`look` in `@plugin-sdk/renderer`). `docs/plugin-architecture.md` §14 lists both property sets; a test enforces them.
3. **Discord access** goes only through the embedded client's session (`ses.fetch`, captured headers). Gateway traffic is observed passively through CDP; member enrichment uses received identity facts. Never Node `fetch` to discord.com, gateway socket discovery/injection, or a second gateway connection.
4. **AI providers** sit behind one `LlmProvider` interface. Claude = Agent SDK → user's Claude Code; ChatGPT = `codex app-server`; Ollama/OpenRouter = OpenAI-compatible HTTP. Never read or store the CLIs' sign-in credentials. An API key the owner enters is kept as the other host keys are (OS-encrypted in main, in core memory, never sent to a window) and reaches the CLI only through its process environment. An account linked in ChattyPop is the CLI's own sign-in, kept by the CLI in a folder of its plugin's data folder; ChattyPop never reads those files.
5. Host tests use the rule probe, the read probe and fixture descriptors, never a real plugin.

## Required task guides

Read all matching guides before starting. Skip the rest.

| Task | Guide |
| --- | --- |
| Dev, server/client mode, builds, packaging, typechecks or tests | [Commands](docs/agents/commands.md) |
| Plugin development, checks, tests, PRs or releases | [Plugins](docs/agents/plugins.md) |
| Shutdown, restart, CDP or app profile | [Live app](docs/agents/live-app.md) |

## Live app safeguards
The Discord login lives in the embedded session and is flushed to disk only on a graceful quit. A hard kill loses it.
- Other sessions may be using the running app. Ask them before restarting it.
- **Never** `Stop-Process`, `taskkill /F`, kill the `pnpm dev` terminal, or run `window.close()`/`app.quit()` via CDP. Never use `kill -9`.

## Commits and pull requests
- Commit your finished changes promptly, in small commits; don't leave work uncommitted.
- The commit type is the version bump (`appVersion.ts`): `feat` raises the minor number, every other type the patch. Nothing to edit by hand.
- Other agents share this checkout: stage only your exact paths, and coordinate with them before committing, reverting or reformatting files they are editing.
- Open a PR against `main` with `Fixes #<n>` for issues it closes. Merge only on request.
- Run `pnpm plugin:release-changed` with `--stamp` before opening or merging **every plugin-repo PR**.

## Task tracking
- Tracker: **GitHub Issues** on this repo.
- Buckets: `area/ingest`, `area/storage`, `area/ai`, `area/ui`, `area/plugins`, `area/infra`.
- Kinds: `kind/spike`, `kind/feature`, `kind/bug`, `kind/chore`. Priority: `p1`, `p2`, `p3`.
- Arcs: `arc/<slug>` created on demand; never delete an arc label.
- Filters: active = `is:open label:p1,p2`; spikes = `is:open label:kind/spike`.
