import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { build, VENDOR_DIR, writeSite } from '../src/build.ts';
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

const SHA = '0123456789abcdef0123456789abcdef01234567';

/** Small stand-ins for the app's two docs, linking to each other and into the app repo. */
const DOCS = {
  'docs/user-guide.md': `# User guide

To set up a server, see the [install guide](install.md#requirements).

## Joining a league

Pick a name.
`,
  'docs/install.md': `# Install guide

## Requirements

Display names follow the [user guide](user-guide.md#joining-a-league).
See [compose.yaml](../compose.yaml).
`,
};

/** Writes a vendor/ holding `docs` and a lock that matches them, and returns its path. */
async function fixtureVendor(docs: Record<string, string> = DOCS): Promise<string> {
  const dir = await tempDir();
  const files: Record<string, { sha256: string; bytes: number }> = {};
  for (const [path, text] of Object.entries(docs)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
    files[path] = {
      sha256: createHash('sha256').update(text).digest('hex'),
      bytes: Buffer.byteLength(text),
    };
  }
  const lock = { appRepo: raw.appRepo, sha: SHA, commitDate: '2026-12-09T10:11:12-06:00', files };
  await writeFile(join(dir, 'app.lock.json'), JSON.stringify(lock));
  return dir;
}

/** Builds `rawConfig` from `vendor` into a new directory, and returns each page's HTML. */
async function buildPages(rawConfig: unknown = raw, vendor?: string): Promise<Map<string, string>> {
  const out = await tempDir();
  await build(validateConfig(rawConfig, {}), vendor ?? (await fixtureVendor()), out);
  const tree = await readTree(out);
  return new Map([...tree].map(([path, bytes]) => [path, bytes.toString('utf8')]));
}

/** Asserts that building from `vendor` fails, matching `message`, and leaves `out` untouched. */
async function assertBuildFails(vendor: string, message: RegExp) {
  const out = await tempDir();
  await writeFile(join(out, 'previous.html'), 'from an earlier build');
  await assert.rejects(build(validateConfig(raw, {}), vendor, out), {
    name: 'BuildError',
    message,
  });
  assert.deepEqual(await readdir(out), ['previous.html']);
}

const page = (pages: Map<string, string>, path: string) => {
  const html = pages.get(path);
  assert.ok(html !== undefined, `${path} was not emitted: ${[...pages.keys()].join(', ')}`);
  return html;
};

