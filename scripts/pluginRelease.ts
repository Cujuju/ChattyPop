// Publishes a plugin version through injectable git and gh calls. Resumes tags, releases, assets, and marketplace listings; replaces only failed uploads’ empty placeholders.
// The index is the asset of the MARKETPLACE_INDEX_TAG release, so publishing never commits to the repo's branches.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { create, extract } from 'tar';
import { INSTALLED_MANIFEST_FILE, compareVersions, parseInstalledManifest, type InstalledManifest } from '../src/shared/installedPlugins';
import { MARKETPLACE_FORMAT, MARKETPLACE_INDEX_FILE, MARKETPLACE_INDEX_TAG, parseMarketplaceIndex, type MarketplaceRelease } from '../src/shared/marketplace';
import { releaseTag } from './pluginReleaseState';

/** Runs `gh` with `args` (and `input` on stdin). */
export type Gh = (args: readonly string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;

export const runGh: Gh = (args, input) =>
  new Promise((done, fail) => {
    const child = spawn('gh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b: Buffer) => (stdout += b));
    child.stderr.on('data', (b: Buffer) => (stderr += b));
    child.on('error', fail);
    child.on('close', (code) => done({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input ?? '');
  });

/** Runs `git` with `args` in `dir`. */
export type Git = (dir: string, args: readonly string[]) => { code: number; stdout: string; stderr: string };

export const runGit: Git = (dir, args) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.error) throw r.error;
  return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
};

const NOT_FOUND = /HTTP 404/;
/** `gh release view`'s answer for a tag with no release, draft or published. */
const NO_RELEASE = /release not found/i;

const failed = (what: string, r: { code: number; stderr: string }): Error => new Error(`${what} failed: ${r.stderr.trim() || `exit ${r.code}`}`);

/** `gh api` output; null on 404 only when `missingOk`. Any other failure throws. */
async function ghApi(gh: Gh, args: readonly string[], missingOk: boolean): Promise<string | null> {
  const r = await gh(['api', ...args]);
  if (r.code === 0) return r.stdout;
  if (missingOk && NOT_FOUND.test(r.stderr)) return null;
  throw failed(`gh api ${args.join(' ')}`, r);
}

/** gh with `args`, throwing its error. */
async function ghRun(gh: Gh, args: readonly string[]): Promise<void> {
  const r = await gh(args);
  if (r.code !== 0) throw failed(`gh ${args[0]} ${args[1]}`, r);
}

/** Adds a unique release newest-first. Name and description follow the newest release; other marketplace fields remain unchanged. */
export function withRelease(raw: unknown, manifest: Pick<InstalledManifest, 'id' | 'name' | 'description'>, release: MarketplaceRelease): Record<string, unknown> {
  const index = structuredClone((raw ?? { format: MARKETPLACE_FORMAT, plugins: [] }) as Record<string, unknown>);
  const parsed = parseMarketplaceIndex(index);
  const plugins = index['plugins'] as Record<string, unknown>[];
  const at = parsed.plugins.findIndex((p) => p.id === manifest.id);
  if (at < 0) {
    plugins.push({ id: manifest.id, name: manifest.name, description: manifest.description, releases: [release] });
    return index;
  }
  if (parsed.plugins[at]!.releases.some((r) => r.version === release.version)) throw new Error(`${MARKETPLACE_INDEX_FILE} already lists ${manifest.id} ${release.version}.`);
  const entry = plugins[at]!;
  const releases = [...(entry['releases'] as MarketplaceRelease[]), release].sort((a, b) => compareVersions(b.version, a.version));
  entry['releases'] = releases;
  if (releases[0] === release) Object.assign(entry, { name: manifest.name, description: manifest.description });
  return index;
}

const sha256Of = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Packs directory contents at the archive root and returns SHA-256. */
export async function pack(dir: string, file: string): Promise<string> {
  // strict: tar 8 only warns on a missing input; fail as tar 7 did.
  await create({ gzip: true, portable: true, strict: true, cwd: dir, file }, readdirSync(dir).sort());
  return sha256Of(file);
}

/** The plugin.json inside a release asset. */
async function assetManifest(file: string, dir: string): Promise<InstalledManifest> {
  mkdirSync(dir, { recursive: true });
  await extract({ file, cwd: dir }, [INSTALLED_MANIFEST_FILE]);
  return parseInstalledManifest(JSON.parse(readFileSync(join(dir, INSTALLED_MANIFEST_FILE), 'utf8')));
}

export const assetName = (id: string, version: string): string => `${id}-${version}.tar.gz`;

/** Built archive, manifest, and provenance notes. */
export interface BuiltAsset {
  file: string;
  manifest: InstalledManifest;
  notes: string;
}

export interface EnsureOptions {
  repo: string;
  id: string;
  version: string;
  /** The commit the release's tag is (or must be) at. */
  target: string;
  /** Builds the asset from `target` into `workDir`; called only when the release lacks it. */
  buildAsset: (workDir: string) => Promise<BuiltAsset>;
  /** An empty folder for the build and the downloaded asset. */
  workDir: string;
  /** Where the release is listed. */
  index: IndexStore;
  gh?: Gh;
  log?: (line: string) => void;
}

interface ReleaseView {
  isDraft: boolean;
  targetCommitish: string;
  /** `state` is `uploaded` once complete; a failed upload leaves a `starter` placeholder without content. */
  assets: { name: string; state: string }[];
}

const UPLOADED = 'uploaded';

/** Resolves a tag’s commit, peeling annotated tags; returns null if absent. */
async function tagCommit(gh: Gh, repo: string, tag: string): Promise<string | null> {
  const ref = await ghApi(gh, [`repos/${repo}/git/ref/tags/${tag}`], true);
  if (ref === null) return null;
  let { object } = JSON.parse(ref) as { object: { type: string; sha: string } };
  if (object.type === 'tag') object = (JSON.parse((await ghApi(gh, [`repos/${repo}/git/tags/${object.sha}`], false))!) as { object: typeof object }).object;
  if (object.type !== 'commit') throw new Error(`Tag ${tag} on ${repo} points at a ${object.type}, not a commit.`);
  return object.sha;
}

/** The release for `tag`, draft or published, or null when there is none. */
async function viewRelease(gh: Gh, repo: string, tag: string): Promise<ReleaseView | null> {
  const r = await gh(['release', 'view', tag, '--repo', repo, '--json', 'isDraft,targetCommitish,assets']);
  if (r.code === 0) return JSON.parse(r.stdout) as ReleaseView;
  if (NO_RELEASE.test(r.stderr)) return null;
  throw failed(`gh release view ${tag}`, r);
}

/** Where a plugin repo's index is read and written. */
export interface IndexStore {
  /** The default branch's marketplace.json (parsed; null when it has none): the index until the index release exists. */
  fallback: () => unknown;
  /** The commit the index release's tag is made at, when a write creates it. */
  target: string;
}

let indexReads = 0;
/** Written before each rewrite of the index asset, so a rewrite interrupted after GitHub removed the old asset loses nothing. */
export const INDEX_BACKUP_FILE = 'marketplace.backup.json';

/** Whether the index release holds `name`, fully uploaded. */
const hasAsset = (view: ReleaseView | null, name: string): boolean => !!view?.assets.some((a) => a.name === name && a.state === UPLOADED);

/** The index: the index release's asset, else its backup (a rewrite interrupted between delete and upload), else `store.fallback()` while there is no release. A malformed asset throws. */
export async function readIndex(gh: Gh, repo: string, store: IndexStore, workDir: string): Promise<unknown> {
  const view = await viewRelease(gh, repo, MARKETPLACE_INDEX_TAG);
  const name = hasAsset(view, MARKETPLACE_INDEX_FILE) ? MARKETPLACE_INDEX_FILE : hasAsset(view, INDEX_BACKUP_FILE) ? INDEX_BACKUP_FILE : null;
  if (!name) return store.fallback();
  const dir = join(workDir, `index-${++indexReads}`);
  await ghRun(gh, ['release', 'download', MARKETPLACE_INDEX_TAG, '--repo', repo, '--pattern', name, '--dir', dir]);
  try {
    const raw = JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown;
    parseMarketplaceIndex(raw);
    return raw;
  } catch (err) {
    throw new Error(`The ${MARKETPLACE_INDEX_TAG} release's ${MARKETPLACE_INDEX_FILE} is unreadable; fix it by hand. ${(err as Error).message}`);
  }
}

/** The index as its file holds it: two-space JSON and a final newline. */
export const indexText = (raw: unknown): string => `${JSON.stringify(raw, null, 2)}\n`;

/** Replaces the index release's asset with `raw`, creating the release (at `store.target`, never marked latest) when there is none. */
export async function writeIndex(gh: Gh, repo: string, raw: unknown, store: IndexStore, workDir: string): Promise<void> {
  const dir = join(workDir, 'index-out');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, MARKETPLACE_INDEX_FILE);
  writeFileSync(file, indexText(raw));
  if (await viewRelease(gh, repo, MARKETPLACE_INDEX_TAG)) {
    // --clobber deletes before it uploads: the backup holds the new index first, and readIndex reads it while the index asset is gone.
    const backup = join(dir, INDEX_BACKUP_FILE);
    writeFileSync(backup, indexText(raw));
    await ghRun(gh, ['release', 'upload', MARKETPLACE_INDEX_TAG, backup, '--repo', repo, '--clobber']);
    await ghRun(gh, ['release', 'upload', MARKETPLACE_INDEX_TAG, file, '--repo', repo, '--clobber']);
    return;
  }
  const notes = `The plugin index ChattyPop reads. Releases rewrite this asset; the default branch's ${MARKETPLACE_INDEX_FILE} is a copy pull requests refresh.`;
  await ghRun(gh, ['release', 'create', MARKETPLACE_INDEX_TAG, file, '--repo', repo, '--target', store.target, '--title', 'Marketplace index', '--notes', notes, '--latest=false']);
}

/**
 * Makes the index asset present: restores it from the backup an interrupted rewrite left (hosts read only the index asset), else creates
 * the index release from `store.fallback()`. True when it wrote; nothing to copy, nothing done.
 */
export async function seedIndex(gh: Gh, repo: string, store: IndexStore, workDir: string): Promise<boolean> {
  const view = await viewRelease(gh, repo, MARKETPLACE_INDEX_TAG);
  if (hasAsset(view, MARKETPLACE_INDEX_FILE)) return false;
  if (hasAsset(view, INDEX_BACKUP_FILE)) {
    // Only marketplace.json is uploaded: the backup stays until it exists, so a failed upload here loses nothing either.
    const dir = join(workDir, 'index-restore');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, MARKETPLACE_INDEX_FILE);
    writeFileSync(file, indexText(await readIndex(gh, repo, store, workDir)));
    await ghRun(gh, ['release', 'upload', MARKETPLACE_INDEX_TAG, file, '--repo', repo, '--clobber']);
    return true;
  }
  const raw = store.fallback();
  if (raw === null) return false;
  parseMarketplaceIndex(raw);
  await writeIndex(gh, repo, raw, store, workDir);
  return true;
}

