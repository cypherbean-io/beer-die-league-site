import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fromMarkdown, html, SafeHtml } from '../src/html.ts';

const hostile = `<script>alert(1)</script>"'&`;
const escaped = '&lt;script&gt;alert(1)&lt;/script&gt;&quot;&#39;&amp;';

test('escapes an interpolated string in text', () => {
  assert.equal(String(html`<p>${hostile}</p>`), `<p>${escaped}</p>`);
});

test('escapes an interpolated string in an attribute', () => {
  assert.equal(String(html`<a title="${hostile}">x</a>`), `<a title="${escaped}">x</a>`);
});

test('passes SafeHtml from a nested html`…` through untouched', () => {
  const inner = html`<em>${'a & b'}</em>`;
  assert.equal(String(html`<p>${inner}</p>`), '<p><em>a &amp; b</em></p>');
});

test('renders null, undefined, and false as nothing', () => {
  assert.equal(String(html`<p>${null}${undefined}${false}</p>`), '<p></p>');
});

test('renders a finite number as its decimal text', () => {
  assert.equal(
    String(html`<img width="${390}" height="${84.5}">`),
    '<img width="390" height="84.5">',
  );
});

test('renders an array item by item, each by the rules for its own type', () => {
  const items = ['<a>', html`<li>b</li>`, null, [1, 2]];
  assert.equal(String(html`<ul>${items}</ul>`), '<ul>&lt;a&gt;<li>b</li>12</ul>');
});

for (const [what, value] of [
  ['true', true],
  ['a plain object', {}],
  ['NaN', NaN],
  ['Infinity', Infinity],
] as const) {
  test(`refuses to interpolate ${what}`, () => {
    assert.throws(() => html`${value}`, TypeError);
  });
}

test('SafeHtml cannot be constructed outside html`…`', () => {
  assert.throws(() => new SafeHtml('<script>alert(1)</script>'), TypeError);
});

test('fromMarkdown passes markdown-it’s output through untouched', () => {
  assert.equal(
    String(html`<div>${fromMarkdown('<p>a &amp; b</p>')}</div>`),
    '<div><p>a &amp; b</p></div>',
  );
});

test('only src/markdown.ts mints SafeHtml from raw markup, through fromMarkdown', async () => {
  const root = join(import.meta.dirname, '..');
  const callers: string[] = [];
  for (const dir of ['src', 'scripts']) {
    for (const file of await readdir(join(root, dir), { recursive: true })) {
      if (!file.endsWith('.ts')) continue;
      const path = `${dir}/${file}`;
      if ((await readFile(join(root, path), 'utf8')).includes('fromMarkdown')) callers.push(path);
    }
  }
  assert.deepEqual(callers.sort(), ['src/html.ts', 'src/markdown.ts']);
});
