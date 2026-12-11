import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { defaultCheckout, sync } from '../scripts/sync.ts';
import { SCREENSHOTS } from '../src/content/landing.ts';

const run = promisify(execFile);
const root = join(import.meta.dirname, '..');

const tempDirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bdl-sync-'));
  tempDirs.push(dir);
  return dir;
}
after(() => Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }))));

/** Every file under `dir`, as its relative path → its bytes. */
async function readTree(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(dir, path), await readFile(path));
  }
  return files;
}

const APP_REPO = 'https://github.com/cypherbean-io/beer-die-league';
const COMMIT_DATE = '2001-02-03T04:05:06-07:00';

/** The fixture repo's git, isolated from the developer's own git config. */
const GIT_ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_AUTHOR_DATE: COMMIT_DATE,
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_DATE: COMMIT_DATE,
};
async function git(checkout: string, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', checkout, ...args], { env: GIT_ENV });
  return stdout.trim();
}

const TTF = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from('glyph data')]);

/** A PNG's signature and its IHDR chunk, which is all of a PNG that the sync reads. */
function png(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = Buffer.alloc(4 + 13);
  chunk.write('IHDR', 0, 'latin1');
  chunk.writeUInt32BE(width, 4);
  chunk.writeUInt32BE(height, 8);
  chunk.set([8, 2, 0, 0, 0], 12); // 8-bit RGB, no interlace
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(chunk));
  return Buffer.concat([signature, length, chunk, crc]);
}

const PNG = png(780, 1688);
/** Each screenshot the manifest names, as its path in the app repo. */
const SCREENSHOT_PATHS = SCREENSHOTS.map(({ name }) => `docs/screenshots/${name}.png`);

/** The app repo files that the manifest names. */
const APP_FILES: Record<string, string | Buffer> = {
  'docs/user-guide.md': '# User guide\n',
  'docs/install.md': '# Install guide\n',
  'apps/app/assets/fonts/Barlow-Regular.ttf': TTF,
  'apps/app/assets/fonts/Barlow-SemiBold.ttf': TTF,
  'apps/app/assets/fonts/BarlowCondensed-Bold.ttf': TTF,
  'apps/app/assets/fonts/OFL.txt': 'SIL Open Font License\n',
  ...Object.fromEntries(SCREENSHOT_PATHS.map((path) => [path, PNG])),
};

async function writeFiles(dir: string, files: Record<string, string | Buffer>) {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), contents);
  }
}

async function commit(checkout: string, files: Record<string, string | Buffer>): Promise<string> {
  await writeFiles(checkout, files);
  await git(checkout, 'add', '--all');
  await git(checkout, 'commit', '--quiet', '--message', 'Update the docs');
  return git(checkout, 'rev-parse', 'HEAD');
}

/** A fixture app repo with one commit holding `files`, which origin/main points at. */
async function appRepo(files = APP_FILES): Promise<{ checkout: string; sha: string }> {
  const checkout = await tempDir();
  await git(checkout, 'init', '--quiet', '--initial-branch', 'main');
  await git(checkout, 'config', 'remote.origin.url', `${APP_REPO}.git`);
  const sha = await commit(checkout, files);
  await git(checkout, 'update-ref', 'refs/remotes/origin/main', sha);
  return { checkout, sha };
}

/** A vendor/ path in a new directory, holding `files` if any are given. */
async function vendorDir(files?: Record<string, string>): Promise<string> {
  const dir = join(await tempDir(), 'vendor');
  if (files) await writeFiles(dir, files);
  return dir;
}

/** Asserts that syncing fails, matching `message`, and leaves `vendor` exactly as it was. */
async function assertSyncFails(
  options: { sha: string; checkout: string },
  message: RegExp,
): Promise<void> {
  const vendor = await vendorDir({ 'docs/user-guide.md': 'the previous sync\n' });
  const before = await readTree(vendor);
  await assert.rejects(sync({ ...options, vendorDir: vendor, appRepo: APP_REPO }), {
    name: 'SyncError',
    message,
  });
  assert.deepEqual(await readTree(vendor), before);
  assert.deepEqual(await readdir(dirname(vendor)), ['vendor']);
}

