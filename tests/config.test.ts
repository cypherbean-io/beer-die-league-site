import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ConfigError, loadConfig, validateConfig, type OriginOverrides } from '../src/config.ts';

const valid = {
  siteOrigin: 'https://example.com',
  hostedLeague: { name: 'Example League', appOrigin: 'https://app.example.com' },
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
};

/** The valid config with some of the hosted league's fields replaced. */
const withLeague = (league: Partial<typeof valid.hostedLeague>) => ({
  ...valid,
  hostedLeague: { ...valid.hostedLeague, ...league },
});

/** Asserts that validation fails with a ConfigError whose message starts with `field`. */
function assertRejected(raw: unknown, field: string, overrides: OriginOverrides = {}) {
  assert.throws(() => validateConfig(raw, overrides), {
    name: 'ConfigError',
    message: new RegExp(`^${field.replaceAll('.', '\\.')}: `),
  });
}

describe('validateConfig', () => {
  test('accepts a config with a hosted league', () => {
    assert.deepEqual(validateConfig(valid, {}), valid);
  });

  test('accepts a config whose hostedLeague is null', () => {
    const config = { ...valid, hostedLeague: null };
    assert.deepEqual(validateConfig(config, {}), config);
  });

  test('accepts an origin with a trailing slash, and drops the slash', () => {
    const config = validateConfig({ ...valid, siteOrigin: 'https://example.com/' }, {});
    assert.equal(config.siteOrigin, 'https://example.com');
  });

  test('rejects an http: site origin', () => {
    assertRejected({ ...valid, siteOrigin: 'http://example.com' }, 'siteOrigin');
  });

  test('rejects an http: app origin', () => {
    assertRejected(withLeague({ appOrigin: 'http://app.example.com' }), 'hostedLeague.appOrigin');
  });

  for (const [what, origin] of [
    ['a path', 'https://example.com/league'],
    ['a query', 'https://example.com/?a=1'],
    ['an empty query', 'https://example.com/?'],
    ['a fragment', 'https://example.com/#top'],
    ['userinfo', 'https://someone@example.com'],
  ]) {
    test(`rejects an origin with ${what}`, () => {
      assertRejected({ ...valid, siteOrigin: origin }, 'siteOrigin');
    });
  }

  test('rejects an app origin equal to the site origin', () => {
    assertRejected(withLeague({ appOrigin: 'https://example.com' }), 'hostedLeague.appOrigin');
  });

  test('rejects a localhost origin in the file', () => {
    assertRejected({ ...valid, siteOrigin: 'https://localhost:8443' }, 'siteOrigin');
  });

  test('accepts localhost origins through the SITE_ORIGIN and APP_ORIGIN overrides', () => {
    const config = validateConfig(valid, {
      SITE_ORIGIN: 'https://localhost:8443',
      APP_ORIGIN: 'https://localhost:9443',
    });
    assert.equal(config.siteOrigin, 'https://localhost:8443');
    assert.equal(config.hostedLeague?.appOrigin, 'https://localhost:9443');
  });

  test('treats an empty override as unset', () => {
    assert.deepEqual(validateConfig(valid, { SITE_ORIGIN: '', APP_ORIGIN: '' }), valid);
  });

  test('rejects an override that is not a bare https: origin', () => {
    assertRejected(valid, 'SITE_ORIGIN', { SITE_ORIGIN: 'http://localhost:8443' });
  });

  test('rejects an APP_ORIGIN override when hostedLeague is null', () => {
    assertRejected({ ...valid, hostedLeague: null }, 'APP_ORIGIN', {
      APP_ORIGIN: 'https://localhost:9443',
    });
  });

  test('rejects a league name shorter than 2 characters', () => {
    assertRejected(withLeague({ name: 'X' }), 'hostedLeague.name');
  });

  test('rejects a league name longer than 60 characters', () => {
    assertRejected(withLeague({ name: 'x'.repeat(61) }), 'hostedLeague.name');
  });

  test('accepts league names of exactly 2 and 60 characters', () => {
    for (const name of ['XY', 'x'.repeat(60)]) {
      assert.equal(validateConfig(withLeague({ name }), {}).hostedLeague?.name, name);
    }
  });

  test('rejects a league name containing a control character', () => {
    assertRejected(withLeague({ name: 'Two\nLines' }), 'hostedLeague.name');
  });

  for (const appRepo of [
    'https://gitlab.com/cypherbean-io/beer-die-league',
    'http://github.com/cypherbean-io/beer-die-league',
    'https://github.com/cypherbean-io',
    'https://github.com/cypherbean-io/beer-die-league/tree/main',
  ]) {
    test(`rejects the appRepo ${appRepo}`, () => {
      assertRejected({ ...valid, appRepo }, 'appRepo');
    });
  }

  test('rejects an unknown field, so a typo is not silently ignored', () => {
    assertRejected({ ...valid, hostedleague: null }, 'hostedleague');
  });

  test('throws ConfigError, not a generic error, when the export is not an object', () => {
    assert.throws(() => validateConfig(undefined, {}), ConfigError);
  });
});

describe('loadConfig', () => {
  test('accepts the committed site.config.ts', () => {
    assert.doesNotThrow(() => loadConfig({}));
  });
});
