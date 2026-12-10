// The site's configuration (SPEC §3.3). Committed, and nothing in it is secret. src/config.ts
// validates it on every build.
import type { SiteConfig } from './src/config.ts';

export default {
  siteOrigin: 'https://example.com',
  // null hides the Sign in CTA and the "Play in …" card
  hostedLeague: { name: 'Example League', appOrigin: 'https://app.example.com' },
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
} satisfies SiteConfig;
