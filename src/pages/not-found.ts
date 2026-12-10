// The 404 page, /404.html (SPEC §3.4), which Caddy serves with status 404 for any path that has no
// file. That path can be at any depth, so every link on the page is root-relative, as the layout's
// are. It links to each doc page until the docs index, /docs/, comes with the pages slice.
import type { SiteConfig } from '../config.ts';
import { html, type SafeHtml } from '../html.ts';
import { layout } from '../layout.ts';

export function notFound(config: SiteConfig): SafeHtml {
  return layout(config, {
    path: '/404.html',
    title: 'Page not found · Beer Die League',
    description: 'There is no page at this address on the Beer Die League site.',
    main: html`<h1>Page not found</h1>
<p>There’s no page at this address. It may have moved, or the link may have a typo.</p>
<ul>
<li><a href="/">Home</a></li>
<li><a href="/docs/user-guide/">User guide</a></li>
<li><a href="/docs/install/">Install guide</a></li>
</ul>`,
  });
}
