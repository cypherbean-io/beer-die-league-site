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
import { FEATURES, SCREENSHOTS } from '../src/content/landing.ts';
import { html } from '../src/html.ts';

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

/**
 * Small stand-ins for the app's two docs, linking to each other and into the app repo. The user
 * guide has a heading for each section that the landing, host, and privacy pages link to.
 */
const DOCS = {
  'docs/user-guide.md': `# User guide

To set up a server, see the [install guide](install.md#requirements).

## How a result gets counted

## Recording a game

## Corrections

### If the connection drops

## Joining a league

Pick a name.

## Seasons and teams

## Stats

## Members and the league log

## For commissioners

### Rules and settings

## Privacy
`,
  'docs/install.md': `# Install guide

## Requirements

Display names follow the [user guide](user-guide.md#joining-a-league).
See [compose.yaml](../compose.yaml).

### 4. Create the league
`,
};

/** A file under vendor/: its bytes, and for an image, the size the lock records. */
type MediaFile = { bytes: Buffer; width?: number; height?: number };

/**
 * Stand-ins for the synced fonts and screenshots. The build only hashes their bytes, and takes
 * each screenshot's size from the lock.
 */
const MEDIA: Record<string, MediaFile> = {
  'fonts/Barlow-Regular.ttf': { bytes: Buffer.from('Barlow 400') },
  'fonts/Barlow-SemiBold.ttf': { bytes: Buffer.from('Barlow 600') },
  'fonts/BarlowCondensed-Bold.ttf': { bytes: Buffer.from('Barlow Condensed 700') },
  ...Object.fromEntries(
    SCREENSHOTS.map(({ name }) => [
      `screenshots/${name}.png`,
      { bytes: Buffer.from(`${name} pixels`), width: 390, height: 844 },
    ]),
  ),
};

/** Writes a vendor/ holding `docs` and `media`, and a lock that matches them; returns its path. */
async function fixtureVendor(
  docs: Record<string, string> = DOCS,
  media: Record<string, MediaFile> = MEDIA,
): Promise<string> {
  const dir = await tempDir();
  const files: Record<string, { sha256: string; bytes: number; width?: number; height?: number }> =
    {};
  const all = [
    ...Object.entries(docs).map(([path, text]) => [path, { bytes: Buffer.from(text) }] as const),
    ...Object.entries(media),
  ];
  for (const [path, { bytes, ...size }] of all) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), bytes);
    files[path] = {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      ...size,
    };
  }
  const lock = { appRepo: raw.appRepo, sha: SHA, commitDate: '2026-12-09T10:11:12-06:00', files };
  await writeFile(join(dir, 'app.lock.json'), JSON.stringify(lock));
  return dir;
}

/** Builds `rawConfig` from `vendor` into a new directory, and returns every file's bytes. */
async function buildTree(rawConfig: unknown = raw, vendor?: string): Promise<Map<string, Buffer>> {
  const out = await tempDir();
  await build(validateConfig(rawConfig, {}), vendor ?? (await fixtureVendor()), out);
  return readTree(out);
}

/** Builds `rawConfig` from `vendor` into a new directory, and returns every file as text. */
async function buildPages(rawConfig: unknown = raw, vendor?: string): Promise<Map<string, string>> {
  const tree = await buildTree(rawConfig, vendor);
  return new Map([...tree].map(([path, bytes]) => [path, bytes.toString('utf8')]));
}

/** The pages SPEC §2 lists, as their files under the output directory, 404 last. */
const PAGES = [
  'index.html',
  'host/index.html',
  'docs/index.html',
  'docs/user-guide/index.html',
  'docs/install/index.html',
  'privacy/index.html',
  '404.html',
];

