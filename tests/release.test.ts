import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { promisify } from 'node:util';
import {
  checkPreconditions,
  checkSmoke,
  parseHost,
  parseTag,
  pipe,
  remote,
  renderCompose,
  run,
  sshArgs,
  tagsToPrune,
} from '../scripts/release.ts';
import { loadConfig } from '../src/config.ts';

const exec = promisify(execFile);
const root = join(import.meta.dirname, '..');

const tempDirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'bdl-release-'));
  tempDirs.push(dir);
  return dir;
}
after(() => Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }))));

const TAG = 'abcdef012345';

const VALID = {
  siteOrigin: 'https://example.com',
  hostedLeague: { name: 'Example League', appOrigin: 'https://app.example.com' },
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
};

describe('--host', () => {
  for (const host of [
    '-oProxyCommand=x',
    '-p',
    '',
    'site host',
    'site;reboot',
    'site|reboot',
    '$(reboot)',
    '`reboot`',
    'site\nreboot',
    'deploy@-oProxyCommand',
    'a@b@c',
  ]) {
    test(`refuses ${JSON.stringify(host)}`, () => {
      assert.throws(() => parseHost(host), { name: 'ReleaseError', message: /^--host: / });
    });
  }

  test('is required', () => {
    assert.throws(() => parseHost(undefined), { name: 'ReleaseError', message: /^--host: / });
  });

  for (const host of ['bdl-site', 'deploy@site.example.com', 'vps_1', '203.0.113.7']) {
    test(`accepts the alias or user@host ${host}`, () => {
      assert.equal(parseHost(host), host);
    });
  }

  test('goes to ssh after --, so ssh never reads it as an option', () => {
    const args = sshArgs('bdl-site', 'docker load');
    assert.equal(args[0], 'ssh');
    assert.deepEqual(args.slice(-3), ['--', 'bdl-site', 'docker load']);
    assert.equal(args.indexOf('--'), args.length - 3);
  });

  test('never forwards the agent, X11, or ports, whatever the user’s ssh config says', () => {
    const options = sshArgs('bdl-site', 'docker load').slice(1, -3);
    for (const option of ['-a', '-x']) assert.ok(options.includes(option), option);
    assert.ok(options.join(' ').includes('-o ClearAllForwardings=yes'), options.join(' '));
  });

  test('gives up on a host that does not answer, or a connection that goes dead', () => {
    const options = sshArgs('bdl-site', 'docker load').slice(1, -3).join(' ');
    assert.match(options, /-o ConnectTimeout=\d+/);
    assert.match(options, /-o ServerAliveInterval=\d+ -o ServerAliveCountMax=\d+/);
  });
});

describe('--rollback', () => {
  test('accepts a 12-character lowercase hex tag', () => {
    assert.equal(parseTag(TAG, '--rollback'), TAG);
  });

  for (const tag of ['ABCDEF012345', 'abcdef01234', `${TAG}0`, `${TAG};reboot`, '']) {
    test(`refuses ${JSON.stringify(tag)}`, () => {
      assert.throws(() => parseTag(tag, '--rollback'), {
        name: 'ReleaseError',
        message: /^--rollback: /,
      });
    });
  }
});

describe('the rendered compose file', () => {
  test('names the released image by its literal tag, with no ${ left in it', async () => {
    const rendered = renderCompose(await readFile(join(root, 'compose.yaml'), 'utf8'), TAG);
    assert.match(rendered, /^ +image: beer-die-league-site:abcdef012345$/m);
    assert.ok(!rendered.includes('${'), rendered);
  });

  test('keeps an escaped $$ for the container’s own shell', () => {
    const template = 'image: beer-die-league-site:${SITE_TAG:?}\ntest: "$$SITE_ORIGIN/"\n';
    assert.equal(
      renderCompose(template, TAG),
      'image: beer-die-league-site:abcdef012345\ntest: "$$SITE_ORIGIN/"\n',
    );
  });

  test('is refused for a template without the image line', () => {
    assert.throws(() => renderCompose('image: beer-die-league-site:latest\n', TAG), {
      name: 'ReleaseError',
      message: /^compose\.yaml: /,
    });
  });

  test('is refused for a template with the image line twice', () => {
    const line = 'image: beer-die-league-site:${SITE_TAG:?}\n';
    assert.throws(() => renderCompose(line + line, TAG), {
      name: 'ReleaseError',
      message: /^compose\.yaml: /,
    });
  });

  for (const other of ['${OTHER}', '$OTHER', '$$$OTHER']) {
    test(`is refused for a template that interpolates anything else, like ${other}`, () => {
      const template = `image: beer-die-league-site:\${SITE_TAG:?}\nx: ${other}\n`;
      assert.throws(() => renderCompose(template, TAG), {
        name: 'ReleaseError',
        message: /^compose\.yaml: /,
      });
    });
  }

  test('is refused for a tag that is not 12 hex characters', () => {
    assert.throws(() => renderCompose('image: beer-die-league-site:${SITE_TAG:?}\n', 'latest'), {
      name: 'ReleaseError',
    });
  });
});