/** Adds `entry` to the index. Returns false for an identical existing version; a conflicting tag or checksum throws. */
export async function listRelease(gh: Gh, repo: string, manifest: Pick<InstalledManifest, 'id' | 'name' | 'description'>, entry: MarketplaceRelease, store: IndexStore, workDir: string): Promise<boolean> {
  const raw = await readIndex(gh, repo, store, workDir);
  const listed = raw === null ? undefined : parseMarketplaceIndex(raw).plugins.find((p) => p.id === manifest.id)?.releases.find((r) => r.version === entry.version);
  if (listed) {
    if (listed.tag !== entry.tag || listed.sha256 !== entry.sha256) throw new Error(`${MARKETPLACE_INDEX_FILE} lists ${manifest.id} ${entry.version} as ${listed.tag} ${listed.sha256}, not the published ${entry.tag} ${entry.sha256}.`);
    return false;
  }
  await writeIndex(gh, repo, withRelease(raw, manifest, entry), store, workDir);
  return true;
}

export interface Ensured {
  tag: string;
  sha256: string;
  sdk: string;
  /** Whether this call added the listing (false: listed already). */
  listed: boolean;
}

/** Drives `id` `version` to a published release with its asset at `target`, listed in marketplace.json. */
export async function ensureReleased({ repo, id, version, target, buildAsset, workDir, index, gh = runGh, log = console.log }: EnsureOptions): Promise<Ensured> {
  const tag = releaseTag(id, version);
  const name = assetName(id, version);
  const tagAt = await tagCommit(gh, repo, tag);
  if (tagAt !== null && tagAt !== target) throw new Error(`Tag ${tag} on ${repo} is at ${tagAt}, not its release target ${target}.`);
  const before = await viewRelease(gh, repo, tag);
  // Without a tag, a draft's target becomes the tag's commit when it is published.
  if (before && tagAt === null && before.targetCommitish !== target) throw new Error(`Draft ${tag} on ${repo} targets ${before.targetCommitish}, not ${target}.`);
  const build = async (): Promise<BuiltAsset> => {
    const built = await buildAsset(join(workDir, 'build'));
    if (built.manifest.id !== id || built.manifest.version !== version) throw new Error(`Built ${built.manifest.id} ${built.manifest.version}, not ${id} ${version}.`);
    return built;
  };
  if (!before) {
    const built = await build();
    const at = tagAt === null ? ['--target', target] : ['--verify-tag'];
    await ghRun(gh, ['release', 'create', tag, built.file, '--repo', repo, ...at, '--title', `${built.manifest.name} ${version}`, '--notes', built.notes]);
    log(`Released ${tag} on ${repo}`);
  } else {
    const asset = before.assets.find((a) => a.name === name);
    // Removes empty failed-upload placeholders.
    if (asset && asset.state !== UPLOADED) {
      await ghRun(gh, ['release', 'delete-asset', tag, name, '--repo', repo, '--yes']);
      log(`Removed ${tag}'s incomplete ${name} (${asset.state})`);
    }
    if (asset?.state !== UPLOADED) {
      await ghRun(gh, ['release', 'upload', tag, (await build()).file, '--repo', repo]);
      log(`Uploaded ${name} to ${tag}`);
    }
  }
  const after = await viewRelease(gh, repo, tag);
  if (!after) throw new Error(`gh reports no release ${tag} on ${repo} after creating it.`);
  if (after.isDraft) {
    await ghRun(gh, ['release', 'edit', tag, '--repo', repo, '--draft=false']);
    log(`Published ${tag}`);
  }
  if ((await tagCommit(gh, repo, tag)) !== target) throw new Error(`Published ${tag}, but its tag is not at ${target}.`);

  const downloads = join(workDir, 'published');
  await ghRun(gh, ['release', 'download', tag, '--repo', repo, '--pattern', name, '--dir', downloads]);
  const file = join(downloads, name);
  const manifest = await assetManifest(file, join(downloads, 'manifest'));
  if (manifest.id !== id || manifest.version !== version) throw new Error(`${tag}'s asset holds ${manifest.id} ${manifest.version}, not ${id} ${version}.`);
  const entry: MarketplaceRelease = { version, tag, asset: name, sha256: sha256Of(file), sdk: manifest.sdk };
  const listed = await listRelease(gh, repo, manifest, entry, index, workDir);
  log(listed ? `Listed ${id} ${version} in ${repo}'s ${MARKETPLACE_INDEX_TAG} release` : `${id} ${version} was listed already`);
  return { tag, sha256: entry.sha256, sdk: entry.sdk, listed };
}
