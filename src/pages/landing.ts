// The landing page, / (SPEC §3.4). So far the hero and the "Play in" card; How it works, the
// screenshots, the features, and the "Run it for your league" card come with the pages slice.
import type { SiteConfig } from '../config.ts';
import { html, type SafeHtml } from '../html.ts';
import { layout } from '../layout.ts';

const PITCH =
  'A shared, trusted record of a 2v2 beer die league; a result counts only once all four ' +
  'players confirm it.';

export function landing(config: SiteConfig): SafeHtml {
  const league = config.hostedLeague;
  const play =
    league &&
    html`<section aria-labelledby="play">
<h2 id="play">Play in ${league.name}</h2>
<p><a href="${league.appOrigin}/">Sign in</a></p>
<p>Got an invite link? Open it directly. It takes you to the join screen.</p>
</section>`;

  return layout(config, {
    path: '/',
    title: 'Beer Die League',
    description: PITCH,
    main: html`<h1>Beer Die League</h1>
<p>${PITCH}</p>
${play}`,
  });
}
