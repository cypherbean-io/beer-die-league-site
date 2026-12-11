// The privacy page, /privacy/ (SPEC §3.4): exactly what this site's access log keeps (SPEC §4.4,
// the Caddyfile's log filter) and for how long. The app's own privacy is in its user guide.
import { html, type SafeHtml } from '../html.ts';
import { layout, type Site } from '../layout.ts';

export function privacy(site: Site): SafeHtml {
  return layout(site, {
    path: '/privacy/',
    title: 'Privacy · Beer Die League',
    description:
      'What this site records about a visit: a request log with no IP addresses and no ' +
      'headers, and no cookies, scripts, or third parties.',
    main: html`<h1>Privacy</h1>
<p class="lede">No cookies, no scripts, and no third parties: every file on this site comes from this site.</p>
<h2>What this site logs</h2>
<p>The web server keeps one line for each request, with only these fields:</p>
<ul>
<li>the time of the request;</li>
<li>the method, host, and protocol, such as <code>GET</code>, the site’s domain, and HTTP/2;</li>
<li>the path, without any query string;</li>
<li>the response’s status and size, the size of the request body, and how long it took;</li>
<li>the referring site’s scheme and host, such as <code>https://example.org</code>, without its path or query string.</li>
</ul>
<p>It doesn’t log your IP address, your browser’s user agent, cookies, or any other request header. The path is logged as requested, so whatever is typed into the address bar after the domain is logged too.</p>
<p>The log is kept until it’s rotated out: at most five files of 10 MB each. The server’s hosting provider may also log traffic at the network level.</p>
<h2>The app</h2>
<p>The Beer Die League app is separate from this site, at its own address. For what it stores and who can see it, see <a href="/docs/user-guide/#privacy">Privacy in the user guide</a>.</p>`,
  });
}
