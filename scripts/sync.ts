// Vendors the app's docs, fonts, and screenshots at a pinned commit (SPEC §3.6), the only way
// vendor/ changes:
//
//   npm run sync -- <sha> [--app-repo ../beer-die-league]
//
// The checkout's origin must be site.config.ts's appRepo, and the commit must be on its
// origin/main, so docs from a fork or from unmerged work can't get in. Each file comes out of
// git's object store, never the working tree, through execFile with an argument array, and
// nothing touches the network. Every file is checked against its size limit and type before
// anything is written; then vendor/ is replaced in one rename, along with app.lock.json, which
// the build checks the files against, and which records each screenshot's width and height.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { LOCK_FILE, type AppLock, type LockEntry } from '../src/check.ts';
import { ConfigError, loadConfig } from '../src/config.ts';
import { SCREENSHOTS } from '../src/content/landing.ts';

export class SyncError extends Error {
  override name = 'SyncError';
}

type ManifestEntry = {
  /** The file's path in the app repo. */
  path: string;
  /** Its path under vendor/. */
  dest: string;
  maxBytes: number;
  type: 'utf8' | 'truetype' | 'png';
};

const KB = 1024;
const MB = 1024 * KB;
/** https://github.com/o/r, ssh://git@github.com/o/r, or git@github.com:o/r, with optional .git. */
const GITHUB_REMOTE =
  /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;
const FONTS = 'apps/app/assets/fonts';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The files vendored from the app repo. A sync fails unless every one is there. The screenshots
 * are the landing page's (SCREENSHOTS in src/content/landing.ts, which holds each one's alt text
 * next to its name), so the page and the sync share one list.
 */
export const MANIFEST: readonly ManifestEntry[] = [
  { path: 'docs/user-guide.md', dest: 'docs/user-guide.md', maxBytes: 512 * KB, type: 'utf8' },
  { path: 'docs/install.md', dest: 'docs/install.md', maxBytes: 512 * KB, type: 'utf8' },
  ...['Barlow-Regular', 'Barlow-SemiBold', 'BarlowCondensed-Bold'].map((font) => ({
    path: `${FONTS}/${font}.ttf`,
    dest: `fonts/${font}.ttf`,
    maxBytes: 1024 * KB,
    type: 'truetype' as const,
  })),
  { path: `${FONTS}/OFL.txt`, dest: 'fonts/OFL.txt', maxBytes: 64 * KB, type: 'utf8' },
  ...SCREENSHOTS.map(({ name }) => ({
    path: `docs/screenshots/${name}.png`,
    dest: `screenshots/${name}.png`,
    maxBytes: 2 * MB,
    type: 'png' as const,
  })),
];

/** Where `--app-repo` points by default: a sibling clone named after the app repo. */
export function defaultCheckout(siteRoot: string): string {
  return resolve(siteRoot, '..', 'beer-die-league');
}

export type SyncOptions = {
  /** The app commit: a full 40-character lowercase hex SHA. */
  sha: string;
  /** The app repo's local checkout. */
  checkout: string;
  /** The vendor/ directory to replace. */
  vendorDir: string;
  /** site.config.ts's appRepo, which the lock records. */
  appRepo: string;
};

/**
 * Replaces `vendorDir` with the manifest's files at `sha` and their lock, and returns the lock. On
 * any problem, it throws a SyncError and leaves `vendorDir` as it was.
 */
