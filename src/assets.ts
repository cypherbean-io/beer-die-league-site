// Content-hash fingerprinting (SPEC §3.5). Each asset (the stylesheet, its fonts, and the
// screenshots) is emitted as assets/<name>.<hash8>.<ext>, so Caddy can cache /assets/* as
// immutable: changed bytes always get a new name. The stylesheet is fingerprinted after its url()s
// are rewritten, so a changed font renames the stylesheet too.
import { createHash } from 'node:crypto';

/** The same url() forms that check.ts reads: quoted either way, or bare. */
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"'()\s]*))\s*\)/gi;

/** `name`, such as Barlow-Regular.ttf, as assets/<stem>.<first 8 hex of SHA-256>.<ext>. */
export function fingerprint(name: string, bytes: Uint8Array): string {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `assets/${stem}.${hash}${ext}`;
}

/**
 * Rewrites each url() in `css` to what `resolve` returns for it: the fingerprinted path of the
 * file it names. A url() that `resolve` doesn't know stays as it was and is reported as a
 * problem, which fails the build.
 */
export function rewriteCssUrls(
  css: string,
  resolve: (url: string) => string | undefined,
): { css: string; problems: string[] } {
  const problems: string[] = [];
  const rewritten = css.replace(CSS_URL, (match, double, single, bare) => {
    const url: string = double ?? single ?? bare ?? '';
    const target = resolve(url);
    if (target === undefined) {
      problems.push(`url ${JSON.stringify(url)} names no file that the build emits`);
      return match;
    }
    // Only a closing quote, whitespace, and ) follow the url, so its last occurrence is the url.
    const at = match.lastIndexOf(url);
    return match.slice(0, at) + target + match.slice(at + url.length);
  });
  return { css: rewritten, problems };
}