/** The hrefs of the <a>s in `markup`, in order. */
const hrefs = (markup: string) =>
  [...markup.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((m) => m[1]);

/** The markup from `open` up to the next `close`. */
function between(markup: string, open: string, close: string): string {
  const start = markup.indexOf(open);
  assert.ok(start !== -1, `no ${open} in: ${markup}`);
  return markup.slice(start, markup.indexOf(close, start));
}

/** `text` as html`…` escapes it, for matching interpolated text in a page. */
const escaped = (text: string) => String(html`${text}`);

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

describe('every page', () => {
  test('links the fingerprinted stylesheet, which the build emits, and the favicon', async () => {
    const pages = await buildPages();
    for (const path of PAGES) {
      const html = page(pages, path);
      const stylesheet = /<link rel="stylesheet" href="\/(assets\/site\.[0-9a-f]{8}\.css)">/.exec(
        html,
      );
      assert.ok(stylesheet, `${path} links no fingerprinted stylesheet`);
      assert.ok(pages.has(stylesheet[1]!), `${path}: ${stylesheet[1]} was not emitted`);
      assert.ok(html.includes('<link rel="icon" href="/favicon.svg" type="image/svg+xml">'), path);
    }
  });

  test('the header links Home, Docs, Host your own, GitHub, then Sign in', async () => {
    const pages = await buildPages();
    for (const path of PAGES) {
      assert.deepEqual(
        hrefs(between(page(pages, path), '<header', '</header>')),
        ['/', '/docs/', '/host/', raw.appRepo, 'https://app.example.com/'],
        path,
      );
    }
  });

  test('the header marks the current page’s link with aria-current', async () => {
    const pages = await buildPages();
    const current = (path: string) => [
      ...between(page(pages, path), '<header', '</header>').matchAll(/<a [^>]*aria-current/g),
    ];
    assert.match(current('host/index.html')[0]?.[0] ?? '', /href="\/host\/"/);
    assert.match(current('docs/index.html')[0]?.[0] ?? '', /href="\/docs\/"/);
    assert.equal(current('index.html').length, 0);
    assert.equal(current('docs/install/index.html').length, 0);
  });

  test('the footer links Docs, Host your own, Privacy, and GitHub, says MIT licensed, and carries the notice', async () => {
    const pages = await buildPages();
    for (const path of PAGES) {
      const footer = between(page(pages, path), '<footer', '</footer>');
      assert.deepEqual(hrefs(footer), ['/docs/', '/host/', '/privacy/', raw.appRepo], path);
      assert.ok(footer.includes('MIT licensed'), path);
      assert.ok(
        footer.includes(
          'Beer die is a drinking game. This site and the app are for adults of legal drinking ' +
            'age where you live. Play responsibly.',
        ),
        path,
      );
    }
  });
});

describe('the landing page', () => {
  test('links Sign in to the app origin and shows the "Play in" card for a hosted league', async () => {
    const index = page(await buildPages(), 'index.html');
    const header = between(index, '<header', '</header>');
    assert.ok(header.includes('<a class="sign-in" href="https://app.example.com/">Sign in</a>'));
    const card = between(index, '<h2 id="play">', '</section>');
    assert.ok(card.startsWith('<h2 id="play">Play in Example League</h2>'), card);
    assert.ok(card.includes('<a class="button" href="https://app.example.com/">Sign in</a>'), card);
    assert.ok(card.includes('Got an invite link? Open it directly.'), card);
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

  test('the "Run it for your league" card links Host your own to /host/, free and open source', async () => {
    const card = between(
      page(await buildPages(), 'index.html'),
      'Run it for your league',
      '</section>',
    );
    assert.ok(card.includes('<a class="button" href="/host/">Host your own</a>'), card);
    assert.ok(card.includes('Free and open source (MIT)'), card);
  });

  test('keeps the "Run it for your league" card when hostedLeague is null', async () => {
    const index = page(await buildPages({ ...raw, hostedLeague: null }), 'index.html');
    assert.ok(index.includes('Run it for your league'), index);
  });

  test('How it works, at #how, goes Record, then Confirm, then Counts', async () => {
    const how = between(page(await buildPages(), 'index.html'), '<h2 id="how">', '</section>');
    const steps = [...how.matchAll(/<h3>([^<]*)<\/h3>/g)].map((m) => m[1]);
    assert.deepEqual(steps, ['Record', 'Confirm', 'Counts']);
    assert.ok(how.includes('href="/docs/user-guide/#corrections"'), how);
  });

  test('every feature claim links to its section of the user guide', async () => {
    const index = page(await buildPages(), 'index.html');
    assert.ok(FEATURES.length > 0);
    for (const feature of FEATURES) {
      assert.match(feature.learnMore, /^\/docs\/user-guide\/#[a-z0-9-]+$/, feature.title);
      assert.ok(index.includes(`href="${feature.learnMore}"`), feature.learnMore);
    }
  });

  test('shows each screenshot from its fingerprinted asset, with the manifest’s alt and the lock’s size', async () => {
    const tree = await buildTree();
    const index = tree.get('index.html')!.toString();
    assert.ok(SCREENSHOTS.length > 0);
    for (const { name, alt } of SCREENSHOTS) {
      const img = new RegExp(
        `<img src="/(assets/${name}\\.[0-9a-f]{8}\\.png)" alt="([^"]*)" width="390" height="844"`,
      ).exec(index);
      assert.ok(img, `no <img> for ${name}: ${index}`);
      assert.equal(img[2], escaped(alt));
      assert.deepEqual(tree.get(img[1]!), MEDIA[`screenshots/${name}.png`]!.bytes);
    }
  });
});

describe('the host page', () => {
  test('sends readers to the install guide’s requirements and to GitHub Issues for support', async () => {
    const host = page(await buildPages(), 'host/index.html');
    assert.match(host, /<title>Host your own · Beer Die League<\/title>/);
    assert.ok(host.includes('href="/docs/install/#requirements"'), host);
    assert.ok(host.includes(`href="${raw.appRepo}/issues"`), host);
  });

  test('has Install guide and GitHub repo calls to action', async () => {
    const host = page(await buildPages(), 'host/index.html');
    assert.ok(host.includes('<a class="button" href="/docs/install/">Install guide</a>'), host);
    assert.ok(host.includes(`<a class="button secondary" href="${raw.appRepo}">GitHub repo</a>`));
  });
});

describe('the privacy page', () => {
  test('says what the site logs and for how long, and links to the app’s privacy section', async () => {
    const privacy = page(await buildPages(), 'privacy/index.html');
    assert.match(privacy, /<title>Privacy · Beer Die League<\/title>/);
    for (const phrase of [
      'No cookies',
      'the time of the request',
      'query string',
      'IP address',
      'five files of 10 MB',
    ]) {
      assert.ok(privacy.includes(phrase), phrase);
    }
    assert.ok(privacy.includes('href="/docs/user-guide/#privacy"'), privacy);
  });
});

describe('the docs index', () => {
  test('links the user guide for players and the install guide for self-hosters', async () => {
    const docs = page(await buildPages(), 'docs/index.html');
    assert.match(docs, /<title>Docs · Beer Die League<\/title>/);
    assert.ok(docs.includes('<a href="/docs/user-guide/">User guide</a>'), docs);
    assert.ok(docs.includes('<a href="/docs/install/">Install guide</a>'), docs);
    assert.ok(docs.includes('players and commissioners'), docs);
    assert.ok(docs.includes('self-hosters'), docs);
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
  test('is emitted as 404.html, with root-relative links to Home and Docs', async () => {
    const notFound = page(await buildPages(), '404.html');
    assert.match(notFound, /<h1>Page not found<\/h1>/);
    assert.match(notFound, /<title>Page not found · Beer Die League<\/title>/);
    const main = between(notFound, '<main', '</main>');
    assert.deepEqual(hrefs(main), ['/', '/docs/']);
  });
});

describe('assets', () => {
  test('emits the stylesheet, each font it names, and each screenshot under assets/, fingerprinted', async () => {
    const tree = await buildTree();
    const assets = [...tree.keys()].filter((path) => path.startsWith('assets/')).sort();
    const names = [
      'Barlow-Regular.ttf',
      'Barlow-SemiBold.ttf',
      'BarlowCondensed-Bold.ttf',
      ...SCREENSHOTS.map(({ name }) => `${name}.png`),
      'site.css',
    ];
    assert.deepEqual(
      assets.map((path) => path.replace(/^assets\/(.*)\.[0-9a-f]{8}(\.[a-z]+)$/, '$1$2')).sort(),
      names.sort(),
    );
    for (const [path, { bytes }] of Object.entries(MEDIA)) {
      const name = path
        .split('/')
        .at(-1)!
        .replace(/\.[a-z]+$/, '');
      const emitted = assets.find((asset) => asset.startsWith(`assets/${name}.`));
      assert.deepEqual(tree.get(emitted!), bytes, path);
    }
  });

  test('the stylesheet names each font by its fingerprinted asset, and declares font-display: swap', async () => {
    const tree = await buildTree();
    const css = [...tree].find(([path]) => /^assets\/site\.[0-9a-f]{8}\.css$/.test(path))![1];
    const urls = [...css.toString().matchAll(/url\(['"]?([^'")]*)['"]?\)/g)].map((m) => m[1]!);
    assert.equal(urls.length, 3, css.toString());
    for (const url of urls) {
      assert.match(url, /^\/assets\/Barlow[A-Za-z-]*\.[0-9a-f]{8}\.ttf$/);
      assert.ok(tree.has(url.slice(1)), `${url} was not emitted`);
    }
    assert.equal(css.toString().match(/font-display: swap/g)?.length, 3);
  });

  test('a changed font gets a new name, and so does the stylesheet that names it', async () => {
    const before = [...(await buildTree()).keys()];
    const font = { bytes: Buffer.from('Barlow 400, hinted') };
    const after = [
      ...(
        await buildTree(
          raw,
          await fixtureVendor(DOCS, { ...MEDIA, 'fonts/Barlow-Regular.ttf': font }),
        )
      ).keys(),
    ];
    const changed = after.filter((path) => !before.includes(path)).sort();
    assert.equal(changed.length, 2, JSON.stringify(changed));
    assert.match(changed[0]!, /^assets\/Barlow-Regular\./);
    assert.match(changed[1]!, /^assets\/site\./);
  });

  test('favicon.svg is emitted at the root from static/', async () => {
    const tree = await buildTree();
    assert.deepEqual(tree.get('favicon.svg'), await readFile(join(root, 'static/favicon.svg')));
  });
});

describe('robots.txt and sitemap.xml', () => {
  test('robots.txt allows every crawler everything and names the sitemap', async () => {
    assert.equal(
      page(await buildPages(), 'robots.txt'),
      'User-agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n',
    );
  });

  test('sitemap.xml lists exactly the pages, by canonical URL, without the 404 page or lastmod', async () => {
    const sitemap = page(await buildPages(), 'sitemap.xml');
    assert.ok(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'), sitemap);
    assert.ok(sitemap.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
    const locs = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    assert.deepEqual(locs, [
      'https://example.com/',
      'https://example.com/host/',
      'https://example.com/docs/',
      'https://example.com/docs/user-guide/',
      'https://example.com/docs/install/',
      'https://example.com/privacy/',
    ]);
    assert.ok(!sitemap.includes('lastmod'), sitemap);
  });

  test('sitemap.xml uses the SITE_ORIGIN override', async () => {
    const out = await tempDir();
    await build(
      validateConfig(raw, { SITE_ORIGIN: 'https://localhost:8443' }),
      await fixtureVendor(),
      out,
    );
    const sitemap = await readFile(join(out, 'sitemap.xml'), 'utf8');
    assert.ok(sitemap.includes('<loc>https://localhost:8443/host/</loc>'), sitemap);
    const robots = await readFile(join(out, 'robots.txt'), 'utf8');
    assert.ok(robots.includes('Sitemap: https://localhost:8443/sitemap.xml'), robots);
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

  test('a landing feature whose user-guide heading is gone fails the build, naming index.html', async () => {
    const guide = DOCS['docs/user-guide.md'].replace('## Stats\n', '## Numbers\n');
    await assertBuildFails(
      await fixtureVendor({ ...DOCS, 'docs/user-guide.md': guide }),
      /index\.html: .*\/docs\/user-guide\/#stats/,
    );
  });

  test('a vendor/ without one of the screenshots fails the build, naming it', async () => {
    const { name } = SCREENSHOTS[0]!;
    const { [`screenshots/${name}.png`]: _, ...rest } = MEDIA;
    await assertBuildFails(
      await fixtureVendor(DOCS, rest),
      new RegExp(`vendor/screenshots/${name}\\.png: .*missing`),
    );
  });

  test('a screenshot whose lock entry has no width and height fails the build', async () => {
    const { name } = SCREENSHOTS[0]!;
    const path = `screenshots/${name}.png`;
    await assertBuildFails(
      await fixtureVendor(DOCS, { ...MEDIA, [path]: { bytes: MEDIA[path]!.bytes } }),
      new RegExp(`vendor/screenshots/${name}\\.png: .*width and height`),
    );
  });

  test('a vendor/ without a font that the stylesheet names fails the build', async () => {
    const { 'fonts/Barlow-SemiBold.ttf': _, ...rest } = MEDIA;
    await assertBuildFails(
      await fixtureVendor(DOCS, rest),
      /src\/styles\/site\.css: .*fonts\/Barlow-SemiBold\.ttf/,
    );
  });

  test('a page with an <img> that has no alt fails the build, naming the page', async () => {
    const out = await tempDir();
    const valid = page(await buildPages(), 'privacy/index.html');
    const pages = new Map([
      [
        'privacy/index.html',
        valid.replace('</h1>', '</h1><img src="/a.png" width="1" height="1">'),
      ],
      ['a.png', 'pixels'],
    ]);
    await assert.rejects(writeSite(pages, out, raw.siteOrigin), {
      name: 'BuildError',
      message: /privacy\/index\.html: <img> "\/a\.png".*alt/,
    });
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
    const files = [...(await readTree(out)).keys()];
    assert.deepEqual(
      files.filter((path) => !path.startsWith('assets/')).sort(),
      [...PAGES, 'favicon.svg', 'robots.txt', 'sitemap.xml'].sort(),
    );
    assert.ok(!files.includes('stale.html'));
  });
});