export async function sync({ sha, checkout, vendorDir, appRepo }: SyncOptions): Promise<AppLock> {
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new SyncError(
      `sha: must be a full 40-character lowercase hex commit id, not ${JSON.stringify(sha)}`,
    );
  }
  const found = await git(checkout, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
  if (found.code === 1) {
    throw new SyncError(`sha: ${sha} is not a commit in ${checkout}; run git fetch there first`);
  }
  if (found.code !== 0) {
    throw new SyncError(`--app-repo: ${checkout} is not a git checkout: ${found.stderr.trim()}`);
  }
  // origin/main is only a gate if origin is the app repo, rather than a fork or anything else.
  const origin = await git(checkout, ['config', '--get', 'remote.origin.url']);
  const originUrl = String(origin.stdout).trim();
  if (origin.code !== 0 || originUrl === '') {
    throw new SyncError(`--app-repo: ${checkout} has no origin remote to compare with ${appRepo}`);
  }
  if (githubRepo(originUrl) !== appRepo.toLowerCase()) {
    throw new SyncError(
      `--app-repo: ${checkout}'s origin is ${withoutUserinfo(originUrl)}, not site.config.ts's ` +
        `appRepo ${appRepo}. Sync from a checkout of appRepo, or correct appRepo.`,
    );
  }
  const merged = await git(checkout, [
    'merge-base',
    '--is-ancestor',
    sha,
    'refs/remotes/origin/main',
  ]);
  if (merged.code === 1) {
    throw new SyncError(
      `sha: ${sha} is not on origin/main in ${checkout}, and only merged docs are vendored; ` +
        'run git fetch there first',
    );
  }
  if (merged.code !== 0) {
    throw new SyncError(
      `--app-repo: cannot read origin/main in ${checkout}: ${merged.stderr.trim()}`,
    );
  }

  const commitDate = String(
    await gitOk(checkout, ['log', '-1', '--no-show-signature', '--format=%cI', sha, '--']),
  ).trim();
  const files = new Map<string, Buffer>();
  const entries = new Map<string, LockEntry>();
  for (const entry of MANIFEST) {
    const bytes = await readEntry(checkout, sha, entry);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    files.set(entry.dest, bytes);
    entries.set(entry.dest, {
      sha256,
      bytes: bytes.length,
      ...(entry.type === 'png' && pngSize(bytes)),
    });
  }

  const lock: AppLock = {
    appRepo,
    sha,
    commitDate,
    files: Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  };
  await replaceVendor(vendorDir, files, lock);
  return lock;
}

/** One manifest file's bytes at `sha`, once its mode, size, and type pass. */
async function readEntry(checkout: string, sha: string, entry: ManifestEntry): Promise<Buffer> {
  // <mode> SP <type> SP <object> SP+ <size> TAB <path> NUL, or nothing if the path isn't there.
  const listing = String(
    await gitOk(checkout, ['ls-tree', '-l', '-z', '--full-tree', sha, '--', entry.path]),
  );
  if (listing === '') throw new SyncError(`${entry.path}: is missing at ${sha}`);
  const [, mode, type, object, size] = /^(\d{6}) (\w+) ([0-9a-f]+) +(\d+|-)\t/.exec(listing) ?? [];
  if (type !== 'blob' || (mode !== '100644' && mode !== '100755') || object === undefined) {
    throw new SyncError(`${entry.path}: is not a regular file at ${sha}`);
  }
  if (Number(size) > entry.maxBytes) {
    throw new SyncError(`${entry.path}: is ${size} bytes, over its limit of ${entry.maxBytes}`);
  }
  const bytes = await gitOk(checkout, ['cat-file', 'blob', object], entry.maxBytes);
  if (entry.type === 'utf8') {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new SyncError(`${entry.path}: is not valid UTF-8`);
    }
  } else if (entry.type === 'truetype') {
    if (!isTrueType(bytes)) {
      throw new SyncError(`${entry.path}: does not start with a TrueType signature`);
    }
  } else if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new SyncError(`${entry.path}: does not start with a PNG signature`);
  } else if (pngSize(bytes) === undefined) {
    throw new SyncError(`${entry.path}: has no IHDR chunk with a width and height`);
  }
  return bytes;
}

/** A GitHub remote, in any of git's URL forms, as https://github.com/<owner>/<repo>, lowercased. */
function githubRepo(url: string): string | undefined {
  const [, owner, repo] = GITHUB_REMOTE.exec(url) ?? [];
  return owner && repo ? `https://github.com/${owner}/${repo}`.toLowerCase() : undefined;
}

