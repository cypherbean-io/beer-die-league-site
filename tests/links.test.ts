import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { rewriteHref } from '../src/links.ts';
import { renderDoc } from '../src/markdown.ts';

const context = {
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
  sha: '0123456789abcdef0123456789abcdef01234567',
};
const blob = `${context.appRepo}/blob/${context.sha}`;

/** Asserts that `href` is refused with a problem matching `pattern`. */
function assertRefused(href: string, pattern: RegExp) {
  const result = rewriteHref(href, context);
  assert.ok('problem' in result, `expected a problem, got ${JSON.stringify(result)}`);
  assert.match(result.problem, pattern);
}

/** A one-paragraph doc's body, rendered. */
const body = (paragraph: string) => String(renderDoc(`# Doc\n\n${paragraph}\n`, context).body);

describe('the §3.5 link table', () => {
  test('leaves a same-page anchor unchanged', () => {
    assert.deepEqual(rewriteHref('#privacy', context), { href: '#privacy' });
  });

  test('points user-guide.md, with or without an anchor, at the user guide page', () => {
    assert.deepEqual(rewriteHref('user-guide.md', context), { href: '/docs/user-guide/' });
    assert.deepEqual(rewriteHref('user-guide.md#for-commissioners', context), {
      href: '/docs/user-guide/#for-commissioners',
    });
  });

  test('points install.md, with or without an anchor, at the install guide page', () => {
    assert.deepEqual(rewriteHref('install.md', context), { href: '/docs/install/' });
    assert.deepEqual(rewriteHref('install.md#4-create-the-league', context), {
      href: '/docs/install/#4-create-the-league',
    });
  });

  test('points any other relative path at the file in the app repo, at the pinned commit', () => {
    assert.deepEqual(rewriteHref('../compose.yaml', context), { href: `${blob}/compose.yaml` });
    assert.deepEqual(rewriteHref('plans/next.md#goals', context), {
      href: `${blob}/docs/plans/next.md#goals`,
    });
  });

  test('resolves a root-relative path from the app repo’s root, as GitHub does', () => {
    assert.deepEqual(rewriteHref('/compose.yaml', context), { href: `${blob}/compose.yaml` });
  });

  test('recognizes a cross-doc link however its path is spelled', () => {
    assert.deepEqual(rewriteHref('./install.md#backups', context), {
      href: '/docs/install/#backups',
    });
    assert.deepEqual(rewriteHref('../docs/user-guide.md', context), { href: '/docs/user-guide/' });
  });

  test('leaves https:, http:, and mailto: links unchanged', () => {
    for (const href of [
      'https://example.com/a?b=c#d',
      'http://localhost:8025',
      'mailto:someone@example.com',
    ]) {
      assert.deepEqual(rewriteHref(href, context), { href });
    }
  });

  test('renders a link that markdown-it’s validateLink refuses as text', () => {
    assert.equal(body('[x](vbscript:msgbox)'), '<p>[x](vbscript:msgbox)</p>\n');
  });
});

describe('links that fail the build', () => {
  test('refuses a relative path that escapes the app repo', () => {
    assertRefused('../../etc/passwd', /escapes the app repo/);
  });

  test('refuses an escape spelled with percent-encoded dots or backslashes', () => {
    assertRefused('%2e%2e/%2E%2E/etc/passwd', /escapes the app repo/);
    assertRefused('..\\..\\etc\\passwd', /escapes the app repo/);
  });

  test('refuses a protocol-relative URL', () => {
    assertRefused('//evil.example/x', /protocol-relative/);
    assertRefused('\\\\evil.example/x', /protocol-relative/);
  });

  test('refuses a scheme other than https:, http:, and mailto:', () => {
    assertRefused('ftp://example.com/file', /ftp:/);
  });
});

describe('links in a rendered doc', () => {
  test('renders javascript: and data: links as text, not links', () => {
    assert.equal(
      body('[x](javascript:alert(1)) [y](data:text/html,<b>hi</b>)'),
      '<p>[x](javascript:alert(1)) [y](data:text/html,&lt;b&gt;hi&lt;/b&gt;)</p>\n',
    );
  });

  test('keeps an autolink as a link', () => {
    assert.equal(
      body('Mail goes to Mailpit at <http://localhost:8025>.'),
      '<p>Mail goes to Mailpit at <a href="http://localhost:8025">http://localhost:8025</a>.</p>\n',
    );
  });

  test('rewrites a cross-doc link in place', () => {
    assert.equal(
      body('See the [install guide](install.md#requirements).'),
      '<p>See the <a href="/docs/install/#requirements">install guide</a>.</p>\n',
    );
  });

  test('reports a refused link as a problem naming it', () => {
    const doc = renderDoc('# Doc\n\nSee [this](../../etc/passwd).\n', context);
    assert.equal(doc.problems.length, 1, JSON.stringify(doc.problems));
    assert.match(doc.problems[0]!, /\.\.\/\.\.\/etc\/passwd/);
  });
});
