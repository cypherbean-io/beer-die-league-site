import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPages } from '../src/check.ts';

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
<main id="main"><h1>Heading</h1><p>Text.</p></main>
</body>
</html>
`;

/** Asserts that checking `html` as index.html reports exactly one problem, matching `pattern`. */
function assertOneProblem(html: string, pattern: RegExp) {
  const problems = checkPages(new Map([['index.html', html]]));
  assert.equal(problems.length, 1, `expected one problem, got ${JSON.stringify(problems)}`);
  assert.match(problems[0]!, /^index\.html: /);
  assert.match(problems[0]!, pattern);
}

test('accepts a well-formed page', () => {
  assert.deepEqual(checkPages(new Map([['index.html', page()]])), []);
});

test('reports a page whose <html> is not lang="en"', () => {
  assertOneProblem(page().replace('lang="en"', 'lang="de"'), /lang="en"/);
});

test('reports a page with no <h1>', () => {
  assertOneProblem(page().replace('<h1>Heading</h1>', '<p>Heading</p>'), /<h1>/);
});

test('reports a page with two <h1>s', () => {
  assertOneProblem(page().replace('<p>Text.</p>', '<h1>Again</h1>'), /<h1>/);
});

test('reports a page whose <title> is empty or only whitespace', () => {
  assertOneProblem(page(''), /<title>/);
  assertOneProblem(page('  '), /<title>/);
});

test('reports a page with no <title> at all', () => {
  assertOneProblem(page().replace('<title>Home</title>', ''), /<title>/);
});

test('reports a <title> already used by another page, naming both pages', () => {
  const problems = checkPages(
    new Map([
      ['index.html', page('Same')],
      ['host/index.html', page('Same')],
    ]),
  );
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.match(problems[0]!, /^host\/index\.html: .*index\.html/);
});

test('reports a page with no meta description', () => {
  assertOneProblem(page().replace(/<meta name="description"[^>]*>/, ''), /description/);
});

test('reports a page with no canonical link', () => {
  assertOneProblem(page().replace(/<link rel="canonical"[^>]*>/, ''), /canonical/);
});

for (const element of ['script', 'iframe', 'form', 'object']) {
  test(`reports a <${element}> element`, () => {
    assertOneProblem(
      page().replace('<p>Text.</p>', `<${element}></${element}>`),
      new RegExp(`<${element}>`),
    );
  });
}

test('reports an on* event handler attribute', () => {
  assertOneProblem(page().replace('<p>', '<p onclick="go()">'), /onclick/);
});

test('reports a style attribute', () => {
  assertOneProblem(page().replace('<p>', '<p style="color: red">'), /style/);
});

test('reports forbidden elements and attributes regardless of case', () => {
  assertOneProblem(page().replace('<p>Text.</p>', '<SCRIPT></SCRIPT>'), /script/i);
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
  assert.deepEqual(
    checkPages(new Map([['index.html', page().replace('<p>Text.</p>', prose)]])),
    [],
  );
});
