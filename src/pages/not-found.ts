// The 404 page, /404.html (SPEC §3.4), which Caddy serves with status 404 for any path that has no
// file. That path can be at any depth, so every link on the page is root-relative, as the layout's
// are.
import { html, type SafeHtml } from '../html.ts';
import { layout, type Site } from '../layout.ts';

export function notFound(site: Site): SafeHtml {
  return layout(site, {
    path: '/404.html',
    title: 'Page not found · Beer Die League',
    description: 'There is no page at this address on the Beer Die League site.',
    main: html`<h1>Page not found</h1>
<p>There’s no page at this address. It may have moved, or the link may have a typo.</p>
<ul>
<li><a href="/">Home</a></li>
<li><a href="/docs/">Docs</a></li>
</ul>`,
  });
}