describe('writing compose.yaml on the host', () => {
  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
  /** Runs the remote command in a local shell, with `home` as the host's home directory. */
  const write = (home: string, input: string, digest: string) =>
    spawnSync('sh', ['-c', remote.writeCompose(digest)], {
      input,
      env: { PATH: process.env.PATH, HOME: home },
    }).status;
  const COMPOSE = 'services:\n  site:\n    read_only: true\n';

  test('installs the file once all of it has arrived', async () => {
    const home = await tempDir();
    assert.equal(write(home, COMPOSE, sha256(COMPOSE)), 0);
    assert.equal(await readFile(join(home, 'beer-die-league-site/compose.yaml'), 'utf8'), COMPOSE);
  });

  test('keeps the previous file when the input is cut short', async () => {
    const home = await tempDir();
    write(home, 'previous: release\n', sha256('previous: release\n'));
    assert.notEqual(write(home, COMPOSE.slice(0, 20), sha256(COMPOSE)), 0);
    assert.equal(
      await readFile(join(home, 'beer-die-league-site/compose.yaml'), 'utf8'),
      'previous: release\n',
    );
  });

  test('refuses a digest that is not 64 hex characters', () => {
    assert.throws(() => remote.writeCompose(`${'a'.repeat(63)}' ; reboot`), {
      name: 'ReleaseError',
    });
  });
});

describe('starting the site on the host', () => {
  test('uses only the written compose.yaml, ignoring any override file or .env beside it', () => {
    assert.equal(
      remote.up,
      'cd ~/beer-die-league-site && docker compose -f compose.yaml -p beer-die-league-site ' +
        '--env-file /dev/null up -d --wait --wait-timeout 300',
    );
  });
});

describe('a remote command that names an image', () => {
  test('is built from constants and the hex tag', () => {
    assert.equal(
      remote.removeImages([TAG, '0123456789ab']),
      'docker image rm beer-die-league-site:abcdef012345 beer-die-league-site:0123456789ab',
    );
    assert.equal(
      remote.imageExists(TAG),
      "docker image inspect --format '{{.Id}}' beer-die-league-site:abcdef012345",
    );
  });

  test('refuses a tag that is not 12 hex characters', () => {
    assert.throws(() => remote.removeImages([TAG, 'x; reboot']), { name: 'ReleaseError' });
    assert.throws(() => remote.imageExists('$(reboot)'), { name: 'ReleaseError' });
  });
});

describe('pruning', () => {
  const listing = [
    'eeeeeeeeeeee',
    'dddddddddddd',
    'cccccccccccc',
    'bbbbbbbbbbbb',
    'aaaaaaaaaaaa',
    '<none>',
    'latest',
    '',
  ].join('\n');

  test('keeps the three newest release images, the current one among them', () => {
    assert.deepEqual(tagsToPrune(listing, 'eeeeeeeeeeee'), ['bbbbbbbbbbbb', 'aaaaaaaaaaaa']);
  });

  test('always keeps the current image, even when it is older than the rest', () => {
    assert.deepEqual(tagsToPrune(listing, 'aaaaaaaaaaaa'), ['cccccccccccc', 'bbbbbbbbbbbb']);
  });

  test('never touches a tag that is not a release tag', () => {
    const pruned = tagsToPrune(listing, 'eeeeeeeeeeee');
    assert.ok(!pruned.includes('<none>') && !pruned.includes('latest'));
  });

  test('prunes nothing when there are three or fewer', () => {
    assert.deepEqual(tagsToPrune('cccccccccccc\nbbbbbbbbbbbb\naaaaaaaaaaaa\n', 'cccccccccccc'), []);
  });
});

describe('the smoke check', () => {
  const URL = 'https://example.com/';
  const CSP = "default-src 'none'; style-src 'self'; img-src 'self'";

  test('passes a 200 with the CSP', () => {
    checkSmoke(URL, 200, new Headers({ 'content-security-policy': CSP }));
  });

  for (const status of [301, 404, 502]) {
    test(`fails a ${status}`, () => {
      assert.throws(
        () => checkSmoke(URL, status, new Headers({ 'content-security-policy': CSP })),
        { name: 'ReleaseError', message: new RegExp(`^smoke check: .*${status}`) },
      );
    });
  }

  test('fails a 200 without the CSP', () => {
    assert.throws(() => checkSmoke(URL, 200, new Headers()), {
      name: 'ReleaseError',
      message: /^smoke check: .*Content-Security-Policy/,
    });
  });

  test('fails a 200 whose CSP does not start with default-src none', () => {
    const headers = new Headers({ 'content-security-policy': "script-src 'self'" });
    assert.throws(() => checkSmoke(URL, 200, headers), {
      name: 'ReleaseError',
      message: /^smoke check: .*Content-Security-Policy/,
    });
  });
});

