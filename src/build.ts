// Builds the site (SPEC §3.5): site.config.ts and vendor/ → pages → post-build checks → dist/. The
// same inputs always give byte-identical output.
//
//   node src/build.ts [--out <dir>]     (npm run build; the default is dist/)
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { checkSite, checkVendor, type AppLock } from './check.ts';
import { ConfigError, loadConfig, type SiteConfig } from './config.ts';
import { renderDoc } from './markdown.ts';
import { DOCS, docPage } from './pages/doc.ts';
import { landing } from './pages/landing.ts';
import { notFound } from './pages/not-found.ts';

/** The committed vendor/, which only `npm run sync` writes (SPEC §3.6). */
export const VENDOR_DIR = join(import.meta.dirname, '..', 'vendor');

export class BuildError extends Error {
  override name = 'BuildError';
}

/** vendor/, checked against its lock: the lock, and each file's path under vendor/ → its bytes. */
export type Vendor = { lock: AppLock; files: ReadonlyMap<string, Uint8Array> };

/**
 * Reads vendor/ from `dir` and checks it against its lock (check.ts item 6). If anything differs,
 * it throws a BuildError listing every problem.
 */
export async function readVendor(dir: string, appRepo: string): Promise<Vendor> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
      throw new BuildError(`vendor/ is missing (${dir}): run npm run sync -- <app sha>`);
    },
  );
  const files = new Map<string, Uint8Array>();
  const problems: string[] = [];
  for (const entry of entries.sort((a, b) => compare(entryPath(dir, a), entryPath(dir, b)))) {
    if (entry.isDirectory()) continue;
    const path = entryPath(dir, entry);
    if (entry.isFile()) files.set(path, await readFile(join(dir, path)));
    else problems.push(`vendor/${path}: is not a regular file`);
  }
  const result = checkVendor(files, appRepo);
  if (!result.ok) problems.push(...result.problems);
  if (problems.length > 0 || !result.ok) {
    throw new BuildError(
      'vendor/ does not match vendor/app.lock.json. Restore it with npm run sync -- <app sha>; ' +
        `never edit it by hand:\n  ${problems.join('\n  ')}`,
    );
  }
  return { lock: result.lock, files };
}

/**
 * Every page of the site, as its path under the output directory → its HTML. If a vendored doc
 * has problems, it throws a BuildError listing every one.
 */
export function renderSite(config: SiteConfig, vendor: Vendor): Map<string, string> {
  const pages = new Map([
    ['index.html', String(landing(config))],
    ['404.html', String(notFound(config))],
  ]);
  const problems: string[] = [];
  const context = { appRepo: config.appRepo, sha: vendor.lock.sha };
  for (const doc of DOCS) {
    const report = (problem: string) => problems.push(`vendor/${doc.source}: ${problem}`);
    const bytes = vendor.files.get(doc.source);
    if (bytes === undefined) {
      report('is missing: run npm run sync -- <app sha>');
      continue;
    }
    let source: string;
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      report('is not valid UTF-8');
      continue;
    }
    const rendered = renderDoc(source, context);
    rendered.problems.forEach(report);
    pages.set(
      `${doc.path.slice(1)}index.html`,
      String(docPage(config, vendor.lock, doc, rendered)),
    );
  }
  if (problems.length > 0) {
    throw new BuildError(`the vendored docs have problems:\n  ${problems.join('\n  ')}`);
  }
  return pages;
}

/**
 * Checks the pages, then replaces `outDir` with them. If any check fails, it throws a
 * BuildError listing every problem and writes nothing.
 */
export async function writeSite(
  pages: ReadonlyMap<string, string>,
  outDir: string,
  siteOrigin: string,
): Promise<void> {
  const problems = checkSite(pages, siteOrigin);
  if (problems.length > 0) {
    throw new BuildError(`post-build checks failed:\n  ${problems.join('\n  ')}`);
  }
  await rm(outDir, { recursive: true, force: true });
  for (const [path, content] of pages) {
    const file = join(outDir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

export async function build(config: SiteConfig, vendorDir: string, outDir: string): Promise<void> {
  const vendor = await readVendor(vendorDir, config.appRepo);
  await writeSite(renderSite(config, vendor), outDir, config.siteOrigin);
}

/** A directory entry's path under `dir`, with / separators. */
function entryPath(dir: string, entry: { parentPath: string; name: string }): string {
  return relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  const outDir = values.out ?? join(import.meta.dirname, '..', 'dist');
  try {
    await build(loadConfig(process.env), VENDOR_DIR, outDir);
  } catch (err) {
    if (!(err instanceof ConfigError || err instanceof BuildError)) throw err;
    console.error(`build failed: ${err.message}`);
    process.exitCode = 1;
  }
}
