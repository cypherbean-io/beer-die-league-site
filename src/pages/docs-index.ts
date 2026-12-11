// The docs index, /docs/ (SPEC §3.4): one card for each guide, saying who it is for.
import { html, type SafeHtml } from '../html.ts';
import { layout, type Site } from '../layout.ts';

export function docsIndex(site: Site): SafeHtml {
  return layout(site, {
    path: '/docs/',
    title: 'Docs · Beer Die League',
    description:
      'The Beer Die League docs: the user guide for players and commissioners, and the install ' +
      'guide for running the app on your own server.',
    main: html`<h1>Docs</h1>
<div class="cards">
<section class="card" aria-labelledby="user-guide">
<h2 id="user-guide"><a href="/docs/user-guide/">User guide</a></h2>
<p>For players and commissioners: signing in, recording and confirming games, stats and standings, seasons, and running a league.</p>
</section>
<section class="card" aria-labelledby="install">
<h2 id="install"><a href="/docs/install/">Install guide</a></h2>
<p>For self-hosters: running the app on your own server with Docker Compose, backups and updates, and local development.</p>
</section>
</div>`,
  });
}
