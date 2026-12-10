// The site container's hardening (SPEC §3.8, §5.3), read back through `docker inspect`.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import { compose } from './support.ts';

type Inspect = {
  Config: { User: string };
  HostConfig: {
    CapAdd: string[] | null;
    CapDrop: string[] | null;
    Privileged: boolean;
    ReadonlyRootfs: boolean;
    SecurityOpt: string[] | null;
  };
};

let container: Inspect;
before(async () => {
  const id = (await compose('ps', '-q', 'site')).trim();
  assert.match(id, /^[0-9a-f]+$/, 'the test stack is not running: npm run stack -- up -d --wait');
  const { stdout } = await promisify(execFile)('docker', ['inspect', id]);
  [container] = JSON.parse(stdout) as [Inspect];
});

describe('the site container', () => {
  test('drops every capability and adds none', () => {
    assert.deepEqual(container.HostConfig.CapDrop, ['ALL']);
    assert.ok(!container.HostConfig.CapAdd?.length, String(container.HostConfig.CapAdd));
    assert.equal(container.HostConfig.Privileged, false);
  });

  test('has a read-only root filesystem', () => {
    assert.equal(container.HostConfig.ReadonlyRootfs, true);
  });

  test('runs as a non-root user', async () => {
    assert.doesNotMatch(container.Config.User, /^(|root|0)(:|$)/);
    assert.notEqual((await compose('exec', '-T', 'site', 'id', '-u')).trim(), '0');
  });

  test('sets no-new-privileges', () => {
    assert.ok(
      container.HostConfig.SecurityOpt?.includes('no-new-privileges:true'),
      String(container.HostConfig.SecurityOpt),
    );
  });
});
