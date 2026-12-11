// The dev server (SPEC §3.10): builds the site, serves dist/ at http://127.0.0.1:4321 with
// node:http, and rebuilds whenever src/, static/, vendor/, or site.config.ts changes.
//
//   node scripts/dev.ts      (npm run dev)
//
// Each build runs `node src/build.ts` in a fresh process, since this one's import cache would keep
// serving the pages and config it first loaded. A build that fails writes nothing, so dist/ keeps
// the last one that passed. It answers only requests whose Host is 127.0.0.1 or localhost at its
// port, so a DNS-rebinding page can't read it. Caddy's headers are tested in the stack, not here.
import { spawn } from 'node:child_process';
import { statSync, watch, type FSWatcher, type Stats } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const HOST = '127.0.0.1';
export const PORT = 4321;
const ROOT = join(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');

/** The directories under the checkout that the build reads, and its one config file. */
const SOURCE_DIRS = ['src', 'static', 'vendor'];
const CONFIG = 'site.config.ts';

/** How long a burst of changes must go quiet before a rebuild: one save can fire several events. */
const DEBOUNCE_MS = 100;

const TEXT = 'text/plain; charset=utf-8';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.txt': TEXT,
  '.xml': 'application/xml',
};

/** The errors that mean a request names no file. */
const MISSING = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'ELOOP']);

/**
 * The path in `dir` that `target`, a request's path and query, names, or null if it names nothing
 * inside `dir`. It decodes the path before resolving its `..` segments, and checks the result, so
 * an encoded `%2e%2e` or `%2f` can't climb out either.
 */
export function resolveTarget(dir: string, target: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(target.split('?', 1)[0]!);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || path.includes('\0')) return null;
  const root = resolve(dir);
  const file = join(root, path);
  return isInside(root, file) ? file : null;
}

function isInside(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** A server for the files in `dir`, which answers 404 for any path outside it. */
export function createDevServer(dir: string): Server {
  const root = resolve(dir);
  return createServer((req, res) => {
    serve(root, req, res).catch((err: unknown) => {
      console.error(`dev: ${req.method} ${req.url}: ${(err as Error).message}`);
      if (res.headersSent) res.destroy();
      else send(res, 500, { 'Content-Type': TEXT }, '500 Internal Server Error\n');
    });
  });
}

async function serve(root: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!isAddressedHere(req)) {
    send(
      res,
      400,
      { 'Content-Type': TEXT },
      '400 Bad Request: Host must be 127.0.0.1 or localhost\n',
    );
    return;
  }
  const head = req.method === 'HEAD';
  if (req.method !== 'GET' && !head) {
    send(res, 405, { Allow: 'GET, HEAD', 'Content-Type': TEXT }, '405 Method Not Allowed\n');
    return;
  }
  const target = req.url ?? '';
  let path = resolveTarget(root, target);
  if (path !== null && (await locate(root, path))?.stats.isDirectory()) {
    if (!target.split('?', 1)[0]!.endsWith('/')) {
      // Built from the resolved path, not the request's, so //docs can't redirect off-site.
      const location = relative(root, path).split(sep).map(encodeURIComponent).join('/');
      send(res, 308, { Location: location === '' ? '/' : `/${location}/` }, '');
      return;
    }
    path = join(path, 'index.html');
  }
  const found = path === null ? undefined : await readInside(root, path);
  if (found === undefined) {
    const page = await readInside(root, join(root, '404.html'));
    send(
      res,
      404,
      { 'Content-Type': page ? TYPES['.html']! : TEXT },
      page?.body ?? '404 Not Found\n',
      head,
    );
    return;
  }
  const type = TYPES[extname(found.file)] ?? 'application/octet-stream';
  send(res, 200, { 'Content-Type': type }, found.body, head);
}

/**
 * Whether `req` names this server as 127.0.0.1 or localhost, at the port it came in on. A page on
 * another domain whose name has been rebound to 127.0.0.1 (DNS rebinding) still sends that
 * domain as its Host, so it can't read anything this serves.
 */
function isAddressedHere(req: IncomingMessage): boolean {
  const port = req.socket.localPort;
  const host = req.headers.host?.toLowerCase();
  return port !== undefined && (host === `127.0.0.1:${port}` || host === `localhost:${port}`);
}

/** Answers with `body`, uncached so a reload always shows the latest build, and without it for HEAD. */
function send(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer,
  head = false,
): void {
  const bytes = typeof body === 'string' ? Buffer.from(body) : body;
  res.writeHead(status, {
    ...headers,
    'Cache-Control': 'no-store',
    'Content-Length': bytes.length,
  });
  res.end(head ? undefined : bytes);
}

/**
 * What `path` names once every symlink in it is resolved, if that exists and is still inside
 * `root`. Every disk access a request can cause goes through here, so `path` is checked twice:
 * as written, before the disk is touched, and once resolved, since a symlink could lead out.
 */
