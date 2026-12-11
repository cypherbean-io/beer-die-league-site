// Ships the site to its VPS (SPEC §3.9), or rolls it back to an image already there:
//
//   npm run release -- --host <ssh-alias> [--rollback <sha12>]
//
// A release runs only from a clean main that matches origin/main, with no origin override, and
// only once `npm run verify` passes. It builds the image from that commit's own tree (git
// archive, never the working tree), tags it with the commit's first 12 hex digits, streams it to
// the host over SSH, writes the host's compose.yaml with that literal tag, starts it, checks the
// live site, and prunes all but the 3 newest images. A rollback rewrites compose.yaml with an
// older tag already on the host, starts it, and checks the site. Every command runs through spawn
// with an argument array, and every remote command is a constant, or a constant and validated hex.
// See docs/deploy.md for the host's one-time setup.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import siteConfig from '../site.config.ts';
import {
  ConfigError,
  validateConfig,
  type OriginOverrides,
  type SiteConfig,
} from '../src/config.ts';

export class ReleaseError extends Error {
  override name = 'ReleaseError';
}

/** The image's repository, locally and on the host. */
export const IMAGE = 'beer-die-league-site';
/** How many release images stay on the host, the one just released among them. */
const KEEP_IMAGES = 3;
/** A release tag: the first 12 hex digits of the site commit the image was built from. */
const TAG = /^[0-9a-f]{12}$/;
/**
 * An ssh_config alias or user@host. Each part starts with a letter or digit, so ssh never reads
 * it as an option (-oProxyCommand=…), and nothing in it means anything to a shell.
 */
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
/** compose.yaml's image line, whose tag a release fills in. */
const IMAGE_LINE = `image: ${IMAGE}:\${SITE_TAG:?}`;
/** The site's directory on the host, which holds only its compose.yaml. */
const REMOTE_DIR = '~/beer-die-league-site';
const USAGE = 'npm run release -- --host <ssh-alias> [--rollback <sha12>]';
const ROOT = join(import.meta.dirname, '..');

/**
 * ssh's options for every connection, ahead of anything in the user's ssh config: never forward
 * the agent, X11, or ports to the host, give up on a host that doesn't answer in 20 seconds, and
 * on a connection silent for a minute (`up --wait` itself sends nothing for minutes at a time).
 */
const SSH_OPTIONS = [
  '-a',
  '-x',
  '-o',
  'ClearAllForwardings=yes',
  '-o',
  'ConnectTimeout=20',
  '-o',
  'ServerAliveInterval=15',
  '-o',
  'ServerAliveCountMax=4',
];

/** The commands run on the host: constants, or a constant and validated hex. */
export const remote = {
  load: 'docker load',
  /**
   * Writes stdin to compose.yaml, installing it with one rename only once its SHA-256 matches. A
   * dropped connection ends `cat`'s input as if it were complete, so the digest is the only
   * thing that tells a cut-short file from a whole one.
   */
  writeCompose: (sha256: string) => {
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      throw new ReleaseError(`compose.yaml: its digest must be 64 hex characters, not ${sha256}`);
    }
    return (
      `mkdir -p ${REMOTE_DIR} && cd ${REMOTE_DIR} && cat > compose.yaml.new` +
      ` && echo '${sha256}  compose.yaml.new' | sha256sum -c --status && mv compose.yaml.new compose.yaml`
    );
  },
  /** Only the written compose.yaml: no compose.override.yaml, and no .env, if any were there. */
  up:
    `cd ${REMOTE_DIR} && docker compose -f compose.yaml -p ${IMAGE} ` +
    '--env-file /dev/null up -d --wait --wait-timeout 300',
  /** One tag per line, newest first. */
  listImages: `docker image ls --format '{{.Tag}}' ${IMAGE}`,
  imageExists: (tag: string) => `docker image inspect --format '{{.Id}}' ${image(tag)}`,
  removeImages: (tags: readonly string[]) => `docker image rm ${tags.map(image).join(' ')}`,
};

function image(tag: string): string {
  return `${IMAGE}:${parseTag(tag, 'tag')}`;
}