/** `url` without any user:password@, so that an error never prints a credential. */
function withoutUserinfo(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, '$1');
}

/**
 * A PNG's width and height, from the IHDR chunk that must come first after the signature: its
 * length (13), its type, then each dimension as 4 bytes, which PNG limits to 1 through 2^31 - 1.
 */
function pngSize(bytes: Buffer): { width: number; height: number } | undefined {
  if (bytes.length < 24 || bytes.readUInt32BE(8) !== 13) return undefined;
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  const valid = (n: number) => n > 0 && n < 2 ** 31;
  return valid(width) && valid(height) ? { width, height } : undefined;
}

function isTrueType(bytes: Buffer): boolean {
  const signature = bytes.subarray(0, 4);
  return signature.equals(Buffer.from([0, 1, 0, 0])) || signature.toString('latin1') === 'true';
}

/**
 * Writes `files` and the lock into a new directory beside `vendorDir`, then renames it into
 * place, so vendor/ is never left half-written. Whatever vendor/ held before is removed.
 */
async function replaceVendor(vendorDir: string, files: Map<string, Buffer>, lock: AppLock) {
  const parent = dirname(resolve(vendorDir));
  const staging = join(parent, `.vendor-sync-${randomUUID()}`);
  const retired = join(parent, `.vendor-retired-${randomUUID()}`);
  try {
    await mkdir(staging);
    for (const [dest, bytes] of files) {
      await mkdir(dirname(join(staging, dest)), { recursive: true });
      await writeFile(join(staging, dest), bytes);
    }
    await writeFile(join(staging, LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);

    const hadVendor = await rename(vendorDir, retired).then(
      () => true,
      (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return false;
        throw err;
      },
    );
    try {
      await rename(staging, vendorDir);
    } catch (err) {
      if (hadVendor) await rename(retired, vendorDir);
      throw err;
    }
    await rm(retired, { recursive: true, force: true });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

type GitResult = { code: number; stdout: Buffer; stderr: string };

/** Runs git in `checkout`. Its output is capped at `maxBytes`, and a non-zero exit is returned. */
async function git(checkout: string, args: string[], maxBytes = 64 * KB): Promise<GitResult> {
  return new Promise((resolveResult, reject) => {
    execFile(
      'git',
      ['-C', checkout, ...args],
      { encoding: 'buffer', maxBuffer: maxBytes },
      (err, stdout, stderr) => {
        if (err === null) return resolveResult({ code: 0, stdout, stderr: String(stderr) });
        if (typeof err.code === 'number') {
          return resolveResult({ code: err.code, stdout, stderr: String(stderr) });
        }
        reject(new SyncError(`git ${args[0]} in ${checkout} failed: ${err.message}`));
      },
    );
  });
}

/** Runs git in `checkout`, and fails the sync unless it succeeds. */
async function gitOk(checkout: string, args: string[], maxBytes?: number): Promise<Buffer> {
  const result = await git(checkout, args, maxBytes);
  if (result.code !== 0) {
    throw new SyncError(`git ${args[0]} in ${checkout} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..');
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { 'app-repo': { type: 'string' } },
    });
    if (positionals.length !== 1) {
      throw new SyncError('usage: npm run sync -- <sha> [--app-repo <checkout>]');
    }
    const lock = await sync({
      sha: positionals[0]!,
      checkout:
        values['app-repo'] === undefined ? defaultCheckout(root) : resolve(values['app-repo']),
      vendorDir: join(root, 'vendor'),
      appRepo: loadConfig({}).appRepo,
    });
    const count = Object.keys(lock.files).length;
    console.log(`vendor/: ${count} files from ${lock.sha.slice(0, 7)} (${lock.commitDate})`);
  } catch (err) {
    const usage = (err as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS');
    if (!(err instanceof SyncError || err instanceof ConfigError || usage)) throw err;
    console.error(`sync failed: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
