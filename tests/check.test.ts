import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { checkSite, checkVendor, type VendorCheck } from '../src/check.ts';

const ORIGIN = 'https://example.com';

/** A page that passes every check. Each test breaks it in one way. */
const page = (title = 'Home') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="What this page is about.">
<link rel="canonical" href="https://example.com/">
</head>
<body>
<a href="#main">Skip to content</a> <a href="/">Home</a> <a href="https://github.com/o/r">GitHub</a>
<main id="main"><h1>Heading</h1><p>Text.</p></main>
</body>
</html>
`;

/** The index page with its paragraph replaced by `markup`. */
const pageWith = (markup: string) => page().replace('<p>Text.</p>', markup);

/** Checks `files`, given as path → content, as the site at ORIGIN. */
const check = (files: Record<string, string>) => checkSite(new Map(Object.entries(files)), ORIGIN);

/** Asserts that checking `html` as index.html reports exactly one problem, matching `pattern`. */
function assertOneProblem(html: string, pattern: RegExp) {
  const problems = check({ 'index.html': html });
  assert.equal(problems.length, 1, `expected one problem, got ${JSON.stringify(problems)}`);
  assert.match(problems[0]!, /^index\.html: /);
  assert.match(problems[0]!, pattern);
}

test('accepts a well-formed page', () => {
  assert.deepEqual(check({ 'index.html': page() }), []);
});

describe('2. page structure', () => {
  test('reports a page whose <html> is not lang="en"', () => {
    assertOneProblem(page().replace('lang="en"', 'lang="de"'), /lang="en"/);
  });

  test('reports a page with no <h1>', () => {
    assertOneProblem(page().replace('<h1>Heading</h1>', '<p>Heading</p>'), /<h1>/);
  });

  test('reports a page with two <h1>s', () => {
    assertOneProblem(pageWith('<h1>Again</h1>'), /<h1>/);
  });

  test('reports a page whose <title> is empty or only whitespace', () => {
    assertOneProblem(page(''), /<title>/);
    assertOneProblem(page('  '), /<title>/);
  });

  test('reports a page with no <title> at all', () => {
    assertOneProblem(page().replace('<title>Home</title>', ''), /<title>/);
  });

  test('reports a <title> already used by another page, naming both pages', () => {
    const problems = check({ 'index.html': page('Same'), 'host/index.html': page('Same') });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /^host\/index\.html: .*index\.html/);
  });

  test('reports a page with no meta description', () => {
    assertOneProblem(page().replace(/<meta name="description"[^>]*>/, ''), /description/);
  });

  test('reports a page with no canonical link', () => {
    assertOneProblem(page().replace(/<link rel="canonical"[^>]*>/, ''), /canonical/);
  });
});

describe('3. nothing that runs script or needs unsafe-inline', () => {
  for (const element of ['script', 'iframe', 'form', 'object']) {
    test(`reports a <${element}> element`, () => {
      assertOneProblem(pageWith(`<${element}></${element}>`), new RegExp(`<${element}>`));
    });
  }

  test('reports an on* event handler attribute', () => {
    assertOneProblem(page().replace('<p>', '<p onclick="go()">'), /onclick/);
  });

  test('reports a style attribute', () => {
    assertOneProblem(page().replace('<p>', '<p style="color: red">'), /style/);
  });

  test('reports forbidden elements and attributes regardless of case', () => {
    assertOneProblem(pageWith('<SCRIPT></SCRIPT>'), /script/i);
    assertOneProblem(page().replace('<p>', '<p OnClick="go()">'), /onclick/i);
  });

  test('finds an attribute after a quoted value that contains ">"', () => {
    assertOneProblem(page().replace('<p>', '<p title="a > b" onclick="go()">'), /onclick/);
  });

  test('reports a malformed tag it cannot scan, rather than skipping it', () => {
    assertOneProblem(page().replace('<p>', '<p title="unclosed onclick=go()>'), /malformed/);
  });

  test('ignores attribute-like and escaped tag-like text outside tags', () => {
    const prose = '<p>Write onclick=go() or style=bold, or &lt;script&gt;.</p>';
    assert.deepEqual(check({ 'index.html': pageWith(prose) }), []);
  });
});

describe('1. internal links', () => {
  const install = page('Install').replace('<p>Text.</p>', '<h2 id="requirements">R</h2>');

  test('accepts links to emitted pages and to anchors on them, ignoring any query', () => {
    const links = '<a href="/docs/install/">I</a> <a href="/docs/install/?v=1#requirements">R</a>';
    assert.deepEqual(
      check({ 'index.html': pageWith(links), 'docs/install/index.html': install }),
      [],
    );
  });

  test('reports a link to a page that is not emitted', () => {
    assertOneProblem(pageWith('<a href="/docs/">Docs</a>'), /"\/docs\/".*not an emitted file/);
  });

  test('reports a link to a directory without its trailing slash', () => {
    const problems = check({
      'index.html': pageWith('<a href="/docs/install">I</a>'),
      'docs/install/index.html': install,
    });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /^index\.html: .*"\/docs\/install"/);
  });

  test('reports a link to an anchor that the page it points at lacks', () => {
    const problems = check({
      'index.html': pageWith('<a href="/docs/install/#gone">Gone</a>'),
      'docs/install/index.html': install,
    });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /^index\.html: .*#gone.*docs\/install\/index\.html/);
  });

  test('reports a same-page anchor with no matching id', () => {
    assertOneProblem(pageWith('<a href="#nowhere">Gone</a>'), /#nowhere/);
  });

  test('matches a percent-encoded anchor to its id', () => {
    const markup = '<h2 id="über">Ü</h2><a href="#%C3%BCber">Ü</a>';
    assert.deepEqual(check({ 'index.html': pageWith(markup) }), []);
  });

  test('reports an href that is relative to the page rather than starting with / or #', () => {
    assertOneProblem(pageWith('<a href="docs/">Docs</a>'), /"docs\/".*must start with/);
  });

  test('reports an href whose scheme is not https:, http:, or mailto:', () => {
    assertOneProblem(pageWith('<a href="javascript:alert(1)">x</a>'), /javascript:/);
    assertOneProblem(pageWith('<a href="&#106;avascript:alert(1)">x</a>'), /javascript:/);
  });

  test('reports a protocol-relative href', () => {
    assertOneProblem(pageWith('<a href="//evil.example/">x</a>'), /protocol-relative/);
  });

  test('reports an id used twice on one page', () => {
    assertOneProblem(pageWith('<h2 id="main">Main</h2>'), /id "main".*more than once/);
  });
});

describe('4. images', () => {
  /** The index page showing one <img> with `attrs`. */
  const img = (attrs: string) => pageWith(`<img src="/assets/a.png" ${attrs}>`);

  test('accepts an <img> with a non-empty alt, a width, and a height', () => {
    const markup = img('alt="The Home screen" width="780" height="1688"');
    assert.deepEqual(check({ 'index.html': markup }), []);
  });

  test('reports an <img> with no alt, naming its src', () => {
    assertOneProblem(img('width="1" height="1"'), /<img> "\/assets\/a\.png".*alt/);
  });

  test('reports an <img> whose alt is empty or only whitespace', () => {
    assertOneProblem(img('alt="" width="1" height="1"'), /alt/);
    assertOneProblem(img('alt="  " width="1" height="1"'), /alt/);
  });

  test('reports an <img> with no width', () => {
    assertOneProblem(img('alt="x" height="1"'), /width/);
  });

  test('reports an <img> with no height', () => {
    assertOneProblem(img('alt="x" width="1"'), /height/);
  });

  test('reports a width or height that is not a positive whole number of pixels', () => {
    assertOneProblem(img('alt="x" width="100%" height="1"'), /width/);
    assertOneProblem(img('alt="x" width="1" height="0"'), /height/);
    assertOneProblem(img('alt="x" width="1.5" height="1"'), /width/);
  });

  test('reports an <IMG> regardless of case', () => {
    assertOneProblem(pageWith('<IMG SRC="/assets/a.png" WIDTH="1" HEIGHT="1">'), /alt/);
  });
});

describe('files given as bytes', () => {
  test('reads pages and stylesheets given as bytes, and takes other files only as link targets', () => {
    const files = new Map<string, string | Uint8Array>([
      ['index.html', Buffer.from(pageWith('<a href="/assets/a.ttf">Font</a>'))],
      ['assets/site.css', Buffer.from('a { background: url("https://evil.example/p.png"); }')],
      ['assets/a.ttf', new Uint8Array([0, 1, 0, 0])],
    ]);
    assert.deepEqual(checkSite(files, ORIGIN), [
      'assets/site.css: url "https://evil.example/p.png" is not same-origin',
    ]);
  });
});

describe('emitted files other than pages and stylesheets', () => {
  /** Checks a valid index.html alongside one more file, at `path`, holding `content`. */
  const checkWith = (path: string, content: string | Uint8Array) =>
    checkSite(
      new Map([
        ['index.html', page()],
        [path, content],
      ]),
      ORIGIN,
    );

  test('accepts the site’s own favicon', async () => {
    const favicon = await readFile(join(import.meta.dirname, '..', 'static/favicon.svg'), 'utf8');
    assert.deepEqual(checkWith('favicon.svg', favicon), []);
  });

  test('reports a <script> or an on*= attribute in an SVG, which can run script when opened', () => {
    assert.deepEqual(checkWith('favicon.svg', '<svg><script>alert(1)</script></svg>'), [
      'favicon.svg: must not contain <script>',
    ]);
    const onload = checkWith('favicon.svg', '<svg onload="alert(1)"></svg>');
    assert.equal(onload.length, 1, JSON.stringify(onload));
    assert.match(onload[0]!, /^favicon\.svg: .*onload/);
  });

  test('reports a cross-origin resource in an SVG', () => {
    const svg = '<svg><image href="https://evil.example/x.png"/></svg>';
    const problems = checkWith('favicon.svg', svg);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /^favicon\.svg: .*evil\.example.*not same-origin/);
  });

  test('reports a <script> in an XML file', () => {
    const xml = '<?xml version="1.0"?>\n<urlset><script>alert(1)</script></urlset>\n';
    assert.deepEqual(checkWith('sitemap.xml', xml), ['sitemap.xml: must not contain <script>']);
  });

  test('accepts fonts, PNGs, and text files, which cannot run script', () => {
    for (const path of ['assets/a.ttf', 'assets/a.png', 'robots.txt']) {
      assert.deepEqual(checkWith(path, new Uint8Array([0, 1, 0, 0])), [], path);
    }
  });

  test('reports a file of a type that the checks neither scan nor know to be inert', () => {
    for (const path of ['assets/app.js', 'page.htm', 'feed.xhtml', 'LICENSE']) {
      const problems = checkWith(path, 'alert(1)');
      assert.equal(problems.length, 1, `${path}: ${JSON.stringify(problems)}`);
      assert.match(problems[0]!, new RegExp(`^${path.replace('.', '\\.')}: .*type`));
    }
  });
});

describe('5. same-origin resources', () => {
  test('reports a cross-origin <link href>', () => {
    const stylesheet = '<link rel="stylesheet" href="https://cdn.example/site.css">';
    assertOneProblem(page().replace('</head>', `${stylesheet}\n</head>`), /cdn\.example/);
  });

  for (const src of [
    'https://evil.example/p.png',
    '//evil.example/p.png',
    'data:image/png;base64,AAAA',
  ]) {
    test(`reports a cross-origin src: ${src}`, () => {
      assertOneProblem(
        pageWith(`<img src="${src}" alt="x" width="1" height="1">`),
        /not same-origin/,
      );
    });
  }

  test('reports a cross-origin srcset candidate', () => {
    const img =
      '<img src="/a.png" srcset="/a.png 1x, https://evil.example/a.png 2x" alt="x" width="1" height="1">';
    assertOneProblem(pageWith(img), /evil\.example/);
  });

  test('accepts an <a> that points off-site, and URLs on the site’s own origin', () => {
    const markup =
      '<a href="https://elsewhere.example/">x</a><img src="https://example.com/a.png" alt="x" width="1" height="1">';
    assert.deepEqual(check({ 'index.html': pageWith(markup) }), []);
  });

  test('reports a cross-origin xlink:href', () => {
    const svg = '<svg><image xlink:href="https://evil.example/p.png"></image></svg>';
    assertOneProblem(pageWith(svg), /xlink:href.*evil\.example/);
  });

  test('reports a repeated attribute, which browsers read the first of', () => {
    const img = '<img src="https://evil.example/p.png" src="/ok.png" alt="x" width="1" height="1">';
    assertOneProblem(pageWith(img), /more than one src/);
  });

  test('decodes character references before judging a URL', () => {
    assertOneProblem(
      pageWith('<img src="&#x2F;&#x2F;evil.example/p.png" alt="x" width="1" height="1">'),
      /evil/,
    );
  });

  test('reports an attribute value with a character reference it cannot read', () => {
    assertOneProblem(
      pageWith('<img src="&sol;&sol;evil.example/p.png" alt="x" width="1" height="1">'),
      /cannot read/,
    );
  });

  test('reports a cross-origin url() in a stylesheet', () => {
    const problems = check({
      'index.html': page(),
      'assets/site.css': 'main { background: url("https://evil.example/p.png"); }',
    });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /^assets\/site\.css: .*evil\.example/);
  });

  test('reports a cross-origin @import in a stylesheet', () => {
    const css = '@import "https://evil.example/more.css";';
    const problems = check({ 'index.html': page(), 'assets/site.css': css });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /^assets\/site\.css: .*evil\.example/);
  });

  test('reports a url() with a CSS escape it cannot read', () => {
    const css = 'main { background: url(\\68ttps://evil.example/p.png); }';
    const problems = check({ 'index.html': page(), 'assets/site.css': css });
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.match(problems[0]!, /cannot read/);
  });

  test('accepts same-origin url()s in a stylesheet, quoted or not', () => {
    const css = `@font-face { src: url(/assets/a.ttf); }\nmain { background: url('b.png'); }`;
    assert.deepEqual(check({ 'index.html': page(), 'assets/site.css': css }), []);
  });
});

describe('6. vendor/ against its lock', () => {
  const appRepo = 'https://github.com/cypherbean-io/beer-die-league';
  const contents: Record<string, string> = {
    'docs/install.md': '# Install guide\n',
    'fonts/OFL.txt': 'SIL Open Font License\n',
  };
  const lock = {
    appRepo,
    sha: '0123456789abcdef0123456789abcdef01234567',
    commitDate: '2026-12-09T10:11:12-06:00',
    files: Object.fromEntries(
      Object.entries(contents).map(([path, text]) => [
        path,
        {
          sha256: createHash('sha256').update(text).digest('hex'),
          bytes: Buffer.byteLength(text),
        },
      ]),
    ),
  };

  /** vendor/'s files as path → bytes: `contents` plus `lockJson` as app.lock.json. */
  const vendor = (files = contents, lockJson: unknown = lock) =>
    new Map<string, Uint8Array>([
      ...Object.entries(files).map(([path, text]) => [path, Buffer.from(text)] as const),
      ['app.lock.json', Buffer.from(JSON.stringify(lockJson))],
    ]);

  /** Asserts that the check fails with exactly one problem, matching `pattern`. */
  function assertOneVendorProblem(result: VendorCheck, pattern: RegExp) {
    assert.ok(!result.ok, 'expected the check to fail');
    assert.equal(result.problems.length, 1, JSON.stringify(result.problems));
    assert.match(result.problems[0]!, pattern);
  }

  test('accepts files that match the lock, and returns the lock', () => {
    assert.deepEqual(checkVendor(vendor(), appRepo), { ok: true, lock });
  });

  test('reports a file edited by hand, whose hash no longer matches', () => {
    const edited = { ...contents, 'docs/install.md': '# Install guide, edited\n' };
    assertOneVendorProblem(checkVendor(vendor(edited), appRepo), /^vendor\/docs\/install\.md: /);
  });

  test('reports a file that the lock lists and vendor/ lacks', () => {
    const { 'fonts/OFL.txt': _, ...rest } = contents;
    assertOneVendorProblem(
      checkVendor(vendor(rest), appRepo),
      /^vendor\/fonts\/OFL\.txt: .*missing/,
    );
  });

  test('reports a file in vendor/ that the lock does not list', () => {
    const added = { ...contents, 'docs/extra.md': '# Extra\n' };
    assertOneVendorProblem(
      checkVendor(vendor(added), appRepo),
      /^vendor\/docs\/extra\.md: .*not in vendor\/app\.lock\.json/,
    );
  });

  test('reports a missing lock', () => {
    const files = vendor();
    files.delete('app.lock.json');
    assertOneVendorProblem(checkVendor(files, appRepo), /app\.lock\.json.*missing/);
  });

  test('reports a lock that is not valid JSON', () => {
    const files = vendor();
    files.set('app.lock.json', Buffer.from('{ "sha": '));
    assertOneVendorProblem(checkVendor(files, appRepo), /app\.lock\.json.*JSON/);
  });

  test('reports a lock field with the wrong shape, naming the field', () => {
    assertOneVendorProblem(
      checkVendor(vendor(contents, { ...lock, sha: 'abc1234' }), appRepo),
      /sha/,
    );
  });

  test('reports a lock for a different app repo than site.config.ts names', () => {
    const other = { ...lock, appRepo: 'https://github.com/someone/fork' };
    assertOneVendorProblem(checkVendor(vendor(contents, other), appRepo), /appRepo.*someone\/fork/);
  });
});
