// The shell every page shares (SPEC §3.4): <head>, skip link, header, <main>, and footer. The
// Docs, Host your own, and Privacy links join the header and footer with their pages.
import type { SiteConfig } from './config.ts';
import { html, type SafeHtml } from './html.ts';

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

export function layout(config: SiteConfig, page: Page): SafeHtml {
  const league = config.hostedLeague;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<meta name="description" content="${page.description}">
<link rel="canonical" href="${config.siteOrigin}${page.path}">
</head>
<body>
<a href="#main">Skip to content</a>
<header>
<a href="/">Beer Die League</a>
<nav aria-label="Site">
<ul>
<li><a href="${config.appRepo}">GitHub</a></li>
${league && html`<li><a href="${league.appOrigin}/">Sign in</a></li>`}
</ul>
</nav>
</header>
<main id="main" tabindex="-1">
${page.main}
</main>
<footer>
<ul>
<li><a href="${config.appRepo}">GitHub</a></li>
<li>MIT licensed</li>
</ul>
<p>${NOTICE}</p>
</footer>
</body>
</html>
`;
}
