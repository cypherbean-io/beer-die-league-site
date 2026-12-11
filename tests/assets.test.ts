import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { fingerprint, rewriteCssUrls } from '../src/assets.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('fingerprint', () => {
  test('names a file assets/<name>.<first 8 hex of its SHA-256>.<ext>', () => {
    const hash = createHash('sha256').update('glyphs').digest('hex').slice(0, 8);
    assert.equal(
      fingerprint('Barlow-Regular.ttf', bytes('glyphs')),
      `assets/Barlow-Regular.${hash}.ttf`,
    );
  });

  test('gives the same bytes the same name', () => {
    assert.equal(fingerprint('site.css', bytes('a{}')), fingerprint('site.css', bytes('a{}')));
  });

  test('gives changed bytes a new name', () => {
    assert.notEqual(fingerprint('site.css', bytes('a{}')), fingerprint('site.css', bytes('b{}')));
  });
});

describe('rewriteCssUrls', () => {
  const urls = new Map([
    ['fonts/Barlow-Regular.ttf', '/assets/Barlow-Regular.0123abcd.ttf'],
    ['fonts/Barlow-SemiBold.ttf', '/assets/Barlow-SemiBold.4567cdef.ttf'],
  ]);
  const resolve = (url: string) => urls.get(url);

  test('rewrites each url() naming a known file, quoted or not, to its fingerprinted name', () => {
    const css = `a { src: url('fonts/Barlow-Regular.ttf'); }
b { src: url("fonts/Barlow-SemiBold.ttf") format("truetype"); }
c { src: url( fonts/Barlow-Regular.ttf ); }
`;
    assert.deepEqual(rewriteCssUrls(css, resolve), {
      css: `a { src: url('/assets/Barlow-Regular.0123abcd.ttf'); }
b { src: url("/assets/Barlow-SemiBold.4567cdef.ttf") format("truetype"); }
c { src: url( /assets/Barlow-Regular.0123abcd.ttf ); }
`,
      problems: [],
    });
  });

  test('rewrites only the url itself, even when its name also spells part of "url("', () => {
    const short = (url: string) => (url === 'u' ? '/assets/u.0123abcd' : undefined);
    assert.deepEqual(rewriteCssUrls('a { src: url(u); }', short), {
      css: 'a { src: url(/assets/u.0123abcd); }',
      problems: [],
    });
  });

  test('reports a url() that names no known file, and leaves it as it was', () => {
    const css = 'a { background: url("https://evil.example/p.png"); }';
    assert.deepEqual(rewriteCssUrls(css, resolve), {
      css,
      problems: ['url "https://evil.example/p.png" names no file that the build emits'],
    });
  });

  test('leaves a stylesheet with no url() byte for byte as it was', () => {
    const css = ':root { --accent: #c6f432; }\n/* a comment */\n';
    assert.deepEqual(rewriteCssUrls(css, resolve), { css, problems: [] });
  });
});
