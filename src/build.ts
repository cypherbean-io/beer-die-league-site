// Builds the site (SPEC §3.5): site.config.ts → pages → post-build checks → dist/. The same
// inputs always give byte-identical output.
//
//   node src/build.ts [--out <dir>]     (npm run build; the default is dist/)
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkPages } from './check.ts';
import { ConfigError, loadConfig, type SiteConfig } from './config.ts';
import { landing } from './pages/landing.ts';

export class BuildError extends Error {
  override name = 'BuildError';
}

/** Every page of the site, as its path under the output directory → its HTML. */
export function renderSite(config: SiteConfig): Map<string, string> {
  return new Map([['index.html', String(landing(config))]]);
}

/**
 * Checks the pages, then replaces `outDir` with them. If any check fails, it throws a
 * BuildError listing every problem and writes nothing.
 */
export async function writeSite(pages: ReadonlyMap<string, string>, outDir: string): Promise<void> {
  const problems = checkPages(pages);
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

export async function build(config: SiteConfig, outDir: string): Promise<void> {
  await writeSite(renderSite(config), outDir);
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string' } } });
  const outDir = values.out ?? join(import.meta.dirname, '..', 'dist');
  try {
    await build(loadConfig(process.env), outDir);
  } catch (err) {
    if (!(err instanceof ConfigError || err instanceof BuildError)) throw err;
    console.error(`build failed: ${err.message}`);
    process.exitCode = 1;
  }
}
