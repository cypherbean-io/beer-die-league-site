// Builds the site (SPEC §3.5): site.config.ts, vendor/, the stylesheet, and the favicon → pages
// and fingerprinted assets → post-build checks → dist/. The same inputs always give
// byte-identical output.
//
//   node src/build.ts [--out <dir>]     (npm run build; the default is dist/)
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { fingerprint, rewriteCssUrls } from './assets.ts';
import { checkSite, checkVendor, type AppLock } from './check.ts';
import { ConfigError, loadConfig, type SiteConfig } from './config.ts';
import { SCREENSHOTS } from './content/landing.ts';
import { html } from './html.ts';
import type { Site } from './layout.ts';
import { renderDoc } from './markdown.ts';
import { DOCS, docPage } from './pages/doc.ts';
import { docsIndex } from './pages/docs-index.ts';
import { host } from './pages/host.ts';
import { landing, type ShownScreenshot } from './pages/landing.ts';
import { notFound } from './pages/not-found.ts';
import { privacy } from './pages/privacy.ts';

/** The committed vendor/, which only `npm run sync` writes (SPEC §3.6). */
export const VENDOR_DIR = join(import.meta.dirname, '..', 'vendor');

/** The site's own files that aren't pages: its stylesheet, and its favicon, served as is. */
const STYLESHEET = 'src/styles/site.css';
const FAVICON = 'static/favicon.svg';
const ROOT = join(import.meta.dirname, '..');

/** The site's own sources that the build reads besides vendor/. */
export type Sources = { stylesheet: string; favicon: string };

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
 * Every file of the site, as its path under the output directory → its contents: the pages in
 * SPEC §2's order, then robots.txt, sitemap.xml, the favicon, and the fingerprinted assets. If
 * the sources have problems, it throws a BuildError listing every one.
 */
export function renderSite(
  config: SiteConfig,
  vendor: Vendor,
  sources: Sources,
): Map<string, string | Uint8Array> {
  const problems: string[] = [];
  const assets = new Map<string, string | Uint8Array>();
  /** Emits `bytes` as a fingerprinted asset named after `name`, and returns its URL path. */
  const emit = (name: string, bytes: string | Uint8Array) => {
    const path = fingerprint(
      name,
      typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes,
    );
    assets.set(path, bytes);
    return `/${path}`;
  };

  // The stylesheet, once each font it names is emitted and its url() rewritten to match.
  const css = rewriteCssUrls(sources.stylesheet, (url) => {
    const bytes = url.startsWith('fonts/') ? vendor.files.get(url) : undefined;
    return bytes && emit(basename(url), bytes);
  });
  problems.push(...css.problems.map((problem) => `${STYLESHEET}: ${problem}`));
  const site: Site = { config, stylesheet: emit('site.css', css.css) };

  const screenshots = SCREENSHOTS.flatMap((shot): ShownScreenshot[] => {
    const path = `screenshots/${shot.name}.png`;
    const bytes = vendor.files.get(path);
    const { width, height } = vendor.lock.files[path] ?? {};
    if (bytes === undefined) {
      problems.push(`vendor/${path}: is missing: run npm run sync -- <app sha>`);
    } else if (width === undefined || height === undefined) {
      problems.push(`vendor/${path}: its lock entry has no width and height: run npm run sync`);
    } else {
      return [{ ...shot, src: emit(basename(path), bytes), width, height }];
    }
    return [];
  });

  const pages = new Map<string, string>([
    ['index.html', String(landing(site, screenshots))],
    ['host/index.html', String(host(site))],
    ['docs/index.html', String(docsIndex(site))],
  ]);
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
    pages.set(`${doc.path.slice(1)}index.html`, String(docPage(site, vendor.lock, doc, rendered)));
  }
  pages.set('privacy/index.html', String(privacy(site)));
  pages.set('404.html', String(notFound(site)));

  if (problems.length > 0) {
    throw new BuildError(`the site's sources have problems:\n  ${problems.join('\n  ')}`);
  }
  // Every page but the 404 page, by its path on the site.
  const paths = [...pages.keys()]
    .filter((path) => path !== '404.html')
    .map((path) => `/${path.replace(/index\.html$/, '')}`);
  return new Map<string, string | Uint8Array>([
    ...pages,
    ['robots.txt', robots(config.siteOrigin)],
    ['sitemap.xml', sitemap(config.siteOrigin, paths)],
    ['favicon.svg', sources.favicon],
    ...assets,
  ]);
}

/** robots.txt: every crawler may fetch everything, and the sitemap says what there is. */
function robots(siteOrigin: string): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`;
}

/** sitemap.xml: each page's canonical URL. No lastmod, which would need the wall clock. */
function sitemap(siteOrigin: string, paths: readonly string[]): string {
  // html`…`'s escaping is also XML's, for text and attribute values alike.
  return String(html`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => html`<url><loc>${siteOrigin}${path}</loc></url>\n`)}</urlset>
`);
}

/**
 * Checks the site's files, then replaces `outDir` with them. If any check fails, it throws a
 * BuildError listing every problem and writes nothing.
 */
export async function writeSite(
  files: ReadonlyMap<string, string | Uint8Array>,
  outDir: string,
  siteOrigin: string,
): Promise<void> {
  const problems = checkSite(files, siteOrigin);
  if (problems.length > 0) {
    throw new BuildError(`post-build checks failed:\n  ${problems.join('\n  ')}`);
  }
  await rm(outDir, { recursive: true, force: true });
  for (const [path, content] of files) {
    const file = join(outDir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

/** Reads the site's own sources, besides vendor/, from the checkout. */
export async function readSources(): Promise<Sources> {
  return {
    stylesheet: await readFile(join(ROOT, STYLESHEET), 'utf8'),
    favicon: await readFile(join(ROOT, FAVICON), 'utf8'),
  };
}

export async function build(config: SiteConfig, vendorDir: string, outDir: string): Promise<void> {
  const vendor = await readVendor(vendorDir, config.appRepo);
  await writeSite(renderSite(config, vendor, await readSources()), outDir, config.siteOrigin);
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
  const outDir = values.out ?? join(ROOT, 'dist');
  try {
    await build(loadConfig(process.env), VENDOR_DIR, outDir);
  } catch (err) {
    if (!(err instanceof ConfigError || err instanceof BuildError)) throw err;
    console.error(`build failed: ${err.message}`);
    process.exitCode = 1;
  }
}