/** The fixture repos' git, isolated from the developer's own git config. */
const GIT_ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_AUTHOR_DATE: '2001-02-03T04:05:06Z',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_DATE: '2001-02-03T04:05:06Z',
};
async function git(checkout: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec('git', ['-C', checkout, ...args], { env: GIT_ENV });
  return stdout.trim();
}

async function commit(checkout: string, file: string, contents: string): Promise<string> {
  await writeFile(join(checkout, file), contents);
  await git(checkout, 'add', '--all');
  await git(checkout, 'commit', '--quiet', '--message', `Write ${file}`);
  return git(checkout, 'rev-parse', 'HEAD');
}

/** A checkout of the site on main, with one commit pushed to a bare origin beside it. */
async function siteRepo(): Promise<{ checkout: string; origin: string; sha: string }> {
  const dir = await tempDir();
  const origin = join(dir, 'origin.git');
  const checkout = join(dir, 'site');
  await exec('git', ['init', '--quiet', '--bare', '--initial-branch', 'main', origin], {
    env: GIT_ENV,
  });
  await exec('git', ['init', '--quiet', '--initial-branch', 'main', checkout], { env: GIT_ENV });
  await git(checkout, 'remote', 'add', 'origin', origin);
  const sha = await commit(checkout, 'README.md', 'the site\n');
  await git(checkout, 'push', '--quiet', 'origin', 'main');
  return { checkout, origin, sha };
}

/** checkPreconditions for `checkout`, with no overrides and a valid config unless given. */
function preconditions(checkout: string, options: { env?: object; rawConfig?: unknown } = {}) {
  return checkPreconditions({
    root: checkout,
    env: options.env ?? {},
    rawConfig: options.rawConfig ?? VALID,
  });
}

describe('the release preconditions', () => {
  test('pass on a clean main that matches origin/main, and give its commit', async () => {
    const { checkout, sha } = await siteRepo();
    const { sha: released, config } = await preconditions(checkout);
    assert.equal(released, sha);
    assert.equal(config.siteOrigin, 'https://example.com');
  });

  test('refuse a modified tracked file', async () => {
    const { checkout } = await siteRepo();
    await writeFile(join(checkout, 'README.md'), 'edited\n');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^working tree: .*README\.md/,
    });
  });

  test('refuse a staged change', async () => {
    const { checkout } = await siteRepo();
    await writeFile(join(checkout, 'README.md'), 'edited\n');
    await git(checkout, 'add', 'README.md');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^working tree: /,
    });
  });

  test('refuse an untracked file', async () => {
    const { checkout } = await siteRepo();
    await writeFile(join(checkout, 'stray.css'), 'body {}\n');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^working tree: .*stray\.css/,
    });
  });

  test('refuse a branch other than main, even at origin/main', async () => {
    const { checkout } = await siteRepo();
    await git(checkout, 'switch', '--quiet', '--create', 'feat/next');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^branch: .*feat\/next/,
    });
  });

  test('refuse a detached HEAD', async () => {
    const { checkout } = await siteRepo();
    await git(checkout, 'switch', '--quiet', '--detach', 'HEAD');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^branch: /,
    });
  });

  test('refuse a HEAD ahead of origin/main', async () => {
    const { checkout } = await siteRepo();
    await commit(checkout, 'unpushed.txt', 'not on origin yet\n');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^HEAD: /,
    });
  });

  test('fetch first, and refuse a HEAD behind origin/main', async () => {
    const { checkout, origin } = await siteRepo();
    const other = join(await tempDir(), 'other');
    await exec('git', ['clone', '--quiet', origin, other], { env: GIT_ENV });
    await commit(other, 'merged.txt', 'merged elsewhere\n');
    await git(other, 'push', '--quiet', 'origin', 'main');
    await assert.rejects(preconditions(checkout), {
      name: 'ReleaseError',
      message: /^HEAD: /,
    });
  });

  for (const [name, value] of [
    ['SITE_ORIGIN', 'https://localhost:8443'],
    ['APP_ORIGIN', 'https://app.localhost'],
  ] as const) {
    test(`refuse a ${name} override`, async () => {
      const { checkout } = await siteRepo();
      await assert.rejects(preconditions(checkout, { env: { [name]: value } }), {
        name: 'ReleaseError',
        message: new RegExp(`^${name}: `),
      });
    });
  }

  test('treat an empty override as unset', async () => {
    const { checkout, sha } = await siteRepo();
    const { sha: released } = await preconditions(checkout, {
      env: { SITE_ORIGIN: '', APP_ORIGIN: '' },
    });
    assert.equal(released, sha);
  });

  test('refuse a localhost site origin', async () => {
    const { checkout } = await siteRepo();
    const rawConfig = { ...VALID, siteOrigin: 'https://localhost' };
    await assert.rejects(preconditions(checkout, { rawConfig }), {
      name: 'ConfigError',
      message: /^siteOrigin: /,
    });
  });

  test('refuse a localhost app origin', async () => {
    const { checkout } = await siteRepo();
    const rawConfig = {
      ...VALID,
      hostedLeague: { ...VALID.hostedLeague, appOrigin: 'https://127.0.0.1' },
    };
    await assert.rejects(preconditions(checkout, { rawConfig }), {
      name: 'ConfigError',
      message: /^hostedLeague\.appOrigin: /,
    });
  });
});

