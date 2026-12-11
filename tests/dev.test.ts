import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test, type TestContext } from 'node:test';
import { createDevServer, rebuilds, watchSources } from '../scripts/dev.ts';

const tempDirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bdl-dev-'));
  tempDirs.push(dir);
  return dir;
}
after(() => Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }))));

type Response = { status: number; headers: IncomingHttpHeaders; body: string };

/**
 * Sends one request to `server` and reads the whole response. Unlike fetch, it sends `path`
 * exactly as given, without resolving dot segments. Its Host is 127.0.0.1:<port> unless
 * `headers` gives another.
 */
function send(
  server: Server,
  path: string,
  method = 'GET',
  headers: Record<string, string> = {},
): Promise<Response> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const options = { host: '127.0.0.1', port, path, method, headers, agent: false };
    const req = request(options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Writes `head`, a request exactly as given, to `server` over a raw socket, and returns the whole
 * response once the server closes the connection, which `head` must ask it to.
 */
function sendRaw(server: Server, head: string): Promise<string> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(head));
    let response = '';
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => (response += chunk));
    socket.on('error', reject);
    socket.on('close', () => resolve(response));
  });
}

describe('the dev server', () => {
  const HOME = '<h1>Home</h1>';
  const DOCS = '<h1>Docs</h1>';
  const NOT_FOUND = '<h1>Not found</h1>';
  /** A file beside dist/, which no request may reach. */
  const SECRET = '{"name": "outside dist/"}';
  let server: Server;

  before(async () => {
    const site = await tempDir();
    const dist = join(site, 'dist');
    await mkdir(join(dist, 'docs'), { recursive: true });
    await writeFile(join(dist, 'index.html'), HOME);
    await writeFile(join(dist, 'docs', 'index.html'), DOCS);
    await writeFile(join(dist, '404.html'), NOT_FOUND);
    await writeFile(join(dist, 'site.css'), 'a{}');
    await writeFile(join(site, 'package.json'), SECRET);
    // The build never writes a symlink, but one made by hand mustn't lead out of dist/ either.
    await symlink(join('..', 'package.json'), join(dist, 'link.json'));
    await symlink('..', join(dist, 'up'));
    server = createDevServer(dist);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  for (const path of [
    '/../package.json',
    '/docs/../../package.json',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/%2e%2e%2fpackage.json',
    '/docs/..%2F..%2Fpackage.json',
    '/%2fdocs%2f..%2f..%2fpackage.json',
  ]) {
    test(`returns 404 for ${path}, which leaves dist/`, async () => {
      const response = await send(server, path);
      assert.equal(response.status, 404);
      assert.equal(response.body, NOT_FOUND);
    });
  }

  for (const path of ['/link.json', '/up/package.json', '/up/', '/up']) {
    test(`returns 404 for ${path}, a symlink that leads out of dist/`, async () => {
      const response = await send(server, path);
      assert.equal(response.status, 404);
      assert.equal(response.body, NOT_FOUND);
    });
  }

  for (const path of ['/%zz', '/%00', '/index.html%00.css']) {
    test(`returns 404 for ${path}, which names no file`, async () => {
      const response = await send(server, path);
      assert.equal(response.status, 404);
      assert.equal(response.body, NOT_FOUND);
    });
  }

  test('serves a directory’s index.html, uncached', async () => {
    const response = await send(server, '/');
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.body, HOME);
  });

  test('serves a file by its path, ignoring the query', async () => {
    const response = await send(server, '/docs/index.html?q=1');
    assert.equal(response.status, 200);
    assert.equal(response.body, DOCS);
  });

  test('gives each file the Content-Type of its extension', async () => {
    const response = await send(server, '/site.css');
    assert.equal(response.headers['content-type'], 'text/css; charset=utf-8');
    assert.equal(response.body, 'a{}');
  });

  test('answers HEAD with the headers and no body', async () => {
    const response = await send(server, '/', 'HEAD');
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-length'], String(HOME.length));
    assert.equal(response.body, '');
  });

  test('returns the 404 page, with status 404, for a path with no file', async () => {
    const response = await send(server, '/nope');
    assert.equal(response.status, 404);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.body, NOT_FOUND);
  });

  test('redirects a directory without its trailing slash, as Caddy does', async () => {
    const response = await send(server, '/docs');
    assert.equal(response.status, 308);
    assert.equal(response.headers.location, '/docs/');
  });

  test('redirects //docs to /docs/, never to the protocol-relative //docs/', async () => {
    const response = await send(server, '//docs');
    assert.equal(response.status, 308);
    assert.equal(response.headers.location, '/docs/');
  });

  test('serves the directory itself once it has the slash', async () => {
    const response = await send(server, '/docs/');
    assert.equal(response.status, 200);
    assert.equal(response.body, DOCS);
  });

  for (const method of ['POST', 'PUT', 'DELETE']) {
    test(`refuses ${method} with 405`, async () => {
      const response = await send(server, '/', method);
      assert.equal(response.status, 405);
      assert.equal(response.headers.allow, 'GET, HEAD');
    });
  }

  test('serves a request for localhost at its port, as well as one for 127.0.0.1', async () => {
    const { port } = server.address() as AddressInfo;
    const response = await send(server, '/', 'GET', { Host: `localhost:${port}` });
    assert.equal(response.status, 200);
    assert.equal(response.body, HOME);
  });

  // A page whose domain is rebound to 127.0.0.1 (DNS rebinding) sends its own domain as the
  // Host, and must not be able to read anything this serves.
  for (const host of [
    'attacker.example:<port>',
    'attacker.example',
    'localhost.attacker.example:<port>',
    '127.0.0.1.attacker.example:<port>',
    '127.0.0.1',
    'localhost:1',
  ]) {
    test(`refuses a request whose Host is ${JSON.stringify(host)} with 400`, async () => {
      const { port } = server.address() as AddressInfo;
      const response = await send(server, '/', 'GET', { Host: host.replace('<port>', `${port}`) });
      assert.equal(response.status, 400);
      assert.ok(!response.body.includes(HOME), 'the body is not the page');
    });
  }

  // http.request replaces an empty Host with its own, so these go over a raw socket.
  for (const [what, head] of [
    ['no Host, over HTTP/1.0', 'GET / HTTP/1.0\r\n\r\n'],
    ['an empty Host', 'GET / HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n'],
  ]) {
    test(`refuses a request with ${what} with 400`, async () => {
      const response = await sendRaw(server, head!);
      assert.match(response, /^HTTP\/1\.[01] 400 /);
      assert.ok(!response.includes(HOME), 'the body is not the page');
    });
  }
});