const sha256 = (contents: string | Buffer) => createHash('sha256').update(contents).digest('hex');

describe('a sync that succeeds', () => {
  test('copies the manifest’s files from the commit into vendor/ and writes the lock', async () => {
    const { checkout, sha } = await appRepo();
    const vendor = await vendorDir();
    await sync({ sha, checkout, vendorDir: vendor, appRepo: APP_REPO });

    const tree = await readTree(vendor);
    const screenshots = SCREENSHOTS.map(({ name }) => `screenshots/${name}.png`).sort();
    assert.deepEqual([...tree.keys()].sort(), [
      'app.lock.json',
      'docs/install.md',
      'docs/user-guide.md',
      'fonts/Barlow-Regular.ttf',
      'fonts/Barlow-SemiBold.ttf',
      'fonts/BarlowCondensed-Bold.ttf',
      'fonts/OFL.txt',
      ...screenshots,
    ]);
    assert.deepEqual(tree.get('fonts/Barlow-Regular.ttf'), TTF);
    assert.deepEqual(tree.get(screenshots[0]!), PNG);
    assert.deepEqual(JSON.parse(tree.get('app.lock.json')!.toString()), {
      appRepo: APP_REPO,
      sha,
      commitDate: COMMIT_DATE,
      files: {
        'docs/install.md': { sha256: sha256('# Install guide\n'), bytes: 16 },
        'docs/user-guide.md': { sha256: sha256('# User guide\n'), bytes: 13 },
        'fonts/Barlow-Regular.ttf': { sha256: sha256(TTF), bytes: TTF.length },
        'fonts/Barlow-SemiBold.ttf': { sha256: sha256(TTF), bytes: TTF.length },
        'fonts/BarlowCondensed-Bold.ttf': { sha256: sha256(TTF), bytes: TTF.length },
        'fonts/OFL.txt': { sha256: sha256('SIL Open Font License\n'), bytes: 22 },
        ...Object.fromEntries(
          screenshots.map((dest) => [
            dest,
            { sha256: sha256(PNG), bytes: PNG.length, width: 780, height: 1688 },
          ]),
        ),
      },
    });
  });

  test('records each screenshot’s width and height from its PNG header', async () => {
    const [first, second] = SCREENSHOT_PATHS;
    const { checkout, sha } = await appRepo({
      ...APP_FILES,
      [first!]: png(390, 844),
      [second!]: png(1, 2),
    });
    const lock = await sync({ sha, checkout, vendorDir: await vendorDir(), appRepo: APP_REPO });
    const size = (path: string) => {
      const entry = lock.files[path.replace(/^docs\//, '')];
      return { width: entry?.width, height: entry?.height };
    };
    assert.deepEqual(size(first!), { width: 390, height: 844 });
    assert.deepEqual(size(second!), { width: 1, height: 2 });
  });

  test('records no width or height for a file that is not a screenshot', async () => {
    const { checkout, sha } = await appRepo();
    const lock = await sync({ sha, checkout, vendorDir: await vendorDir(), appRepo: APP_REPO });
    assert.deepEqual(Object.keys(lock.files['fonts/Barlow-Regular.ttf']!), ['sha256', 'bytes']);
  });

  test('takes commitDate from the commit, not the clock', async () => {
    const { checkout, sha } = await appRepo();
    const lock = await sync({ sha, checkout, vendorDir: await vendorDir(), appRepo: APP_REPO });
    assert.equal(lock.commitDate, COMMIT_DATE);
  });

  test('copies the committed files, not uncommitted edits in the checkout', async () => {
    const { checkout, sha } = await appRepo();
    await writeFile(join(checkout, 'docs/user-guide.md'), '# Edited and staged\n');
    await git(checkout, 'add', 'docs/user-guide.md');
    await writeFile(join(checkout, 'docs/install.md'), '# Edited, not staged\n');
    const vendor = await vendorDir();
    await sync({ sha, checkout, vendorDir: vendor, appRepo: APP_REPO });
    assert.equal(await readFile(join(vendor, 'docs/user-guide.md'), 'utf8'), '# User guide\n');
    assert.equal(await readFile(join(vendor, 'docs/install.md'), 'utf8'), '# Install guide\n');
  });

  test('running it twice gives the same vendor/', async () => {
    const { checkout, sha } = await appRepo();
    const vendor = await vendorDir();
    await sync({ sha, checkout, vendorDir: vendor, appRepo: APP_REPO });
    const first = await readTree(vendor);
    await sync({ sha, checkout, vendorDir: vendor, appRepo: APP_REPO });
    assert.deepEqual(await readTree(vendor), first);
  });

  test('accepts a checkout whose origin is appRepo in its SSH or https form', async () => {
    const { checkout, sha } = await appRepo();
    for (const origin of [
      'git@github.com:cypherbean-io/beer-die-league.git',
      'ssh://git@github.com/cypherbean-io/beer-die-league',
      'https://github.com/Cypherbean-IO/beer-die-league/',
    ]) {
      await git(checkout, 'config', 'remote.origin.url', origin);
      await sync({ sha, checkout, vendorDir: await vendorDir(), appRepo: APP_REPO });
    }
  });

  test('removes a vendor file that is no longer in the manifest, and leaves no temp dirs', async () => {
    const { checkout, sha } = await appRepo();
    const vendor = await vendorDir({ 'docs/retired.md': '# Gone\n' });
    await sync({ sha, checkout, vendorDir: vendor, appRepo: APP_REPO });
    assert.ok(!(await readTree(vendor)).has('docs/retired.md'));
    assert.deepEqual(await readdir(dirname(vendor)), ['vendor']);
  });
});

describe('a sync that is refused', () => {
  for (const sha of ['6f3d1ad', 'g'.repeat(40)]) {
    test(`refuses the SHA ${sha}, which is not 40 hex characters`, async () => {
      const { checkout } = await appRepo();
      await assertSyncFails({ sha, checkout }, /^sha: /);
    });
  }

  test('refuses a SHA that the checkout does not have', async () => {
    const { checkout } = await appRepo();
    await assertSyncFails({ sha: 'f'.repeat(40), checkout }, /not a commit.*git fetch/);
  });

  test('refuses a checkout whose origin is not site.config.ts’s appRepo', async () => {
    const { checkout, sha } = await appRepo();
    await git(checkout, 'config', 'remote.origin.url', 'https://github.com/someone/fork.git');
    await assertSyncFails({ sha, checkout }, /origin.*someone\/fork.*appRepo/);
  });

  test('never prints a credential from the origin URL', async () => {
    const { checkout, sha } = await appRepo();
    const origin = 'https://user:placeholder-token@github.com/someone/fork.git';
    await git(checkout, 'config', 'remote.origin.url', origin);
    await assert.rejects(
      sync({ sha, checkout, vendorDir: await vendorDir(), appRepo: APP_REPO }),
      (err: Error) =>
        err.message.includes('https://github.com/someone/fork.git') &&
        !err.message.includes('placeholder-token'),
    );
  });

  test('refuses a checkout with no origin remote', async () => {
    const { checkout, sha } = await appRepo();
    await git(checkout, 'config', '--unset', 'remote.origin.url');
    await assertSyncFails({ sha, checkout }, /no origin remote/);
  });

  test('refuses a SHA that is not an ancestor of origin/main', async () => {
    const { checkout } = await appRepo();
    await git(checkout, 'switch', '--quiet', '--create', 'unmerged');
    const sha = await commit(checkout, { 'docs/user-guide.md': '# Unmerged work\n' });
    await assertSyncFails({ sha, checkout }, /not on origin\/main/);
  });

  test('a manifest file missing at the SHA fails the sync and leaves vendor/ unchanged', async () => {
    const { 'apps/app/assets/fonts/OFL.txt': _, ...rest } = APP_FILES;
    await assertSyncFails(await appRepo(rest), /apps\/app\/assets\/fonts\/OFL\.txt.*missing/);
  });

  test('an oversized file fails the sync', async () => {
    const huge = { ...APP_FILES, 'docs/user-guide.md': `# Big\n${'x'.repeat(512 * 1024)}` };
    await assertSyncFails(await appRepo(huge), /docs\/user-guide\.md.*524288/);
  });

  test('a font without the TrueType signature fails the sync', async () => {
    const fake = { ...APP_FILES, 'apps/app/assets/fonts/Barlow-Regular.ttf': '<svg></svg>' };
    await assertSyncFails(await appRepo(fake), /Barlow-Regular\.ttf.*TrueType/);
  });

  test('a screenshot without the PNG signature fails the sync', async () => {
    const [first] = SCREENSHOT_PATHS;
    const fake = { ...APP_FILES, [first!]: Buffer.from('GIF89a, not a PNG at all') };
    await assertSyncFails(await appRepo(fake), new RegExp(`${first}.*PNG signature`));
  });

  test('a screenshot whose IHDR chunk is missing or truncated fails the sync', async () => {
    const [first] = SCREENSHOT_PATHS;
    for (const broken of [PNG.subarray(0, 8), PNG.subarray(0, 20)]) {
      await assertSyncFails(await appRepo({ ...APP_FILES, [first!]: broken }), /IHDR/);
    }
  });

  test('a screenshot with a zero width or height fails the sync', async () => {
    const [first] = SCREENSHOT_PATHS;
    await assertSyncFails(await appRepo({ ...APP_FILES, [first!]: png(0, 844) }), /IHDR/);
  });

  test('a screenshot over 2 MB fails the sync', async () => {
    const [first] = SCREENSHOT_PATHS;
    const huge = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 - PNG.length + 1)]);
    await assertSyncFails(
      await appRepo({ ...APP_FILES, [first!]: huge }),
      new RegExp(`${first}.*over its limit of 2097152`),
    );
  });

  test('a doc that is not valid UTF-8 fails the sync', async () => {
    const binary = { ...APP_FILES, 'docs/install.md': Buffer.from([0x23, 0x20, 0xff, 0xfe]) };
    await assertSyncFails(await appRepo(binary), /docs\/install\.md.*UTF-8/);
  });

  test('a manifest path that is a symlink in the commit fails the sync', async () => {
    const { 'docs/install.md': _, ...rest } = APP_FILES;
    const checkout = await tempDir();
    await git(checkout, 'init', '--quiet', '--initial-branch', 'main');
    await git(checkout, 'config', 'remote.origin.url', APP_REPO);
    await writeFiles(checkout, rest);
    await symlink('user-guide.md', join(checkout, 'docs/install.md'));
    const sha = await commit(checkout, {});
    await git(checkout, 'update-ref', 'refs/remotes/origin/main', sha);
    await assertSyncFails({ sha, checkout }, /docs\/install\.md.*not a regular file/);
  });

  test('`node scripts/sync.ts` exits 1, naming the problem, for a malformed SHA', async () => {
    await assert.rejects(
      run(process.execPath, ['scripts/sync.ts', '6f3d1ad'], { cwd: root }),
      (err: { code?: unknown; stderr?: unknown }) =>
        err.code === 1 && typeof err.stderr === 'string' && err.stderr.includes('sha: '),
    );
  });
});

describe('defaultCheckout', () => {
  test('is a sibling clone named after the app repo', () => {
    assert.equal(defaultCheckout('/src/beer-die-league-site'), '/src/beer-die-league');
    assert.equal(APP_REPO.split('/').at(-1), 'beer-die-league');
  });
});
