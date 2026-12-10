import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugger } from '../src/slug.ts';

/** Slugs each heading in order, as one document's slugger would. */
const slugs = (...headings: string[]) => headings.map(slugger());

test('slugs the app docs’ headings the way GitHub does', () => {
  // A heading's text content: `### 2. Create `.env`` reads "2. Create .env".
  assert.deepEqual(
    slugs(
      '4. Create the league',
      '2. Create .env',
      'For commissioners',
      'Joining a league',
      'Recover a league with no commissioner',
    ),
    [
      '4-create-the-league',
      '2-create-env',
      'for-commissioners',
      'joining-a-league',
      'recover-a-league-with-no-commissioner',
    ],
  );
});

test('numbers repeated headings -1, -2, and so on', () => {
  assert.deepEqual(slugs('Troubleshooting', 'Troubleshooting', 'Troubleshooting'), [
    'troubleshooting',
    'troubleshooting-1',
    'troubleshooting-2',
  ]);
});

test('skips a number that an earlier heading already took', () => {
  assert.deepEqual(slugs('Step', 'Step-1', 'Step'), ['step', 'step-1', 'step-2']);
});

test('keeps non-ASCII letters, numbers, marks, _ and -, and drops emoji and punctuation', () => {
  assert.deepEqual(slugs('Größe 🍺 & Ölfass!', 'Café snake_case x-y ½ (v2.0)?'), [
    'größe---ölfass',
    'café-snake_case-x-y-½-v20',
  ]);
});

test('starts each document from scratch', () => {
  assert.deepEqual([slugger()('Privacy'), slugger()('Privacy')], ['privacy', 'privacy']);
});
