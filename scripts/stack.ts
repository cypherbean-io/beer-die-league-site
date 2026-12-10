// Runs the stack tests (SPEC §5.3) against the test stack that `npm run stack -- up -d --wait`
// started. Caddy serves https://localhost:8443 with a certificate from its own local CA, so this
// copies that CA's root out of the container and trusts it through NODE_EXTRA_CA_CERTS. Node
// reads that variable only at startup, so the tests run in a child process.
//
//   node scripts/stack.ts      (npm run test:stack)
//
// `npm run stack -- <args>` itself is plain `docker compose -f compose.test.yaml <args>`.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(import.meta.dirname, '..');

/** Where Caddy keeps its local CA's root certificate, in the caddy-data volume. */
const ROOT_CA = '/data/caddy/pki/authorities/local/root.crt';

/** Runs `docker compose` on the test stack, and returns its stdout. */
export async function compose(...args: string[]): Promise<string> {
  const { stdout } = await run(
    'docker',
    ['compose', '-f', join(root, 'compose.test.yaml'), ...args],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout;
}

/** Runs the stack tests, trusting the root certificate at `ca`, and returns their exit code. */
function runTests(ca: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--test', 'tests/stack/*.test.ts'], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, NODE_EXTRA_CA_CERTS: ca },
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), 'bdl-stack-'));
  try {
    const ca = join(dir, 'root.crt');
    try {
      await compose('cp', `site:${ROOT_CA}`, ca);
    } catch (err) {
      const reason = (err as { stderr?: unknown }).stderr;
      console.error(
        `test:stack: cannot copy Caddy's root CA out of the test stack. Is it up? ` +
          `Run npm run stack -- up -d --build --wait first.\n${typeof reason === 'string' ? reason.trim() : String(err)}`,
      );
      return 1;
    }
    return await runTests(ca);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exitCode = await main();
