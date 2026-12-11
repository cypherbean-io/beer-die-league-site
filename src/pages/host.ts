// The page for organizers, /host/ (SPEC §3.4): who self-hosting is for, what it takes, and where
// to go next. It links to the install guide rather than restating it.
import { html, type SafeHtml } from '../html.ts';
import { layout, type Site } from '../layout.ts';

export function host(site: Site): SafeHtml {
  const repo = site.config.appRepo;
  return layout(site, {
    path: '/host/',
    title: 'Host your own · Beer Die League',
    description:
      'Run Beer Die League for your own league on your own server: free and open source, with ' +
      'what it takes and where to start.',
    main: html`<h1>Host your own</h1>
<p class="lede">Organize a league? Run your own copy of the app, for your players, on a server you control.</p>
<h2>What you get</h2>
<p>The whole app: recording and confirming games, seasons and teams, stats, standings, and the league log. Each server runs one league, which you create, with its first commissioner, <a href="/docs/install/#4-create-the-league">from the command line</a>.</p>
<h2>What you need</h2>
<p>A Linux server with Docker, a domain name, and an SMTP account for sign-in emails. The install guide has the <a href="/docs/install/#requirements">full requirements</a>.</p>
<h2>Cost and support</h2>
<p>The software is free and open source under the MIT license; you pay only for your server, domain, and email. For questions and bugs, open an issue on <a href="${repo}/issues">GitHub Issues</a>.</p>
<p class="actions"><a class="button" href="/docs/install/">Install guide</a> <a class="button secondary" href="${repo}">GitHub repo</a></p>`,
  });
}