async function locate(
  root: string,
  path: string,
): Promise<{ file: string; stats: Stats } | undefined> {
  // resolveTarget has checked this already, but CodeQL (js/path-injection) only sees a check
  // in this exact form, next to the disk access it guards. Keep '..' + sep a concatenation:
  // CodeQL may not recognize a template literal here.
  const written = relative(root, path);
  if (written === '..' || written.startsWith('..' + sep) || isAbsolute(written)) return undefined;
  const [realRoot, file] = await Promise.all([ifExists(realpath(root)), ifExists(realpath(path))]);
  if (realRoot === undefined || file === undefined || !isInside(realRoot, file)) return undefined;
  const stats = await ifExists(stat(file));
  return stats && { file, stats };
}

/** The regular file that `path` names, as `locate` finds it, and its contents. */
async function readInside(
  root: string,
  path: string,
): Promise<{ file: string; body: Buffer } | undefined> {
  const found = await locate(root, path);
  if (!found?.stats.isFile()) return undefined;
  const body = await ifExists(readFile(found.file));
  return body && { file: found.file, body };
}

/** `promise`'s value, or undefined if it fails because the file isn't there. */
async function ifExists<T>(promise: Promise<T>): Promise<T | undefined> {
  return promise.catch((err: NodeJS.ErrnoException) => {
    if (MISSING.has(err.code ?? '')) return undefined;
    throw err;
  });
}

/**
 * Returns a function that asks for a run of `build`. Requests are debounced by `delay` ms, and
 * builds never overlap: requests made while one runs start exactly one more once it ends. A build
 * that throws, say because its process can't start, is reported, and the next request still runs.
 */
export function rebuilds(build: () => Promise<void>, delay = DEBOUNCE_MS): () => void {
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let again = false;
  const start = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await build();
    } catch (err) {
      console.error(`dev: cannot run the build: ${(err as Error).message}`);
    } finally {
      running = false;
    }
    if (again) {
      again = false;
      await start();
    }
  };
  return () => {
    clearTimeout(timer);
    timer = setTimeout(() => void start(), delay);
  };
}

/**
 * Calls `onChange` with the path, relative to `root`, of each change to its src/, static/, or
 * vendor/, or its site.config.ts, until `signal` aborts.
 *
 * A watcher follows the inode it started on, not the path, and `npm run sync` replaces vendor/
 * with a rename (scripts/sync.ts). So the root is watched too, and whenever it reports a source
 * directory that is now a different one, that directory is watched afresh.
 */
export function watchSources(
  root: string,
  onChange: (path: string) => void,
  signal?: AbortSignal,
): void {
  const watchers = new Map<string, { identity: string; watcher: FSWatcher }>();
  const watchDir = (name: string) => {
    const path = join(root, name);
    // Stat before watching: if the directory is swapped in between, the identity is stale, and
    // the root's report of the swap starts a watcher on the new one.
    const stats = statSync(path, { throwIfNoEntry: false });
    // An inode number alone can be reused at once by a directory deleted and made again.
    const identity = stats && `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
    const current = watchers.get(name);
    if (current?.identity === identity) return;
    current?.watcher.close();
    watchers.delete(name);
    if (identity === undefined || signal?.aborted) return;
    const watcher = watch(path, { recursive: true, signal }, (_event, file) =>
      onChange(file ? `${name}/${file}` : name),
    );
    watchers.set(name, { identity, watcher });
  };

  for (const name of SOURCE_DIRS) watchDir(name);
  // The root, not site.config.ts itself: an editor that saves by renaming a new file over it
  // would leave a watcher on the file watching the old one.
  watch(root, { signal }, (_event, name) => {
    if (name === CONFIG) {
      onChange(name);
    } else if (name !== null && SOURCE_DIRS.includes(name)) {
      watchDir(name);
      onChange(name);
    }
  });
}

/** Runs `node src/build.ts` in a new process, and resolves with its exit code, or null if killed. */
function runBuild(): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, 'src', 'build.ts')], { stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code) => resolve(code));
  });
}

async function build(): Promise<void> {
  const started = performance.now();
  const code = await runBuild();
  if (code === 0) {
    console.log(`dev: built dist/ in ${Math.round(performance.now() - started)} ms`);
  } else if (code === null) {
    // Killed by a signal, possibly partway through replacing dist/.
    console.error('dev: the build was killed, so dist/ may be incomplete');
  } else {
    console.error('dev: the build failed and wrote nothing; dist/ still holds the last good build');
  }
}

async function main(): Promise<number> {
  const server = createDevServer(DIST);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(PORT, HOST, () => {
        // Only a failure to listen is handled here; any later error should surface.
        server.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    console.error(`dev: cannot listen on ${HOST}:${PORT}: ${(err as Error).message}`);
    return 1;
  }
  console.log(
    `dev: serving dist/ at http://${HOST}:${PORT}/, rebuilt on changes to ` +
      `${SOURCE_DIRS.map((dir) => `${dir}/`).join(', ')}, and ${CONFIG}`,
  );
  // Watching starts before the first build, so a change made while it runs isn't missed.
  const rebuild = rebuilds(build);
  watchSources(ROOT, rebuild);
  rebuild();
  return 0;
}

if (import.meta.main) process.exitCode = await main();
