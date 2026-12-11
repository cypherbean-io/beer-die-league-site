// What Caddy serves (SPEC §3.8, §5.3): headers, redirects, 404s, 405s, hidden dotfiles, and
// compression. compose.test.yaml mounts the probes that the build doesn't emit: dotfiles, and a
// stylesheet and a font under /assets/.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { compose, PAGES, request, SECURITY_HEADERS, type Response } from './support.ts';

const CSS = '/assets/probe.css';
const TTF = '/assets/probe.ttf';

function assertSecurityHeaders(response: Response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    assert.equal(response.headers[name], value, name);
  }
  assert.equal(response.headers.server, undefined, 'the Server header must be removed');
}

describe('security headers', () => {
  for (const path of PAGES) {
    test(`${path} returns 200 with the exact security headers and no Server header`, async () => {
      const response = await request(path);
      assert.equal(response.status, 200);
      assertSecurityHeaders(response);
    });
  }

  test('an asset gets the exact security headers and no Server header', async () => {
    assertSecurityHeaders(await request(CSS));
  });

  test('a 404 gets the exact security headers and no Server header', async () => {
    const response = await request('/nope');
    assert.equal(response.status, 404);
    assertSecurityHeaders(response);
  });

  test('an error other than 404 gets the exact security headers and no Server header', async () => {
    // file_server refuses a path with a NUL byte.
    const response = await request('/%00');
    assert.equal(response.status, 400);
    assertSecurityHeaders(response);
  });

  test('a 405 gets the exact security headers and no Server header', async () => {
    const response = await request('/', { method: 'POST' });
    assert.equal(response.status, 405);
    assertSecurityHeaders(response);
  });

  test('HSTS is absent for localhost', async () => {
    for (const path of [...PAGES, CSS, '/nope']) {
      const response = await request(path);
      assert.equal(response.headers['strict-transport-security'], undefined, path);
    }
  });
});

describe('caching', () => {
  test('/assets/* is cached as immutable for a year', async () => {
    for (const path of [CSS, TTF]) {
      const response = await request(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable', path);
    }
  });

  test('pages are revalidated on every use', async () => {
    for (const path of PAGES) {
      assert.equal((await request(path)).headers['cache-control'], 'no-cache', path);
    }
  });

  test('an error is revalidated on every use, even under /assets/', async () => {
    const errors = { '/nope': 404, '/assets/nope.css': 404, '/assets/%00': 400 };
    for (const [path, status] of Object.entries(errors)) {
      const response = await request(path);
      assert.equal(response.status, status, path);
      assert.equal(response.headers['cache-control'], 'no-cache', path);
    }
  });
});

describe('paths', () => {
  test('a page without its trailing slash redirects to it', async () => {
    for (const path of PAGES.filter((page) => page !== '/').map((page) => page.slice(0, -1))) {
      const response = await request(path);
      assert.equal(response.status, 308, path);
      assert.equal(response.headers.location, `${path}/`, path);
    }
  });

  test('a path with no file returns 404 with the 404 page as its body, at any depth', async () => {
    const notFound = await request('/404.html');
    assert.equal(notFound.status, 200);
    assert.match(notFound.body.toString(), /<h1>Page not found<\/h1>/);
    for (const path of ['/nope', '/docs/nope/deeper', '/nope.css']) {
      const response = await request(path);
      assert.equal(response.status, 404, path);
      assert.equal(response.headers['content-type'], 'text/html; charset=utf-8', path);
      assert.deepEqual(response.body, notFound.body, path);
    }
  });

  test('a directory with no index.html is a 404, not a listing', async () => {
    const response = await request('/assets/');
    assert.equal(response.status, 404);
    assert.match(response.body.toString(), /<h1>Page not found<\/h1>/);
  });

  test('dotfiles are hidden, however the path reaches them', async () => {
    // The probes are there to be found: without `hide`, these would be 200s.
    await compose(
      'exec',
      '-T',
      'site',
      'test',
      '-f',
      '/srv/.hidden',
      '-a',
      '-f',
      '/srv/.git/config',
    );
    const paths = [
      '/.hidden',
      '/.git',
      '/.git/config',
      '/.well-known/../.git',
      '/.well-known/../.git/config',
      '/%2egit/config',
    ];
    for (const path of paths) {
      const response = await request(path);
      assert.equal(response.status, 404, path);
      assert.ok(!response.body.toString().includes('probe'), path);
    }
  });
});

describe('methods', () => {
  test('GET and HEAD are allowed', async () => {
    assert.equal((await request('/', { method: 'GET' })).status, 200);
    assert.equal((await request('/', { method: 'HEAD' })).status, 200);
  });

  test('any other method returns 405', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      for (const path of ['/', '/nope']) {
        assert.equal((await request(path, { method })).status, 405, `${method} ${path}`);
      }
    }
  });
});

describe('compression', () => {
  const decoders = { zstd: zstdDecompressSync, gzip: gunzipSync };
  for (const [encoding, decode] of Object.entries(decoders)) {
    test(`${encoding} is negotiated for HTML, CSS, and TTF`, async () => {
      for (const path of ['/', CSS, TTF]) {
        const plain = await request(path);
        assert.equal(plain.headers['content-encoding'], undefined, path);
        const response = await request(path, { headers: { 'accept-encoding': encoding } });
        assert.equal(response.headers['content-encoding'], encoding, path);
        assert.match(String(response.headers.vary), /accept-encoding/i, path);
        assert.deepEqual(decode(response.body), plain.body, path);
      }
    });
  }
});
