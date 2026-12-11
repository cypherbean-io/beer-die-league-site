// Helpers for the stack tests (SPEC §5.3). They run through `npm run test:stack`, against the
// test stack that `npm run stack -- up -d --wait` started.
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';

export { compose } from '../../scripts/stack.ts';

/** The test stack's origin, as compose.test.yaml builds and publishes it. */
export const ORIGIN = 'https://localhost:8443';

/** Its plain-HTTP listener, which only redirects to ORIGIN. */
export const HTTP_ORIGIN = 'http://localhost:8080';

/** The site's pages. The 404 page is served for any path that has no file. */
export const PAGES = ['/', '/host/', '/docs/', '/docs/user-guide/', '/docs/install/', '/privacy/'];

/** The headers every response carries (SPEC §3.8), with their exact values. */
export const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; " +
    "form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

export type Response = { status: number; headers: IncomingHttpHeaders; body: Buffer };

/**
 * Sends one request to the test stack, at ORIGIN unless `origin` says otherwise, and reads the
 * whole response. Unlike fetch, it sends `path` exactly as given, without resolving dot segments,
 * lets `headers` set Host and repeat a header, and neither asks for nor decodes any
 * Content-Encoding unless `headers` does.
 */
export function request(
  path: string,
  options: { method?: string; headers?: Record<string, string | string[]>; origin?: string } = {},
): Promise<Response> {
  const { protocol, hostname, port } = new URL(options.origin ?? ORIGIN);
  const send = protocol === 'http:' ? httpRequest : httpsRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      {
        hostname,
        port,
        // compose.test.yaml publishes the stack on 127.0.0.1 only.
        family: 4,
        // Node would take the SNI from a Host header; a probe with a foreign Host keeps this one.
        servername: hostname,
        path,
        method: options.method ?? 'GET',
        headers: options.headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}
