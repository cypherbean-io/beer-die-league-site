// The landing page, / (SPEC §3.4): the hero and its two cards, How it works, the screenshots, and
// the features. The copy is in src/content/landing.ts.
import { CORRECTIONS, FEATURES, PITCH, STEPS, type Screenshot } from '../content/landing.ts';
import { html, type SafeHtml } from '../html.ts';
import { layout, type Site } from '../layout.ts';

/** A screenshot as the page shows it: its fingerprinted asset, and its size from the lock. */
export type ShownScreenshot = Screenshot & { src: string; width: number; height: number };

export function landing(site: Site, screenshots: readonly ShownScreenshot[]): SafeHtml {
  const league = site.config.hostedLeague;
  const play =
    league &&
    html`<section class="card" aria-labelledby="play">
<h2 id="play">Play in ${league.name}</h2>
<p><a class="button" href="${league.appOrigin}/">Sign in</a></p>
<p>Got an invite link? Open it directly. It takes you to the join screen.</p>
</section>`;

  return layout(site, {
    path: '/',
    title: 'Beer Die League',
    description: PITCH,
    main: html`<h1>Beer Die League</h1>
<p class="lede">${PITCH}</p>
<div class="cards">
${play}
<section class="card" aria-labelledby="run">
<h2 id="run">Run it for your league</h2>
<p><a class="button" href="/host/">Host your own</a></p>
<p>Free and open source (MIT).</p>
</section>
</div>
<section aria-labelledby="how">
<h2 id="how">How it works</h2>
<ol class="steps">
${STEPS.map((step) => html`<li><h3>${step.title}</h3><p>${step.text}</p></li>\n`)}</ol>
<p>${CORRECTIONS} <a href="/docs/user-guide/#corrections">Corrections in the user guide</a></p>
</section>
<section aria-labelledby="screenshots">
<h2 id="screenshots">See it</h2>
<ul class="shots">
${screenshots.map(
  (shot) =>
    html`<li><figure><img src="${shot.src}" alt="${shot.alt}" width="${shot.width}" height="${shot.height}" loading="lazy" decoding="async"><figcaption>${shot.caption}</figcaption></figure></li>\n`,
)}</ul>
</section>
<section aria-labelledby="features">
<h2 id="features">Features</h2>
<ul class="features">
${FEATURES.map(
  (feature) =>
    html`<li><h3>${feature.title}</h3><p>${feature.claim}</p><p><a href="${feature.learnMore}">${feature.title} in the user guide</a></p></li>\n`,
)}</ul>
</section>`,
  });
}
