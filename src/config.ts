// Loads and validates site.config.ts (SPEC §3.3). Any problem throws a ConfigError whose message
// starts with the field's name. Dev and test builds may override the two origins through the
// non-secret SITE_ORIGIN and APP_ORIGIN environment variables, which are the only way to use a
// localhost origin.
import siteConfig from '../site.config.ts';

export type HostedLeague = {
  /** Plain text, 2–60 characters. Always rendered escaped. */
  name: string;
  /** The app's bare https: origin, with no trailing slash. */
  appOrigin: string;
};

export type SiteConfig = {
  /** This site's bare https: origin, with no trailing slash. */
  siteOrigin: string;
  /** The league the app hosts, or null to hide Sign in and the "Play in …" card. */
  hostedLeague: HostedLeague | null;
  /** The app's repository: https://github.com/<owner>/<repo>. */
  appRepo: string;
};

/** The dev and test overrides. An empty value counts as unset, as Docker passes unset build args. */
export type OriginOverrides = { SITE_ORIGIN?: string | undefined; APP_ORIGIN?: string | undefined };

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const GITHUB_REPO = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/** The committed site.config.ts, validated, with `overrides` applied. */
export function loadConfig(overrides: OriginOverrides): SiteConfig {
  return validateConfig(siteConfig, overrides);
}

export function validateConfig(raw: unknown, overrides: OriginOverrides): SiteConfig {
  const config = fields(raw, 'site.config.ts', ['siteOrigin', 'hostedLeague', 'appRepo']);

  let siteOrigin = origin(config.siteOrigin, 'siteOrigin', false);
  let hostedLeague = league(config.hostedLeague);
  if (typeof config.appRepo !== 'string' || !GITHUB_REPO.test(config.appRepo)) {
    fail('appRepo', 'must be https://github.com/<owner>/<repo>');
  }

  if (overrides.SITE_ORIGIN) siteOrigin = origin(overrides.SITE_ORIGIN, 'SITE_ORIGIN', true);
  if (overrides.APP_ORIGIN) {
    if (hostedLeague === null) fail('APP_ORIGIN', 'is set, but hostedLeague is null');
    hostedLeague = { ...hostedLeague, appOrigin: origin(overrides.APP_ORIGIN, 'APP_ORIGIN', true) };
  }

  if (hostedLeague?.appOrigin === siteOrigin) {
    fail('hostedLeague.appOrigin', 'must differ from siteOrigin');
  }
  return { siteOrigin, hostedLeague, appRepo: config.appRepo };
}

function league(value: unknown): HostedLeague | null {
  if (value === null) return null;
  const { name, appOrigin } = fields(value, 'hostedLeague', ['name', 'appOrigin']);
  const length = typeof name === 'string' ? [...name].length : 0;
  if (typeof name !== 'string' || length < 2 || length > 60 || /\p{Cc}/u.test(name)) {
    fail('hostedLeague.name', 'must be 2–60 characters of plain text, with no control characters');
  }
  return { name, appOrigin: origin(appOrigin, 'hostedLeague.appOrigin', false) };
}

/** A bare https: origin: no path other than /, and no query, fragment, or userinfo. */
function origin(value: unknown, field: string, allowLocal: boolean): string {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (
    url === null ||
    url.protocol !== 'https:' ||
    (value !== url.origin && value !== `${url.origin}/`)
  ) {
    fail(
      field,
      `must be a bare https: origin, like https://example.com (got ${JSON.stringify(value)})`,
    );
  }
  if (!allowLocal && isLocal(url.hostname)) {
    fail(field, 'may be localhost only through the SITE_ORIGIN or APP_ORIGIN override');
  }
  return url.origin;
}

function isLocal(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(hostname)
  );
}

/** `value` as an object, refusing any key not in `allowed` so that a typo fails loudly. */
function fields<K extends string>(
  value: unknown,
  field: string,
  allowed: readonly K[],
): Record<K, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(field, field === 'hostedLeague' ? 'must be an object or null' : 'must be an object');
  }
  for (const key of Object.keys(value)) {
    if (!(allowed as readonly string[]).includes(key)) {
      fail(field === 'site.config.ts' ? key : `${field}.${key}`, 'is not a known field');
    }
  }
  return value as Record<K, unknown>;
}

function fail(field: string, problem: string): never {
  throw new ConfigError(`${field}: ${problem}`);
}
