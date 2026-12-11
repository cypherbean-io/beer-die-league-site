// The shell every page shares (SPEC §3.4): <head>, skip link, header, <main>, and footer. Every
// link in it is root-relative or absolute, so it works from the 404 page at any depth.
import type { SiteConfig } from './config.ts';
import { html, type SafeHtml } from './html.ts';

/** What every page renders from. */
export type Site = {
  config: SiteConfig;
  /** The fingerprinted stylesheet's path, such as /assets/site.0123abcd.css. */
  stylesheet: string;
};

export type Page = {
  /** The page's path on the site, such as / or /docs/. */
  path: string;
  /** Its <title>, which must be unique across the site. */
  title: string;
  /** Its meta description. */
  description: string;
  /** The contents of <main>, including the page's one <h1>. */
  main: SafeHtml;
};

const NOTICE =
  'Beer die is a drinking game. This site and the app are for adults of legal drinking age ' +
  'where you live. Play responsibly.';

/** A die face, in the accent colour through currentColor. Decorative: the link has its text. */
const MARK = html`<svg class="mark" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false"><rect x="2.5" y="2.5" width="27" height="27" rx="7" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="10.5" cy="10.5" r="2.75" fill="currentColor"/><circle cx="16" cy="16" r="2.75" fill="currentColor"/><circle cx="21.5" cy="21.5" r="2.75" fill="currentColor"/></svg>`;

export function layout({ config, stylesheet }: Site, page: Page): SafeHtml {
  const league = config.hostedLeague;
  // The header link to the page being shown says so to assistive technology.
  const nav = (href: string, text: string) =>
    html`<li><a href="${href}"${page.path === href && html` aria-current="page"`}>${text}</a></li>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<meta name="description" content="${page.description}">
<link rel="canonical" href="${config.siteOrigin}${page.path}">
<link rel="stylesheet" href="${stylesheet}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
<a class="wordmark" href="/">${MARK}Beer Die League</a>
<nav aria-label="Site">
<ul>
${nav('/docs/', 'Docs')}
${nav('/host/', 'Host your own')}
<li><a href="${config.appRepo}">GitHub</a></li>
${league && html`<li><a class="sign-in" href="${league.appOrigin}/">Sign in</a></li>`}
</ul>
</nav>
</header>
<main id="main" tabindex="-1">
${page.main}
</main>
<footer class="site-footer">
<ul>
<li><a href="/docs/">Docs</a></li>
<li><a href="/host/">Host your own</a></li>
<li><a href="/privacy/">Privacy</a></li>
<li><a href="${config.appRepo}">GitHub</a></li>
<li>MIT licensed</li>
</ul>
<p class="notice">${NOTICE}</p>
</footer>
</body>
</html>
`;
}
