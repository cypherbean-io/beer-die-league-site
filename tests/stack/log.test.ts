// The redacted access log (SPEC §4.4, §5.3), read back through `docker compose logs site`.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { compose, HTTP_ORIGIN, request } from './support.ts';

/** The Caddyfile inside the site image. */
const CADDYFILE = '/etc/caddy/Caddyfile';

type LogEntry = { logger?: unknown; request?: { uri?: unknown } };

/** The site's log so far, one entry per line, each as its raw text and, if it's JSON, parsed. */
async function logLines(): Promise<{ text: string; entry: LogEntry | undefined }[]> {
  const logs = await compose('logs', '--no-log-prefix', '--no-color', 'site');
  return logs
    .split('\n')
    .filter((text) => text.trim() !== '')
    .map((text) => {
      try {
        return { text, entry: JSON.parse(text) as LogEntry };
      } catch {
        return { text, entry: undefined };
      }
    });
}

/** The raw access-log lines for requests to `path`, with or without a query. */
async function accessLines(path: string): Promise<string[]> {
  return (await logLines())
    .filter(({ entry }) => {
      const uri = entry?.request?.uri;
      return (
        typeof entry?.logger === 'string' &&
        entry.logger.startsWith('http.log.access') &&
        typeof uri === 'string' &&
        (uri === path || uri.startsWith(`${path}?`))
      );
    })
    .map(({ text }) => text);
}

/**
 * Sends a request to `path` and returns its access-log line. Caddy writes the line once the
 * response is done, so it may reach the log a moment after the response reaches us.
 */
async function requestAndReadLog(
  path: string,
  query: string,
  headers: Record<string, string | string[]> = {},
): Promise<string> {
  const before = (await accessLines(path)).length;
  await request(`${path}${query}`, { headers });
  for (let attempt = 0; attempt < 50; attempt++) {
    const lines = await accessLines(path);
    if (lines.length > before) return lines.at(-1)!;
    await delay(100);
  }
  assert.fail(`no access-log line for ${path} appeared`);
}

const VISITOR = {
  'user-agent': 'RedactionProbe/1.0 (stack-test-user-agent)',
  cookie: 'session=stack-test-cookie-value',
  authorization: 'Bearer stack-test-authorization-value',
  'x-forwarded-for': '10.1.2.3',
  'accept-language': 'fr-CA-x-stack-test',
  referer: 'https://ref.example/p?q=x',
};

describe('the access log', () => {
  test('keeps the method, path, status, and referer origin of a request', async () => {
    const line = await requestAndReadLog('/index.html', '?email=a@b.c', VISITOR);
    const entry = JSON.parse(line);
    assert.equal(entry.request.uri, '/index.html', line);
    assert.equal(entry.request.method, 'GET', line);
    assert.equal(entry.request.host, 'localhost:8443', line);
    assert.equal(entry.request.proto, 'HTTP/1.1', line);
    assert.equal(entry.status, 200, line);
    assert.equal(entry.referer_origin, 'https://ref.example', line);
    for (const field of ['size', 'bytes_read', 'duration']) {
      assert.equal(typeof entry[field], 'number', `${field}: ${line}`);
    }
  });

  test('records nothing that identifies the visitor: no address, header, query, or Referer path', async () => {
    const line = await requestAndReadLog('/index.html', '?email=a@b.c', VISITOR);
    // Every header value but the Referer's, whose origin is logged; '/p' and '?' cover its rest.
    const { referer: _, ...identifying } = VISITOR;
    const forbidden = [
      '10.1.2.3',
      'a@b.c',
      '?',
      '/p',
      ...Object.values(identifying),
      'stack-test',
      'remote_ip',
      'remote_port',
      'client_ip',
      'headers',
      'tls',
    ];
    for (const text of forbidden) assert.ok(!line.includes(text), `${text} in ${line}`);
  });

  test('keeps only the scheme and host of a Referer, whatever its form', async () => {
    // Each Referer → the referer_origin it must log. A Referer sent twice reaches Caddy joined
    // with a comma.
    const referers: [string | string[], string][] = [
      ['https://ref.example/p?q=x', 'https://ref.example'],
      ['http://ref.example:8080/p', 'http://ref.example:8080'],
      ['HTTPS://ref.example/upper?leak=1', 'HTTPS://ref.example'],
      ['https://user:leak@ref.example/p', 'https://ref.example'],
      ['https://user@leak@ref.example/p', 'https://ref.example'],
      ['https://ref.example leak/p', 'https://ref.example'],
      ['android-app://com.example.leak/inbox', ''],
      ['ref.example/leak?q=x', ''],
      [['https://ref.example', 'name=leak;email=leak@mail.example'], 'https://ref.example'],
    ];
    for (const [referer, origin] of referers) {
      const line = await requestAndReadLog('/index.html', '', { referer });
      assert.equal(JSON.parse(line).referer_origin, origin, `${String(referer)}: ${line}`);
      assert.ok(!line.includes('leak'), `${String(referer)}: ${line}`);
    }
  });

  test('a request for any other host, or to the HTTP redirect, leaves no visitor data in the log', async () => {
    const probe = {
      'user-agent': 'HostProbe/1.0 (leak-user-agent)',
      'x-forwarded-for': '10.9.8.7',
    };
    const requests = [
      { origin: undefined, host: 'evil.example' },
      { origin: undefined, host: '127.0.0.1:8443' },
      { origin: undefined, host: 'localhost.:8443' },
      { origin: HTTP_ORIGIN, host: 'evil.example' },
      { origin: HTTP_ORIGIN, host: 'localhost:8080' },
    ];
    for (const { origin, host } of requests) {
      await request('/host-probe?leak-query=1', { origin, headers: { ...probe, host } });
    }
    // Once a later request's line is in the log, so is any line that the probes caused.
    await requestAndReadLog('/index.html', '');
    const leaks = (await logLines())
      .map(({ text }) => text)
      .filter((text) => text.includes('leak-') || text.includes('10.9.8.7'));
    assert.deepEqual(leaks, []);
  });

  test('logs only the fields SPEC §4.4 names, and no others', async () => {
    const entry = JSON.parse(await requestAndReadLog('/index.html', '', VISITOR));
    assert.deepEqual(Object.keys(entry.request).sort(), ['host', 'method', 'proto', 'uri']);
    assert.deepEqual(Object.keys(entry).sort(), [
      'bytes_read',
      'duration',
      'level',
      'logger',
      'msg',
      'referer_origin',
      'request',
      'size',
      'status',
      'ts',
      'user_id',
    ]);
  });

  test('drops http.log.error at every level, in the config the container runs', async () => {
    // Caddy logs a 4xx handler error at DEBUG, below the default level, so the test below would
    // pass without the exclusion; only a 5xx, which no request here can cause, reaches INFO.
    const adapted = await compose('exec', '-T', 'site', 'caddy', 'adapt', '--config', CADDYFILE);
    const logs: Record<string, { include?: string[]; exclude?: string[] }> =
      JSON.parse(adapted).logging.logs;
    assert.ok(logs.default?.exclude?.includes('http.log.error'), adapted);
    for (const [name, log] of Object.entries(logs)) {
      assert.ok(!log.include?.some((logger) => logger.startsWith('http.log.error')), name);
    }
  });

  test('has no http.log.error entries after a 404', async () => {
    const line = await requestAndReadLog('/nope-error-log-probe', '?x=1', VISITOR);
    assert.equal(JSON.parse(line).status, 404, line);
    const errors = (await logLines()).filter(({ entry }) => entry?.logger === 'http.log.error');
    assert.deepEqual(
      errors.map(({ text }) => text),
      [],
    );
  });
});