export function parseHost(value: string | undefined): string {
  if (value === undefined) throw new ReleaseError(`--host: is required: ${USAGE}`);
  if (!HOST.test(value)) {
    throw new ReleaseError(
      `--host: must be an ssh_config alias or user@host of letters, digits, '.', '_', and '-', ` +
        `not starting with '-' (got ${JSON.stringify(value)})`,
    );
  }
  return value;
}

export function parseTag(value: string, field: string): string {
  if (!TAG.test(value)) {
    throw new ReleaseError(
      `${field}: must be a release tag, the 12 lowercase hex digits that start a site commit ` +
        `(got ${JSON.stringify(value)})`,
    );
  }
  return value;
}

/**
 * ssh's arguments for running `command` on `host`. The `--` ends ssh's options; without it, ssh
 * would go on reading options after the host.
 */
export function sshArgs(host: string, command: string): [string, ...string[]] {
  return ['ssh', ...SSH_OPTIONS, '--', parseHost(host), command];
}

/**
 * compose.yaml with its one image line's ${SITE_TAG:?} replaced by `tag`, so the host needs no env
 * file and a reboot restarts the same image. Any other interpolation would read the host's
 * environment, so it is refused; `$$` is compose's escape for a literal `$`.
 */
export function renderCompose(template: string, tag: string): string {
  const literal = image(tag);
  const count = template.split(IMAGE_LINE).length - 1;
  if (count !== 1) {
    throw new ReleaseError(
      `compose.yaml: must have the line "${IMAGE_LINE}" once, not ${count} times`,
    );
  }
  const rendered = template.replace(IMAGE_LINE, () => `image: ${literal}`);
  if (rendered.replaceAll('$$', '').includes('$')) {
    throw new ReleaseError(
      'compose.yaml: may interpolate only SITE_TAG, in its image line; write a literal $ as $$',
    );
  }
  return rendered;
}

/**
 * The release tags to remove from the host, given `docker image ls`'s tags, newest first: all but
 * the `keep` newest, where `current`, the one now running, always counts as one of those kept.
 * Anything that isn't a release tag is left alone.
 */
export function tagsToPrune(listing: string, current: string, keep = KEEP_IMAGES): string[] {
  const tags = [...new Set(listing.split('\n').map((line) => line.trim()))].filter((tag) =>
    TAG.test(tag),
  );
  const kept = [current, ...tags.filter((tag) => tag !== current)].slice(0, keep);
  return tags.filter((tag) => !kept.includes(tag));
}

/** Refuses a live response that isn't a 200 carrying the site's CSP. */
export function checkSmoke(url: string, status: number, headers: Headers): void {
  if (status !== 200) throw new ReleaseError(`smoke check: ${url} returned ${status}, not 200`);
  const csp = headers.get('content-security-policy');
  if (!csp?.startsWith("default-src 'none'")) {
    throw new ReleaseError(
      `smoke check: ${url} has no Content-Security-Policy starting with default-src 'none' ` +
        `(got ${JSON.stringify(csp)})`,
    );
  }
}

export type Preconditions = {
  /** The site checkout. */
  root: string;
  /** The environment, which must not set an origin override. */
  env: OriginOverrides;
  /** site.config.ts's default export. */
  rawConfig: unknown;
};

/**
 * Refuses a release unless no origin override is set, the config is valid with no origin on
 * localhost, and `root` is a clean main whose HEAD is origin/main once fetched. Returns that
 * commit and the config.
 */