describe('the build command', () => {
  test('`node src/build.ts` builds the site from site.config.ts and vendor/ with the SITE_ORIGIN override', async () => {
    const out = await tempDir();
    await run(process.execPath, ['src/build.ts', '--out', out], {
      cwd: root,
      env: { ...process.env, SITE_ORIGIN: 'https://localhost:8443', APP_ORIGIN: '' },
    });
    const index = await readFile(join(out, 'index.html'), 'utf8');
    assert.ok(index.includes('<link rel="canonical" href="https://localhost:8443/">'), index);
    assert.match(index, /<h1>Beer Die League<\/h1>/);
    const install = await readFile(join(out, 'docs/install/index.html'), 'utf8');
    assert.match(install, /<h1 id="install-guide">Install guide<\/h1>/);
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
});

describe('the landing page', () => {
  test('links Sign in to the app origin and shows the "Play in" card for a hosted league', async () => {
    const index = page(await buildPages(), 'index.html');
    assert.ok(index.includes('<a href="https://app.example.com/">Sign in</a>'), index);
    assert.ok(index.includes('Play in Example League'), index);
  });

  test('omits Sign in, the "Play in" card, and the app origin from every page when hostedLeague is null', async () => {
    for (const [path, html] of await buildPages({ ...raw, hostedLeague: null })) {
      assert.ok(!html.includes('Sign in'), path);
      assert.ok(!html.includes('Play in'), path);
      assert.ok(!html.includes('app.example.com'), path);
    }
  });

  test('escapes a hostile league name, and the page still passes the checks', async () => {
    const name = `<script>alert(1)</script>"'&`;
    const pages = await buildPages({ ...raw, hostedLeague: { ...raw.hostedLeague, name } });
    const index = page(pages, 'index.html');
    assert.ok(
      index.includes('Play in &lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;'),
      index,
    );
    assert.ok(!index.includes('<script'), index);
  });
});

describe('the doc pages', () => {
  test('renders each vendored doc as its own page, its # h1 the page’s <h1> and <title>', async () => {
    const pages = await buildPages();
    const guide = page(pages, 'docs/user-guide/index.html');
    assert.match(guide, /<h1 id="user-guide">User guide<\/h1>/);
    assert.match(guide, /<title>User guide · Beer Die League<\/title>/);
    assert.match(guide, /<link rel="canonical" href="https:\/\/example\.com\/docs\/user-guide\/">/);
    assert.match(page(pages, 'docs/install/index.html'), /<title>Install guide · Beer Die League</);
  });

  test('rewrites cross-doc links to the doc pages, and repo links to the pinned commit', async () => {
    const install = page(await buildPages(), 'docs/install/index.html');
    assert.ok(install.includes('<a href="/docs/user-guide/#joining-a-league">'), install);
    assert.ok(install.includes(`<a href="${raw.appRepo}/blob/${SHA}/compose.yaml">`), install);
  });

  test('the banner shows the 7-character SHA and the commit date from the lock', async () => {
    const pages = await buildPages();
    for (const path of ['docs/user-guide/index.html', 'docs/install/index.html']) {
      assert.ok(
        page(pages, path).includes(
          'From the app’s docs at commit <code>0123456</code> (2026-12-09).',
        ),
        path,
      );
    }
  });

  test('only the install guide’s banner names the repository’s copy on main as authoritative', async () => {
    const pages = await buildPages();
    const latest = `<a href="${raw.appRepo}/blob/main/docs/install.md">copy in the repository</a>`;
    assert.ok(page(pages, 'docs/install/index.html').includes(latest));
    assert.ok(!page(pages, 'docs/user-guide/index.html').includes('copy in the repository'));
  });

  test('every cross-doc anchor in the real synced app docs resolves', async () => {
    // The build's link check fails on any anchor that the slugger did not produce, so this
    // build passing is the regression test for the slugger against GitHub's.
    const pages = await buildPages(raw, VENDOR_DIR);
    assert.match(page(pages, 'docs/user-guide/index.html'), /href="\/docs\/install\/#[^"]+"/);
    assert.match(page(pages, 'docs/install/index.html'), /href="\/docs\/user-guide\/#[^"]+"/);
  });
});

describe('the 404 page', () => {
  test('is emitted as 404.html, with root-relative links to Home and to each doc page', async () => {
    const notFound = page(await buildPages(), '404.html');
    assert.match(notFound, /<h1>Page not found<\/h1>/);
    assert.match(notFound, /<title>Page not found · Beer Die League<\/title>/);
    for (const href of ['/', '/docs/user-guide/', '/docs/install/']) {
      assert.ok(notFound.includes(`<a href="${href}">`), `no link to ${href}: ${notFound}`);
    }
  });
});

describe('builds that fail', () => {
  test('a cross-doc link to a heading that is gone fails the build, naming the page', async () => {
    const guide = DOCS['docs/user-guide.md'].replace('## Joining a league', '## Signing up');
    await assertBuildFails(
      await fixtureVendor({ ...DOCS, 'docs/user-guide.md': guide }),
      /docs\/install\/index\.html: .*#joining-a-league/,
    );
  });

  test('a doc link that escapes the app repo fails the build, naming the vendored file', async () => {
    const install = `${DOCS['docs/install.md']}\n[secrets](../../etc/passwd)\n`;
    await assertBuildFails(
      await fixtureVendor({ ...DOCS, 'docs/install.md': install }),
      /vendor\/docs\/install\.md: .*escapes the app repo/,
    );
  });

  test('a hand-edited vendor file fails the build', async () => {
    const vendor = await fixtureVendor();
    await appendFile(join(vendor, 'docs/install.md'), '\nAn edit made by hand.\n');
    await assertBuildFails(vendor, /vendor\/docs\/install\.md: /);
  });

  test('a vendor/ whose lock lacks one of the docs fails the build', async () => {
    const { 'docs/install.md': _, ...guideOnly } = DOCS;
    await assertBuildFails(await fixtureVendor(guideOnly), /vendor\/docs\/install\.md: .*missing/);
  });

  test('a missing vendor/ fails the build and says how to restore it', async () => {
    await assertBuildFails(join(await tempDir(), 'vendor'), /npm run sync/);
  });

  test('a page that fails a check fails the build, naming the page, and leaves the output untouched', async () => {
    const out = await tempDir();
    await writeFile(join(out, 'previous.html'), 'from an earlier build');
    const pages = new Map([
      ['index.html', '<!doctype html><html lang="en"><h1>No head</h1></html>'],
    ]);
    await assert.rejects(writeSite(pages, out, raw.siteOrigin), {
      name: 'BuildError',
      message: /index\.html: /,
    });
    assert.deepEqual(await readdir(out), ['previous.html']);
  });
});

describe('output', () => {
  test('building twice gives byte-identical output', async () => {
    const config = validateConfig(raw, {});
    const vendor = await fixtureVendor();
    const [first, second] = [await tempDir(), await tempDir()];
    await build(config, vendor, first);
    await build(config, vendor, second);
    assert.deepEqual(await readTree(first), await readTree(second));
  });

  test('a build replaces whatever the output directory held before', async () => {
    const out = await tempDir();
    await writeFile(join(out, 'stale.html'), 'from an earlier build');
    await build(validateConfig(raw, {}), await fixtureVendor(), out);
    assert.deepEqual([...(await readTree(out)).keys()].sort(), [
      '404.html',
      'docs/install/index.html',
      'docs/user-guide/index.html',
      'index.html',
    ]);
  });
});
