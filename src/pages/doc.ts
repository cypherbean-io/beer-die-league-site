// The doc pages, /docs/user-guide/ and /docs/install/ (SPEC §3.4): a vendored doc, rendered, under
// a banner naming the app commit it came from.
import type { AppLock } from '../check.ts';
import type { SiteConfig } from '../config.ts';
import { html, type SafeHtml } from '../html.ts';
import { layout } from '../layout.ts';
import type { RenderedDoc } from '../markdown.ts';

export type DocSource = {
  /** The doc's path in the app repo, which is also its path under vendor/. */
  source: string;
  /** Its page's path on the site. */
  path: string;
  /** The page's meta description. */
  description: string;
  /** Whether the banner sends readers on a newer version to the copy on the app's main. */
  newerVersionNote: boolean;
};

/** The vendored docs, each with its page. */
export const DOCS: readonly DocSource[] = [
  {
    source: 'docs/user-guide.md',
    path: '/docs/user-guide/',
    description:
      'How to use Beer Die League: recording and confirming games, stats, standings, and ' +
      'seasons, and running a league as a commissioner.',
    newerVersionNote: false,
  },
  {
    source: 'docs/install.md',
    path: '/docs/install/',
    description:
      'How to run Beer Die League on your own server with Docker Compose, keep it backed up ' +
      'and updated, and set up local development.',
    newerVersionNote: true,
  },
];

export function docPage(
  config: SiteConfig,
  lock: AppLock,
  doc: DocSource,
  rendered: RenderedDoc,
): SafeHtml {
  // The commit date as the committer recorded it, so it never depends on the build's time zone.
  const commit = html`<code>${lock.sha.slice(0, 7)}</code> (${lock.commitDate.slice(0, 10)})`;
  const latest = `${config.appRepo}/blob/main/${doc.source}`;
  const newer =
    doc.newerVersionNote &&
    html` If you’re running a newer version, the <a href="${latest}">copy in the repository</a> is authoritative.`;
  return layout(config, {
    path: doc.path,
    title: `${rendered.title} · Beer Die League`,
    description: doc.description,
    main: html`${rendered.heading}<p class="doc-source">From the app’s docs at commit ${commit}.${newer}</p>
${rendered.body}`,
  });
}
