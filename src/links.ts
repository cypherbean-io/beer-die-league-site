// Rewrites the links in a vendored doc (SPEC §3.5). The docs are untrusted input, so every link
// either maps to a known place or is refused with a problem that fails the build:
//   #a                              unchanged; check.ts makes sure the page has the anchor
//   user-guide.md[#a], install.md[#a]   the doc's page on this site
//   any other relative path         the file in the app repo, at the pinned commit
//   https:, http:, mailto:          unchanged
// Links that markdown-it's validateLink refuses, such as javascript:, never reach here: they
// render as text.
import { DOCS } from './pages/doc.ts';

export type LinkContext = {
  /** The app's repository: https://github.com/<owner>/<repo>. */
  appRepo: string;
  /** The app commit that vendor/ was synced from. */
  sha: string;
};

export type Rewritten = { href: string } | { problem: string };

/** Each vendored doc's path in the app repo → its page on the site. */
const DOC_PAGES = new Map(DOCS.map((doc) => [doc.source, doc.path]));
const OFF_SITE_SCHEMES = new Set(['https', 'http', 'mailto']);
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/** Two leading slashes, either way round, which browsers read as a host. */
const PROTOCOL_RELATIVE = /^[/\\]{2}/;
/** Dot segments as the URL standard reads them, percent-encoded or not. */
const DOT = /^(?:\.|%2e)$/i;
const DOT_DOT = /^(?:\.|%2e){2}$/i;

/** Where `href`, a link in one of the app's docs/*.md as markdown-it normalized it, points. */
export function rewriteHref(href: string, context: LinkContext): Rewritten {
  if (href.startsWith('#')) return { href };

  const scheme = SCHEME.exec(href)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (OFF_SITE_SCHEMES.has(scheme)) return { href };
    return { problem: `link ${JSON.stringify(href)}: a ${scheme}: link is not allowed` };
  }
  if (PROTOCOL_RELATIVE.test(href)) {
    return { problem: `link ${JSON.stringify(href)} is protocol-relative` };
  }

  const [, path = '', suffix = ''] = /^([^?#]*)(.*)$/s.exec(href) ?? [];
  const resolved = resolveInRepo(path);
  if (resolved === undefined) {
    return { problem: `link ${JSON.stringify(href)} escapes the app repo` };
  }
  const page = DOC_PAGES.get(resolved);
  if (page !== undefined) return { href: `${page}${suffix}` };
  return { href: `${context.appRepo}/blob/${context.sha}/${resolved}${suffix}` };
}

/**
 * `path`, relative to docs/ (or to the repo root if it starts with a slash, as on GitHub), as a
 * path from the app repo's root. Undefined if it climbs out of the repo.
 */
function resolveInRepo(path: string): string | undefined {
  const segments = /^[/\\]/.test(path) ? [] : ['docs'];
  for (const segment of path.split(/[/\\]/)) {
    if (DOT_DOT.test(segment)) {
      if (segments.pop() === undefined) return undefined;
    } else if (segment !== '' && !DOT.test(segment)) {
      segments.push(segment);
    }
  }
  return segments.join('/');
}
