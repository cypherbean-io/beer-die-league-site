import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { build, writeSite } from '../src/build.ts';
import { validateConfig } from '../src/config.ts';

const run = promisify(execFile);
const root = join(import.meta.dirname, '..');

const tempDirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bdl-site-'));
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

const raw = {
  siteOrigin: 'https://example.com',
  hostedLeague: { name: 'Example League', appOrigin: 'https://app.example.com' },
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
};

/** Builds a validated `rawConfig` into a new directory and returns its index.html. */
async function buildIndex(rawConfig: unknown): Promise<string> {
  const out = await tempDir();
  await build(validateConfig(rawConfig, {}), out);
  return readFile(join(out, 'index.html'), 'utf8');
}

test('`node src/build.ts` builds the landing page from site.config.ts with the SITE_ORIGIN override', async () => {
  const out = await tempDir();
  await run(process.execPath, ['src/build.ts', '--out', out], {
    cwd: root,
    env: { ...process.env, SITE_ORIGIN: 'https://localhost:8443', APP_ORIGIN: '' },
  });
  const index = await readFile(join(out, 'index.html'), 'utf8');
  assert.ok(index.includes('<link rel="canonical" href="https://localhost:8443/">'), index);
  assert.match(index, /<h1>Beer Die League<\/h1>/);
});

test('`node src/build.ts` exits 1, naming the field, and writes nothing when the config is invalid', async () => {
  const out = await tempDir();
  await assert.rejects(
    run(process.execPath, ['src/build.ts', '--out', out], {
      cwd: root,
      env: { ...process.env, SITE_ORIGIN: 'http://localhost:8443' },
    }),
    (err: { code?: unknown; stderr?: unknown }) =>
      err.code === 1 && typeof err.stderr === 'string' && err.stderr.includes('SITE_ORIGIN: '),
  );
  assert.deepEqual(await readdir(out), []);
});

test('links Sign in to the app origin and shows the "Play in" card for a hosted league', async () => {
  const index = await buildIndex(raw);
  assert.ok(index.includes('<a href="https://app.example.com/">Sign in</a>'), index);
  assert.ok(index.includes('Play in Example League'), index);
});

test('omits Sign in and the "Play in" card when hostedLeague is null', async () => {
  const index = await buildIndex({ ...raw, hostedLeague: null });
  assert.ok(!index.includes('Sign in'), index);
  assert.ok(!index.includes('Play in'), index);
  assert.ok(!index.includes('app.example.com'), index);
});

test('escapes a hostile league name, and the page still passes the checks', async () => {
  const name = `<script>alert(1)</script>"'&`;
  const index = await buildIndex({ ...raw, hostedLeague: { ...raw.hostedLeague, name } });
  assert.ok(index.includes('Play in &lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;'), index);
  assert.ok(!index.includes('<script'), index);
});

test('building twice gives byte-identical output', async () => {
  const config = validateConfig(raw, {});
  const [first, second] = [await tempDir(), await tempDir()];
  await build(config, first);
  await build(config, second);
  assert.deepEqual(await readTree(first), await readTree(second));
});

test('a build replaces whatever the output directory held before', async () => {
  const out = await tempDir();
  await writeFile(join(out, 'stale.html'), 'from an earlier build');
  await build(validateConfig(raw, {}), out);
  assert.deepEqual([...(await readTree(out)).keys()], ['index.html']);
});

test('a page that fails a check fails the build, naming the page, and leaves the output untouched', async () => {
  const out = await tempDir();
  await writeFile(join(out, 'previous.html'), 'from an earlier build');
  const pages = new Map([['index.html', '<!doctype html><html lang="en"><h1>No head</h1></html>']]);
  await assert.rejects(writeSite(pages, out), { name: 'BuildError', message: /index\.html: / });
  assert.deepEqual(await readdir(out), ['previous.html']);
});
