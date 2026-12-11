// The production compose file (SPEC §3.8), as `npm run release` renders it, read back through
// `docker compose config`: the site runs hardened as the test stack does (hardening.test.ts), and
// its image only ever comes from `docker load`.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { renderCompose } from '../../scripts/release.ts';

const root = join(import.meta.dirname, '..', '..');
const TAG = 'abcdef012345';

type Service = {
  image: string;
  pull_policy?: string;
  restart?: string;
  cap_add?: string[];
  cap_drop?: string[];
  privileged?: boolean;
  security_opt?: string[];
  read_only?: boolean;
  tmpfs?: string[];
  ports?: { target: number; published: string; protocol: string }[];
  logging?: { driver: string; options: Record<string, string> };
  healthcheck?: { test: string[] };
};
type Config = { name: string; services: Record<string, Service> };

let dir: string;
let config: Config;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bdl-compose-'));
  const file = join(dir, 'compose.yaml');
  await writeFile(file, renderCompose(await readFile(join(root, 'compose.yaml'), 'utf8'), TAG));
  const { stdout } = await promisify(execFile)(
    'docker',
    ['compose', '-f', file, 'config', '--format', 'json'],
    { env: { PATH: process.env.PATH } },
  );
  config = JSON.parse(stdout) as Config;
});
after(() => rm(dir, { recursive: true, force: true }));

describe('the production compose file', () => {
  test('is its own project with the one site service', () => {
    assert.equal(config.name, 'beer-die-league-site');
    assert.deepEqual(Object.keys(config.services), ['site']);
  });

  test('runs the released image, and never pulls one', () => {
    const { site } = config.services;
    assert.equal(site?.image, `beer-die-league-site:${TAG}`);
    assert.equal(site?.pull_policy, 'never');
  });

  test('drops every capability, adds none, and sets no-new-privileges', () => {
    const { site } = config.services;
    assert.deepEqual(site?.cap_drop, ['ALL']);
    assert.ok(!site?.cap_add?.length && !site?.privileged);
    assert.deepEqual(site?.security_opt, ['no-new-privileges:true']);
  });

  test('has a read-only root filesystem with a tmpfs /tmp', () => {
    assert.equal(config.services.site?.read_only, true);
    assert.deepEqual(config.services.site?.tmpfs, ['/tmp']);
  });

  test('publishes 80, 443, and 443/udp', () => {
    const ports = config.services.site?.ports?.map(
      (p) => `${p.published}:${p.target}/${p.protocol}`,
    );
    assert.deepEqual(ports, ['80:80/tcp', '443:443/tcp', '443:443/udp']);
  });

  test('restarts unless stopped, and rotates its json-file log at 10 MB × 5', () => {
    const { site } = config.services;
    assert.equal(site?.restart, 'unless-stopped');
    assert.deepEqual(site?.logging, {
      driver: 'json-file',
      options: { 'max-size': '10m', 'max-file': '5' },
    });
  });

  test('checks its health through its own listener at SITE_ORIGIN', () => {
    const check = config.services.site?.healthcheck?.test.join(' ') ?? '';
    // `config` prints a compose file, so it escapes a literal $ as $$ again; the container's
    // shell gets $SITE_ORIGIN, as compose.test.yaml's healthcheck does.
    assert.match(check, /--connect-to ::127\.0\.0\.1: "\$\$SITE_ORIGIN\/"/);
  });
});
