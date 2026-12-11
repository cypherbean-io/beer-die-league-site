// The landing page's copy (SPEC §3.4), as typed data rather than Markdown.
//
// Every feature claim carries a learnMore link to the user-guide section that backs it. The
// build's link check fails if that section's heading goes, so a claim can't outlive its docs.
//
// SCREENSHOTS is also the sync manifest's list of screenshots (scripts/sync.ts): each one's alt
// text lives here, next to its name, and not in the app repo. The names are the app's
// docs/screenshots/<name>.png (its SPEC's screenshot contract); the site uses a subset.

export type Step = { title: string; text: string };

export type Feature = {
  title: string;
  claim: string;
  /** The user-guide section that backs the claim: /docs/user-guide/#<heading id>. */
  learnMore: string;
};

export type Screenshot = {
  /** The app's docs/screenshots/<name>.png, synced to vendor/screenshots/<name>.png. */
  name: string;
  /** The visible caption. */
  caption: string;
  /** What the image shows, for anyone who can't see it. */
  alt: string;
};

export const PITCH =
  'A shared, trusted record of a 2v2 beer die league; a result counts only once all four ' +
  'players confirm it.';

/** How it works, in order. */
export const STEPS: readonly Step[] = [
  {
    title: 'Record',
    text: 'After a game, one of the four players enters everyone’s points and sinks, and which side won.',
  },
  {
    title: 'Confirm',
    text: 'The other three check the same numbers from their inbox, and confirm them or propose a correction.',
  },
  {
    title: 'Counts',
    text: 'Once all four have confirmed, the game counts in stats and standings.',
  },
];

/** What follows the steps: corrections, and confirming for a silent player. */
export const CORRECTIONS =
  'A correction becomes a new revision of the game, which all four confirm again, and the ' +
  'game’s history shows who changed what. If a player never responds, a commissioner can ' +
  'confirm for them, and the league log records it.';

export const FEATURES: readonly Feature[] = [
  {
    title: 'Seasons and teams',
    claim:
      'Run seasons with registered two-player teams, subs, and standings. Commissioners ' +
      'approve the teams and start and end each season.',
    learnMore: '/docs/user-guide/#seasons-and-teams',
  },
  {
    title: 'Stats',
    claim:
      'Player stats for a season, combined, exhibition, and all-time, plus partnerships: how ' +
      'each pair does on the same side.',
    learnMore: '/docs/user-guide/#stats',
  },
  {
    title: 'Rules and settings',
    claim:
      'Set the target score, the win-by margin, sink points, and the confirmation deadline. A ' +
      'result that breaks the rules counts only if a commissioner approves it.',
    learnMore: '/docs/user-guide/#rules-and-settings',
  },
  {
    title: 'The league log',
    claim:
      'Every commissioner action goes in a log that every member can see. Nobody can edit or ' +
      'remove an entry.',
    learnMore: '/docs/user-guide/#members-and-the-league-log',
  },
  {
    title: 'Privacy',
    claim:
      'Only approved members see the league. Sign-in is a code sent by email, with no ' +
      'passwords, and emails never contain scores or stats.',
    learnMore: '/docs/user-guide/#privacy',
  },
  {
    title: 'Offline drafts',
    claim:
      'The game form saves on your device as you fill it in. If the connection drops, retry ' +
      'once you’re back online, and the game is never recorded twice.',
    learnMore: '/docs/user-guide/#if-the-connection-drops',
  },
];

/** The screenshots, in the order of How it works. */
export const SCREENSHOTS: readonly Screenshot[] = [
  {
    name: 'record-game',
    caption: 'Record a game',
    alt:
      'The Record game form for a season game, Plunk Squad against Table Sharks: each ' +
      'player’s points and sinks, set with plus and minus buttons, and Side A marked as the ' +
      'winner.',
  },
  {
    name: 'inbox',
    caption: 'Confirm it from your inbox',
    alt:
      'The Inbox, with a season game that Plunk Squad won 11 to 8 against Snake Eyes. Three ' +
      'of the four players have confirmed it, and the buttons read Confirm these numbers and ' +
      'Propose a correction.',
  },
  {
    name: 'game',
    caption: 'Once all four confirm, it counts',
    alt:
      'A confirmed season game: Plunk Squad beat Table Sharks 12 to 10, all four players ' +
      'confirmed it, and a button offers to reopen it with a correction.',
  },
  {
    name: 'home',
    caption: 'Your season on Home',
    alt:
      'The Home screen: Plunk Squad is 2 and 0 and ranked first in the Fall Season, one ' +
      'result is waiting to be confirmed, and the season’s standings list three teams.',
  },
];