describe('rebuilds', () => {
  /** Lets every settled promise's callbacks run. setImmediate isn't mocked, so this is real. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('runs one build for a burst of requests within its delay', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let builds = 0;
    const rebuild = rebuilds(async () => {
      builds++;
    }, 100);
    rebuild();
    t.mock.timers.tick(60);
    rebuild();
    t.mock.timers.tick(60);
    rebuild();
    t.mock.timers.tick(99);
    assert.equal(builds, 0);
    t.mock.timers.tick(1);
    assert.equal(builds, 1);
  });

  test('runs exactly one more build after one that requests came in during', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const finish: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const rebuild = rebuilds(
      () =>
        new Promise<void>((resolve) => {
          most = Math.max(most, ++running);
          finish.push(() => {
            running--;
            resolve();
          });
        }),
      100,
    );

    rebuild();
    t.mock.timers.tick(100);
    assert.equal(finish.length, 1);
    rebuild();
    t.mock.timers.tick(100);
    rebuild();
    t.mock.timers.tick(100);
    assert.equal(finish.length, 1, 'a second build started while the first ran');

    finish[0]!();
    await settle();
    assert.equal(finish.length, 2, 'no build ran for the requests made during the first');
    finish[1]!();
    await settle();
    assert.equal(finish.length, 2);
    assert.equal(most, 1);
  });

  test('reports a build that cannot start, and still runs the next one', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const error = t.mock.method(console, 'error', () => {});
    let builds = 0;
    const rebuild = rebuilds(async () => {
      if (++builds === 1) throw new Error('spawn EAGAIN');
    }, 100);

    rebuild();
    t.mock.timers.tick(100);
    await settle();
    assert.equal(error.mock.callCount(), 1);
    assert.match(String(error.mock.calls[0]!.arguments[0]), /spawn EAGAIN/);

    rebuild();
    t.mock.timers.tick(100);
    await settle();
    assert.equal(builds, 2);
  });
});

describe('watchSources', { timeout: 10_000 }, () => {
  /**
   * A temp checkout holding the watched sources, watched until the test ends. `changed(path)`
   * resolves once the watcher reports that path, relative to the checkout.
   */
  async function watched(t: TestContext) {
    const root = await tempDir();
    for (const dir of ['src', 'static', 'vendor']) await mkdir(join(root, dir));
    await writeFile(join(root, 'site.config.ts'), 'export default {};\n');
    const waiting = new Map<string, () => void>();
    const controller = new AbortController();
    t.after(() => controller.abort());
    watchSources(
      root,
      (path) => {
        waiting.get(path)?.();
        waiting.delete(path);
      },
      controller.signal,
    );
    const changed = (path: string) =>
      new Promise<void>((resolve) => waiting.set(path, () => resolve()));
    return { root, changed };
  }

  test('reports a change in src/', async (t) => {
    const { root, changed } = await watched(t);
    const reported = changed('src/page.ts');
    await writeFile(join(root, 'src', 'page.ts'), 'export {};\n');
    await reported;
  });

  test('reports a change in a new directory under static/', async (t) => {
    const { root, changed } = await watched(t);
    const dir = changed('static/icons');
    await mkdir(join(root, 'static', 'icons'));
    await dir;
    const reported = changed('static/icons/favicon.svg');
    await writeFile(join(root, 'static', 'icons', 'favicon.svg'), '<svg/>');
    await reported;
  });

  test('reports site.config.ts, even when an editor saves it by renaming a new file over it', async (t) => {
    const { root, changed } = await watched(t);
    const reported = changed('site.config.ts');
    await writeFile(join(root, 'site.config.ts.tmp'), 'export default { a: 1 };\n');
    renameSync(join(root, 'site.config.ts.tmp'), join(root, 'site.config.ts'));
    await reported;
  });

  test('keeps watching vendor/ after npm run sync replaces it with a rename', async (t) => {
    const { root, changed } = await watched(t);
    await writeFile(join(root, 'vendor', 'app.lock.json'), '{}');
    // As scripts/sync.ts does it: stage the new vendor/ beside the old, swap, and drop the old.
    const swapped = changed('vendor');
    mkdirSync(join(root, '.vendor-sync'));
    writeFileSync(join(root, '.vendor-sync', 'app.lock.json'), '{"sha": "new"}');
    renameSync(join(root, 'vendor'), join(root, '.vendor-retired'));
    renameSync(join(root, '.vendor-sync'), join(root, 'vendor'));
    rmSync(join(root, '.vendor-retired'), { recursive: true });
    await swapped;

    const reported = changed('vendor/user-guide.md');
    await writeFile(join(root, 'vendor', 'user-guide.md'), '# User guide\n');
    await reported;
  });
});