describe('running commands', () => {
  const node = process.execPath;

  test('run passes its input to the command and returns the output it captures', async () => {
    const echo = 'process.stdin.pipe(process.stdout)';
    assert.equal(
      await run([node, '-e', echo], { input: 'compose: yes\n', capture: true }),
      'compose: yes\n',
    );
  });

  test('run fails, naming the command, when it exits non-zero', async () => {
    await assert.rejects(run([node, '-e', 'process.exit(3)']), {
      name: 'ReleaseError',
      message: /exited with code 3/,
    });
  });

  test('pipe passes every byte of the first command’s output to the second', async () => {
    const out = join(await tempDir(), 'out');
    const produce = "process.stdout.write(Buffer.alloc(4 * 1024 * 1024, 'x'))";
    const consume =
      'const c = []; process.stdin.on("data", (d) => c.push(d)); ' +
      'process.stdin.on("end", () => require("fs").writeFileSync(process.argv[1], Buffer.concat(c)))';
    await pipe([node, '-e', produce], [node, '-e', consume, out]);
    assert.equal((await readFile(out)).length, 4 * 1024 * 1024);
  });

  test('pipe fails when the first command exits non-zero', async () => {
    await assert.rejects(
      pipe([node, '-e', 'process.exit(3)'], [node, '-e', 'process.stdin.resume()']),
      {
        name: 'ReleaseError',
        message: /exited with code 3/,
      },
    );
  });

  test(
    'pipe fails, rather than hanging, when the second command exits early',
    { timeout: 20_000 },
    async () => {
      // Writes until its stdout closes.
      const endless =
        'const b = Buffer.alloc(65536); process.stdout.on("error", () => process.exit(141)); ' +
        '(function w() { while (process.stdout.write(b)); process.stdout.once("drain", w); })()';
      await assert.rejects(pipe([node, '-e', endless], [node, '-e', 'process.exit(4)']), {
        name: 'ReleaseError',
        message: /exited with code 4/,
      });
    },
  );

  test(
    'pipe fails, rather than hanging, when a command does not exist',
    { timeout: 20_000 },
    async () => {
      await assert.rejects(pipe(['bdl-no-such-command'], [node, '-e', 'process.stdin.resume()']), {
        name: 'ReleaseError',
        message: /bdl-no-such-command/,
      });
      await assert.rejects(
        pipe([node, '-e', 'process.stdout.write("x")'], ['bdl-no-such-command']),
        {
          name: 'ReleaseError',
          message: /bdl-no-such-command/,
        },
      );
    },
  );
});

describe('the image', () => {
  test('defaults its site address to site.config.ts’s siteOrigin', async () => {
    const dockerfile = await readFile(join(root, 'Dockerfile'), 'utf8');
    const site = dockerfile.slice(dockerfile.search(/^FROM .* AS site$/m));
    const [, address] = /^ARG SITE_ORIGIN=(\S+)$/m.exec(site) ?? [];
    assert.equal(address, loadConfig({}).siteOrigin);
  });
});

describe('`node scripts/release.ts`', () => {
  test('exits 1, naming the problem, for a --host that ssh would read as an option', async () => {
    await assert.rejects(
      exec(process.execPath, ['scripts/release.ts', '--host=-oProxyCommand=x'], { cwd: root }),
      (err: { code?: unknown; stderr?: unknown }) =>
        err.code === 1 && typeof err.stderr === 'string' && err.stderr.includes('--host: '),
    );
  });

  test('exits 1, naming the problem, without --host', async () => {
    await assert.rejects(
      exec(process.execPath, ['scripts/release.ts'], { cwd: root }),
      (err: { code?: unknown; stderr?: unknown }) =>
        err.code === 1 && typeof err.stderr === 'string' && err.stderr.includes('--host: '),
    );
  });
});