export async function checkPreconditions({
  root,
  env,
  rawConfig,
}: Preconditions): Promise<{ sha: string; config: SiteConfig }> {
  for (const name of ['SITE_ORIGIN', 'APP_ORIGIN'] as const) {
    if (env[name]) {
      throw new ReleaseError(
        `${name}: is set, but a release uses only site.config.ts's origins; unset it`,
      );
    }
  }
  // Without overrides, validation refuses a localhost origin.
  const config = validateConfig(rawConfig, {});

  const branch = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const name = branch.stdout.trim();
  if (branch.code !== 0 || name !== 'main') {
    throw new ReleaseError(
      `branch: is ${branch.code === 0 ? name : 'a detached HEAD'}, but releases come only from main`,
    );
  }
  const sha = await checkClean(root);
  const fetched = await git(root, [
    'fetch',
    '--quiet',
    'origin',
    '+refs/heads/main:refs/remotes/origin/main',
  ]);
  if (fetched.code !== 0) {
    throw new ReleaseError(`origin: cannot fetch main: ${fetched.stderr.trim()}`);
  }
  const upstream = (
    await gitOk(root, ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'])
  ).trim();
  if (sha !== upstream) {
    throw new ReleaseError(
      `HEAD: is ${sha.slice(0, 12)}, but origin/main is ${upstream.slice(0, 12)}; ` +
        'release only what is merged and pushed, and pull first',
    );
  }
  return { sha, config };
}

/** Refuses a working tree with any change or untracked file, and returns HEAD's commit. */
async function checkClean(root: string): Promise<string> {
  const status = await gitOk(root, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (status !== '') {
    const paths = status.split('\n').filter((line) => line !== '');
    throw new ReleaseError(
      `working tree: has ${paths.length} uncommitted change(s), such as ${paths[0]!.slice(3)}; ` +
        'commit or stash them',
    );
  }
  return (await gitOk(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
}

type GitResult = { code: number; stdout: string; stderr: string };

/** Runs git in `root`, and returns its exit code and output. */
async function git(root: string, args: string[]): Promise<GitResult> {
  const child = spawn('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const [stdout, stderr] = [collect(child.stdout), collect(child.stderr)];
  const code = await exitCode(child, ['git', ...args]);
  return { code, stdout: await stdout, stderr: await stderr };
}

/** Runs git in `root`, and returns its output unless it fails. */
async function gitOk(root: string, args: string[]): Promise<string> {
  const result = await git(root, args);
  if (result.code !== 0) {
    throw new ReleaseError(`git ${args[0]} in ${root} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

type Command = readonly [string, ...string[]];

/**
 * Runs `command`, with `input` as its stdin (or none), and its stderr shown. Returns its stdout if
 * `capture` is set, and shows it otherwise. Fails unless it exits 0.
 */
export async function run(
  command: Command,
  { input, capture = false }: { input?: string; capture?: boolean } = {},
): Promise<string> {
  const child = spawn(command[0], command.slice(1), {
    stdio: [input === undefined ? 'ignore' : 'pipe', capture ? 'pipe' : 'inherit', 'inherit'],
  });
  // A command that exits without reading its input reports that through its exit code.
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
  const stdout = child.stdout ? collect(child.stdout) : Promise.resolve('');
  await succeeded(child, command);
  return stdout;
}

/**
 * Runs `from | to`, and fails unless both exit 0. When one fails, the other is stopped, so neither
 * is left blocked on the pipe. The error names every side that failed, in pipeline order: which
 * one failed first is a race, since the other then fails too, on a closed pipe or cut-off input.
 */
export async function pipe(from: Command, to: Command): Promise<void> {
  const producer = spawn(from[0], from.slice(1), { stdio: ['ignore', 'pipe', 'inherit'] });
  const consumer = spawn(to[0], to.slice(1), { stdio: ['pipe', 'inherit', 'inherit'] });
  // If the consumer goes away, this closes the producer's stdout, so its next write fails.
  pipeline(producer.stdout, consumer.stdin).catch(() => {});
  const watch = (child: ChildProcess, command: Command, other: ChildProcess) =>
    succeeded(child, command).then(
      () => undefined,
      (err: unknown) => {
        other.kill();
        return (err as Error).message;
      },
    );
  const failures = await Promise.all([
    watch(producer, from, consumer),
    watch(consumer, to, producer),
  ]);
  const failed = failures.filter((message) => message !== undefined);
  if (failed.length > 0) throw new ReleaseError(failed.join(', and '));
}

/** Resolves once `child` exits 0, and rejects, naming `command`, if it fails or can't start. */
async function succeeded(child: ChildProcess, command: Command): Promise<void> {
  const code = await exitCode(child, command);
  if (code !== 0) {
    throw new ReleaseError(
      `\`${command.join(' ')}\` ${code < 0 ? 'was killed' : `exited with code ${code}`}`,
    );
  }
}

/** `child`'s exit code once it closes, or -1 if a signal ended it. Rejects if it can't start. */
function exitCode(child: ChildProcess, command: Command): Promise<number> {
  return new Promise((resolve, reject) => {
    child.on('error', (err) => {
      if (child.pid === undefined) {
        reject(new ReleaseError(`\`${command[0]}\` cannot start: ${err.message}`));
      }
    });
    child.once('close', (code) => resolve(code ?? -1));
  });
}

function collect(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks).toString()));
  });
}

function step(message: string) {
  console.log(`release: ${message}`);
}

/** Steps 3–5: point the host's compose.yaml at `tag`, start it, and check the live site. */
async function deploy(host: string, template: string, tag: string, siteOrigin: string) {
  const compose = renderCompose(template, tag);
  step(`writing ${REMOTE_DIR}/compose.yaml on ${host} for ${IMAGE}:${tag}`);
  const digest = createHash('sha256').update(compose).digest('hex');
  await run(sshArgs(host, remote.writeCompose(digest)), { input: compose });
  try {
    step('starting it');
    await run(sshArgs(host, remote.up));
    const url = `${siteOrigin}/`;
    step(`checking ${url}`);
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    }).catch((err: unknown) => {
      throw new ReleaseError(`smoke check: cannot fetch ${url}: ${(err as Error).message}`);
    });
    await response.body?.cancel();
    checkSmoke(url, response.status, response.headers);
  } catch (err) {
    if (err instanceof ReleaseError) {
      err.message +=
        `\nThe host's compose.yaml now names ${IMAGE}:${tag}. To go back, find an earlier tag ` +
        `with \`ssh ${host} docker image ls ${IMAGE}\`, then run ` +
        `npm run release -- --host ${host} --rollback <tag>`;
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { host: { type: 'string' }, rollback: { type: 'string' } },
  });
  const host = parseHost(values.host);
  const rollback =
    values.rollback === undefined ? undefined : parseTag(values.rollback, '--rollback');

  const { sha, config } = await checkPreconditions({
    root: ROOT,
    env: process.env,
    rawConfig: siteConfig,
  });
  // The committed compose.yaml, like the committed tree the image is built from.
  const template = await gitOk(ROOT, ['show', `${sha}:compose.yaml`]);

  if (rollback !== undefined) {
    renderCompose(template, rollback);
    step(`checking that ${host} has ${IMAGE}:${rollback}`);
    await run(sshArgs(host, remote.imageExists(rollback)), { capture: true }).catch(
      (err: unknown) => {
        throw new ReleaseError(
          `--rollback: ${host} has no image ${IMAGE}:${rollback} ` +
            `(${(err as Error).message}); \`ssh ${host} docker image ls ${IMAGE}\` lists them`,
        );
      },
    );
    await deploy(host, template, rollback, config.siteOrigin);
    step(`rolled back to ${IMAGE}:${rollback}`);
    return;
  }

  const tag = sha.slice(0, 12);
  renderCompose(template, tag);
  step('running npm run verify');
  await run(['npm', 'run', 'verify']);
  // What verify checked must still be the commit that ships.
  if ((await checkClean(ROOT)) !== sha) {
    throw new ReleaseError(`HEAD: moved from ${tag} while npm run verify ran; release again`);
  }

  step(`building ${IMAGE}:${tag} from ${sha}`);
  await pipe(
    ['git', '-C', ROOT, 'archive', '--format=tar', sha],
    ['docker', 'build', '--target', 'site', '--tag', `${IMAGE}:${tag}`, '-'],
  );
  step(`copying it to ${host}`);
  await pipe(['docker', 'save', `${IMAGE}:${tag}`], sshArgs(host, remote.load));
  await deploy(host, template, tag, config.siteOrigin);
  step(`released ${IMAGE}:${tag}`);

  // The release is live, so a failure here only leaves old images behind.
  try {
    const listing = await run(sshArgs(host, remote.listImages), { capture: true });
    const pruned = tagsToPrune(listing, tag);
    if (pruned.length > 0) {
      step(`removing ${pruned.length} old image(s) from ${host}`);
      await run(sshArgs(host, remote.removeImages(pruned)), { capture: true });
    }
  } catch (err) {
    console.warn(`release: warning: could not prune old images: ${(err as Error).message}`);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (err) {
    const usage = (err as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS');
    if (!(err instanceof ReleaseError || err instanceof ConfigError || usage)) throw err;
    console.error(`release failed: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}
