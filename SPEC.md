Status: draft 2026-12-10

# Beer Die League promo site: v1

## 1. Problem

The Beer Die League app (public repo `cypherbean-io/beer-die-league`, MIT, checked out
locally as `../beer-die-league`) has no public front door.

- **Players and commissioners of the hosted league** have only the bare app origin and
  their invite links. A visitor who lands on the app sees a sign-in form with no context.
  The user guide exists only as Markdown inside a GitHub repo.
- **Organizers who might run it for their own league** have to find the repo and read
  `docs/install.md` raw. Nothing tells them what the app does, why the four-player
  confirmation model matters, or what running it involves.

Today nobody can learn what the app is, read its docs as web pages, or find their way to
sign-in or self-hosting from a single public URL.

## 2. Scope

### In

- A static site in this repo (`beer-die-league-site`), served by its own Caddy on its
  **own small VPS**, at its own origin (for example `example.com`, with the app at
  `app.example.com`). It shares nothing with the app's deployment.
- Two audiences, each with its own call to action on the landing page:
  - **Players** of the hosted league: **Sign in**, a link to the app origin.
  - **Organizers:** **Host your own**, which leads to `/host/`, the install guide, and
    the GitHub repo.
- Pages: `/`, `/host/`, `/docs/`, `/docs/user-guide/`, `/docs/install/`, `/privacy/`, and
  a `404` page. Also `robots.txt`, `sitemap.xml`, and a favicon.
- The app's `docs/user-guide.md`, `docs/install.md`, Barlow fonts (OFL), and screenshots,
  **vendored at a pinned app commit** by `npm run sync` and committed under `vendor/`.
- **Scripted screenshots**, produced in the *app* repo by a new Playwright spec (a
  prerequisite PR there, §3.7) and synced like the docs.
- A footer notice about drinking age and responsible play. No age gate.
- A **redacted access log**: no client IP, no request headers, no query strings (§4.4).
- `npm run release`: build the image locally and ship it to the VPS over SSH.
- Tests: unit and build tests (`node:test`), Caddy stack tests (Docker), and Playwright
  plus axe E2E tests (Docker).

### Out (explicitly)

- Embedding the app or its sign-in form. The site only links to the app.
- Any form: contact, waitlist, "request a league", newsletter. No email address is
  published. Questions go to GitHub Issues on the app repo.
- Cookies, client-side JavaScript, analytics scripts, and any third-party request (CDN,
  web fonts, embeds, badges).
- An age gate (click-through or cookie).
- App Store or Play badges and "coming soon" promises about native apps.
- Hosting leagues for other people.
- CI workflows (`.github/workflows/**`), a container registry, and automated deploys.
- Any change to the app's Caddyfile or compose files, and running the site on the app's VPS.
- Hand-editing vendored files. Doc fixes go to the app repo, then get re-synced.
- Docs from unmerged app commits, and more than one docs version at a time.
- Blog, changelog, search, i18n, a light theme, `og:image` social cards, `www` or alias
  redirects, an uptime monitor or status page.
- ESLint. The checks are `tsc` and `prettier` only (§3.10).

## 3. Design

### 3.1 Stack

- Node 26 runs `.ts` files directly through type stripping with `erasableSyntaxOnly`, the
  same convention as the app's API. That means no `enum`, no `namespace`, no constructor
  parameter properties, and relative imports that include `.ts`.
- HTML comes from typed template-literal layouts. Markdown is rendered by `markdown-it`.
- Output is plain static files in `dist/`, with no client JS.
- **Dependencies** (approved in the interview; footprints measured 2026-12-10):

  | Kind | Package | Transitive packages |
  | --- | --- | --- |
  | Runtime (build) | `markdown-it@^15` | 7 |
  | Dev | `typescript@~6.0`, `@types/node@^26` | 3 |
  | Dev | `@types/markdown-it` | 3 |
  | Dev | `prettier@^3` | 1 |
  | Dev | `@playwright/test@1.64.1`, `@axe-core/playwright@^4.14` | 5 |

  Playwright's browsers come from the `mcr.microsoft.com/playwright:v1.64.1-noble` image,
  the same one the app uses, so nothing is downloaded to the host. Any other dependency
  needs a new ask.

### 3.2 Repo layout

```
site.config.ts          committed, non-secret configuration (§3.3)
src/
  build.ts              entry: config + content + vendor/ → dist/
  config.ts             load and validate site.config.ts (+ dev/test overrides)
  html.ts               `html` tagged template + SafeHtml: escapes every interpolation
  markdown.ts           markdown-it instance and renderer rules
  slug.ts               GitHub-compatible heading slugger
  links.ts              link rewriting for vendored docs
  assets.ts             content-hash fingerprinting into dist/assets/
  check.ts              post-build checks; any failure fails the build
  layout.ts             page shell: <head>, header, footer
  pages/                landing.ts, host.ts, docs-index.ts, doc.ts, privacy.ts, not-found.ts
  content/              landing.ts, host.ts: copy as typed data, not Markdown
  styles/site.css
static/favicon.svg      hand-authored
vendor/                 written only by `npm run sync`; never edited by hand
  app.lock.json
  docs/user-guide.md, docs/install.md
  fonts/Barlow-Regular.ttf, Barlow-SemiBold.ttf, BarlowCondensed-Bold.ttf, OFL.txt
  screenshots/*.png
scripts/
  sync.ts  dev.ts  stack.ts  release.ts
tests/                  node:test unit and build tests, fixtures/
tests/stack/            node:test against the Caddy container
e2e/                    Playwright specs
Caddyfile  Dockerfile  compose.yaml  compose.test.yaml
docs/deploy.md          the VPS runbook
```

### 3.3 Configuration (`site.config.ts`)

This file is committed and holds nothing secret. There is no `.env` file anywhere: not in
the repo, not on the VPS.

```ts
export default {
  siteOrigin: 'https://example.com',
  // null hides the Sign in CTA and the "Play in …" card
  hostedLeague: { name: 'Example League', appOrigin: 'https://app.example.com' },
  appRepo: 'https://github.com/cypherbean-io/beer-die-league',
};
```

Validation (`src/config.ts`) fails the build with a message naming the field:

- `siteOrigin` and `appOrigin` must be bare `https:` origins: no path other than `/`, no
  query, fragment, or userinfo. The two must differ.
- `hostedLeague.name` is 2–60 characters of plain text. It is always rendered escaped.
- `appRepo` must match `https://github.com/<owner>/<repo>`.
- Dev and test builds may override `SITE_ORIGIN` and `APP_ORIGIN` through environment
  variables. These are non-secret, and `https://localhost[:port]` is accepted only through
  them. `release` refuses to run if either override is set or if any origin is localhost.

### 3.4 Pages and content

Every page shares the same layout:

- `<html lang="en">`, a unique `<title>`, a meta description, and a canonical link.
- A skip link, a header (wordmark, then Docs, Host your own, GitHub, then **Sign in** if
  `hostedLeague` is set), `<main>`, and a footer.
- **Footer:** Docs, Host your own, Privacy, GitHub, "MIT licensed", and the notice:
  *"Beer die is a drinking game. This site and the app are for adults of legal drinking
  age where you live. Play responsibly."*

**`/` (landing)**

1. **Hero.** What the app is, in one sentence: "a shared, trusted record of a 2v2 beer die
   league; a result counts only once all four players confirm it." Below it, two cards:
   - **Play in {hostedLeague.name}:** **Sign in**, linking to `{appOrigin}/`, so a user
     who is already signed in lands on Home. Under it: *"Got an invite link? Open it
     directly. It takes you to the join screen."* This card is omitted when `hostedLeague`
     is `null`.
   - **Run it for your league:** **Host your own** (`/host/`), "free and open source (MIT)".
2. **How it works** (`#how`): Record, then Confirm, then Counts, with corrections as new
   revisions and commissioner force-confirm.
3. **Screenshots** from `vendor/screenshots/`. Each image takes its `alt` from the sync
   manifest and its `width` and `height` from `vendor/app.lock.json` (§3.6).
4. **Features:** seasons and teams; four stat scopes plus partnerships; configurable rules
   with commissioner overrides; an audit log every member can see; privacy (members-only,
   passwordless email codes, no stats in emails); offline drafts.

   **Every feature claim carries a `learnMore` link to a user-guide anchor**, for example
   `/docs/user-guide/#stats`. The build-time link checker validates those anchors, so a
   claim can't outlive the docs section that backs it.

**`/host/`**

- Who it's for, and what you get: one league per server, created through the CLI.
- What you need, in one sentence (a Linux server with Docker, a domain, and an SMTP
  account), linking to `/docs/install/#requirements` rather than restating the list.
- Cost (none for the software), and support through GitHub Issues.
- CTAs: **Install guide** and **GitHub repo**.

**`/docs/`:** two cards. The user guide is for players and commissioners; the install
guide is for self-hosters.

**`/docs/user-guide/` and `/docs/install/`**

- The vendored Markdown, rendered. The document's own `# h1` is the page `<h1>` and the
  source of `<title>`.
- A banner: *"From the app's docs at commit `abc1234` (2026-12-09)."* The install guide
  adds: *"If you're running a newer version, the [copy in the repository](…/blob/main/docs/install.md)
  is authoritative."*

**`/privacy/`**

- What this site collects: exactly the §4.4 log fields, kept until rotated out (at most
  5 × 10 MB). No cookies, no scripts, no third parties. The VPS provider may log at the
  network level.
- For the app, link to `/docs/user-guide/#privacy`.

**`/404.html`:** served with status 404, with links to Home and Docs.

**Visual design**

- Dark only, matching the app's "Night Game" theme. The tokens in `apps/app/src/theme.ts`
  are copied by hand as CSS custom properties; a header comment cites the file and the
  pinned SHA.
- Barlow 400 and 600 for body text, Barlow Condensed 700 for display, all self-hosted
  from `vendor/fonts/` with `font-display: swap`.
- Mobile-first, with no animation. Focus styles are visible (lime outline). Navigation is
  a wrapping list, with no hamburger and so no JS.

### 3.5 Build (`npm run build` → `node src/build.ts`)

- **Deterministic:** the same inputs give byte-identical `dist/`. No wall-clock
  timestamps; the only date shown is the app commit's date from `app.lock.json`.
- **Output:** `index.html`, `host/index.html`, `docs/index.html`,
  `docs/user-guide/index.html`, `docs/install/index.html`, `privacy/index.html`,
  `404.html`, `robots.txt` (allow all, plus `Sitemap:`), `sitemap.xml` (no `lastmod`),
  `favicon.svg`, and `assets/<name>.<hash8>.<ext>` for CSS, fonts, and PNGs.
- **Escaping** (`src/html.ts`) is the XSS boundary:
  - Every `${}` inside `html\`` is HTML-escaped (`& < > " '`) unless it's a `SafeHtml`.
  - Only `markdown.ts` and `html` itself produce `SafeHtml`.
  - `href` and `src` values come only from helpers that accept same-site paths, `https:`,
    or `mailto:`.
- **Markdown** (`src/markdown.ts`) runs markdown-it with
  `{ html: false, linkify: false, typographer: false }` and the default `validateLink`
  (refuses `javascript:`, `vbscript:`, `file:`, and non-image `data:`). On top of that:
  - **Heading ids** use the GitHub slug algorithm (`src/slug.ts`): lowercase; drop
    characters other than letters, marks, numbers, `_`, `-`, and space; spaces become
    `-`; repeats get `-1`, `-2`, and so on. For example `### 4. Create the league` gives
    `4-create-the-league`, and ``### 2. Create `.env` `` gives `2-create-env`.
  - **Table alignment** is emitted as `class="align-right"` and similar, never as a
    `style` attribute, which the CSP would block.
  - **Images** in a doc are allowed only as relative `screenshots/<name>.png` that exist in
    `vendor/screenshots/`. Anything else fails the build. The docs have no images today.
- **Link rewriting** (`src/links.ts`), for links inside vendored docs:

  | Source `href` | Output |
  | --- | --- |
  | `#a` | unchanged; `a` must exist on the page |
  | `user-guide.md`, `user-guide.md#a` | `/docs/user-guide/`, `/docs/user-guide/#a` |
  | `install.md`, `install.md#a` | `/docs/install/`, `/docs/install/#a` |
  | Any other relative path (e.g. `../compose.yaml`) | `{appRepo}/blob/{sha}/<path resolved from docs/>`. A path that escapes the repo root fails the build. |
  | `https:`, `http:`, `mailto:` | unchanged (the docs autolink `http://localhost:8025` and similar) |
  | Anything `validateLink` refuses | rendered as text |

- **Post-build checks** (`src/check.ts`) run on the emitted HTML with a minimal tag
  scanner. There's no HTML parser dependency; the output is ours and well-formed.
  1. Every internal `href` (`/…` or `#…`) resolves to an emitted file, and its fragment
     (if any) to an `id` on that page. This covers the landing page's `learnMore` links.
  2. Every page has `lang="en"`, exactly one `<h1>`, a non-empty `<title>` that is unique
     across pages, a meta description, and a canonical link.
  3. No `<script`, no `on*=` attributes, no `style=` attributes, no `<iframe`, `<form`,
     or `<object`.
  4. Every `<img>` has a non-empty `alt`, plus `width` and `height`.
  5. Every resource URL (`src`, `<link href>`, `url()` in CSS) is same-origin. Only `<a>`
     may point off-site.
  6. The `vendor/` files' SHA-256 values match `vendor/app.lock.json`, which catches hand
     edits.

### 3.6 Sync (`npm run sync -- <sha> [--app-repo ../beer-die-league]`)

**Inputs**

- `<sha>` must be a full 40-character hex commit.
- `--app-repo` defaults to `../beer-die-league`.
- The commit must be an ancestor of `origin/main` in that checkout. Docs from unmerged
  work are refused. Run `git fetch` there first.

**Reading**

- Each file is read with `git -C <repo> show <sha>:<path>` through `execFile` with an
  argument array, never a shell string.
- It never reads the working tree, so uncommitted local edits can't leak in, and it never
  touches the network.

**Manifest** (in `scripts/sync.ts`): the required files, each copied to `vendor/<dest>`:

| App path | Max size | Type check |
| --- | --- | --- |
| `docs/user-guide.md`, `docs/install.md` | 512 KB | valid UTF-8 |
| `apps/app/assets/fonts/{Barlow-Regular,Barlow-SemiBold,BarlowCondensed-Bold}.ttf` | 1 MB | TrueType signature |
| `apps/app/assets/fonts/OFL.txt` | 64 KB | valid UTF-8 |
| `docs/screenshots/<name>.png` (added in slice 5) | 2 MB | PNG signature, and its IHDR width and height recorded |

**Behaviour**

- A missing file, an oversized file, or a wrong type fails the whole sync with nothing
  written.
- Writes are atomic: files go to a temp dir, then are renamed over `vendor/`. Vendor files
  no longer in the manifest are removed.
- It writes `vendor/app.lock.json`:
  `{ appRepo, sha, commitDate, files: { "<dest>": { sha256, bytes, width?, height? } } }`.
  `commitDate` is the app commit's committer date, not the wall clock.
- The screenshot alt text lives in the site's manifest next to each name, not in the app
  repo.

### 3.7 App-repo prerequisite: screenshots (separate PR in `beer-die-league`)

This is done in the app repo, under its own workflow. Its `SPEC.md` (tracker v1, which the
2026-12-09 audit found fully implemented) should be archived to `docs/specs/` first. The
contract the site relies on:

- `npm run screenshots` runs a Playwright project `screenshots`, excluded from `npm run e2e`
  and `verify`, in the existing `e2e` service against the test stack.
- **Seeding:** a demo league through the CLI, with players signed in through the existing
  Mailpit helpers (`e2e/support.ts`). The data includes an active season, approved teams,
  confirmed games, and one pending confirmation.
- **Output**, committed to `docs/screenshots/`:
  - `home.png`, `record-game.png`, `inbox.png`, `game.png`, `standings.png`, `player.png`.
  - These names are the contract; the site uses a subset.
  - Viewport 390×844, `deviceScaleFactor: 2`.
- **Privacy:** display names are obviously fictional. Emails, run ids, and the
  member-approval screen, which shows emails, never appear in a screenshot. Relative times
  may differ between runs, and that's accepted. The PR reviewer checks each image by eye.

### 3.8 Serving

**`Dockerfile`**

- Stage `build`: `node:26-alpine`, `npm ci --omit=dev`, copy `src/ static/ vendor/
  site.config.ts`, then `node src/build.ts`. Build args `SITE_ORIGIN` and `APP_ORIGIN` are
  passed through as the test-only overrides.
- Stage `site`: `caddy:2.11-alpine`, following the app's pattern:
  - `setcap -r /usr/bin/caddy` and a non-root `caddy` user.
  - `COPY Caddyfile` and `COPY --from=build dist /srv`.
  - `ENV SITE_ORIGIN` from the build arg, defaulting to `config.siteOrigin`.

**`compose.yaml`** (production, project `beer-die-league-site`)

- One service, `site`, with `image: beer-die-league-site:${SITE_TAG:?}`.
- Hardened like the app: `cap_drop: [ALL]`, `no-new-privileges`, `read_only`, `tmpfs: /tmp`,
  and `net.ipv4.ip_unprivileged_port_start=0`.
- Ports `80`, `443`, and `443/udp`. Volumes `caddy-data` and `caddy-config`.
- `restart: unless-stopped`, and json-file logging at 10m × 5.
- A healthcheck that fetches `$SITE_ORIGIN/` through the container's own listener, as the
  app's does.

**`Caddyfile`**

```
{
	admin off
	log default {
		# Handler errors, and other hosts' access logs (unfiltered), can carry client addresses.
		exclude http.log.access http.log.error
	}
}

(security_headers) {
	header {
		Content-Security-Policy "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
		X-Content-Type-Options nosniff
		Referrer-Policy no-referrer
		Cross-Origin-Opener-Policy same-origin
		Cross-Origin-Resource-Policy same-origin
		Permissions-Policy "camera=(), microphone=(), geolocation=()"
		-Server
	}
}

{$SITE_ORIGIN} {
	encode zstd gzip
	log_append referer_origin {http.request.header.Referer}
	log {
		output stdout
		format filter {                 # verified against caddy:2.11-alpine on 2026-12-10
			request>remote_ip delete
			request>remote_port delete
			request>client_ip delete
			request>headers delete      # all of them: UA, Cookie, XFF, Accept-Language, Sec-CH-*
			request>tls delete
			request>uri regexp "\?.*$" ""
			resp_headers delete
			# matches any value: scheme and host of an http(s) Referer, else ""
			referer_origin regexp "(?is)^(?:(https?://)(?:[^/?#,]*@)?([a-z0-9.:\[\]-]+))?.*$" "$1$2"
		}
	}

	@unsafe not method GET HEAD
	respond @unsafe 405

	import security_headers
	@public not host localhost
	header @public Strict-Transport-Security "max-age=31536000"   # no includeSubDomains, no preload
	@assets path /assets/*
	header @assets Cache-Control "public, max-age=31536000, immutable"
	@pages not path /assets/*
	header @pages Cache-Control "no-cache"

	root * /srv
	file_server {
		hide .*
	}
	handle_errors {
		import security_headers
		header Cache-Control "no-cache"
		@notFound expression {err.status_code} == 404
		handle @notFound {
			rewrite * /404.html
			file_server
		}
		handle {
			respond "{err.status_code} {err.status_text}"
		}
	}
}
```

- `file_server` serves `index.html` for directories and redirects `/docs` to `/docs/`.
  Directory listing is off by default.
- HSTS omits `includeSubDomains`, so this site's policy can never affect the app's
  subdomain or any other.
- Removing `Server` makes Caddy defer the `header` block, and a deferred block never reaches
  a response that `handle_errors` writes. So errors import the headers again, and override
  any `Cache-Control` set before the error, so a missing asset is never cached as immutable.

### 3.9 Release (`npm run release -- --host <ssh-alias> [--rollback <sha>]`)

**Preconditions.** Each one refuses with a message:

- The working tree is clean, the branch is `main`, and `HEAD` equals `origin/main` after a
  fetch.
- `npm run verify` passes.
- No `SITE_ORIGIN` or `APP_ORIGIN` override is set, and no configured origin is localhost.
- `--host` matches `^[A-Za-z0-9][A-Za-z0-9._@-]*$`. A leading `-` is refused, which
  prevents `ssh` option injection such as `-oProxyCommand=…`.

**Steps**

1. Run `docker build --target site -t beer-die-league-site:<sha12> .`.
2. Pipe `docker save` into `ssh <host> docker load`.
3. Copy `compose.yaml` with `${SITE_TAG:?}` replaced by the literal `<sha12>`, through
   `ssh <host> 'cat > ~/beer-die-league-site/compose.yaml'`. No env file is involved, and
   restarts after a reboot use the same tag.
4. Run `ssh <host> 'cd ~/beer-die-league-site && docker compose up -d --wait'`.
5. Smoke-check `{siteOrigin}/`: expect `200` with the CSP header.
6. Prune all but the last 3 `beer-die-league-site` images on the host.

All of it runs through `execFile`. The remote command strings are built only from
constants and the hex tag.

**Rollback.** `--rollback <sha12>` runs only steps 3–5, with a tag already on the host.

**`docs/deploy.md`** holds the one-time VPS runbook:

- Docker and the Compose plugin, SSH key-only login, and a firewall allowing only 22, 80,
  and 443/tcp+udp.
- DNS `A` (and `AAAA`) records for the site origin.
- How to read the redacted log: `docker compose logs site`.

### 3.10 Dev and test tooling

| Task | Command |
| --- | --- |
| Install | `npm install` |
| Dev server | `npm run dev`: builds, watches `src/ static/ vendor/ site.config.ts`, and serves `dist/` at `http://127.0.0.1:4321` with `node:http` (Caddy's headers are tested in the stack, not here) |
| Sync | `npm run sync -- <sha>` |
| Test (all) | `npm test` (`node --test tests/`) |
| Test (single file) | `node --test tests/<file>.test.ts` |
| Format | `npm run format` / check: `npm run lint` (`prettier --check .`) |
| Typecheck | `npm run typecheck` (`tsc --noEmit`, `strict`, `erasableSyntaxOnly`, `allowImportingTsExtensions`) |
| Build | `npm run build` |
| Stack | `npm run stack -- up -d --wait`: compose project `beer-die-league-site-test`, built with `SITE_ORIGIN=https://localhost:8443`, on `127.0.0.1:8080` and `127.0.0.1:8443`, so it never collides with the app's test stack on 80/443 |
| Test (stack) | `npm run test:stack` (trusts Caddy's local root CA, copied out of the container, through `NODE_EXTRA_CA_CERTS`) |
| E2E | `npm run e2e`: Playwright in the `e2e` service (`network_mode: service:site`) |
| Verify | `npm run verify`: typecheck, lint, test, then build the stack, bring it up, test:stack, e2e, and tear it down |

The dev server resolves every request path inside `dist/` and returns 404 for anything
outside it.

### 3.11 Alternatives rejected

| Decision | Rejected | Why |
| --- | --- | --- |
| Separate repo for the site | A workspace in the app monorepo | The app repo is a finished, audited v1. The scaffold here already describes this site. |
| Players plus self-hosters | One audience only, or "request a league" | Both audiences matter. Hosting for others needs a form and PII. |
| Own VPS and own Caddy | Same VPS: proxy through the app's Caddy, or a shared edge proxy | The app's Caddy holds 80/443. Proxying couples the deploys and needs app-repo changes. An edge proxy re-architects the app's prod. |
| | Cloudflare Pages / Netlify, GitHub Pages | A third party sees visitor IPs. GitHub Pages can't set headers. |
| Node script + markdown-it (7 pkgs) | Eleventy (128), Astro (266), hand-written HTML | Supply-chain size. Hand-written HTML would drift from the docs. |
| Vendored, pinned sync | Submodule, build-time fetch, moving the docs | Submodules go stale or uninitialized. Fetching needs the network at build time and can't be reviewed. The install guide must stay versioned with the app's compose files. |
| Screenshots scripted in the app repo | Manual capture; Playwright in this repo | Manual capture goes stale and risks real PII. Doing it here duplicates the app's seed and sign-in helpers and breaks silently. |
| Redacted access log | No log; self-hosted or third-party analytics | Some traffic signal with no IPs, no third party, and no script. |
| Footer notice | Age gate; never mentioning alcohol | A gate needs JS or a cookie and is symbolic. The name makes the association anyway. |
| Local build, ship image over SSH | Deploy key on the VPS, public repo, registry + CI | Keeps repo credentials off an internet-facing host, and needs no workflow changes. |
| Playwright + axe in Docker | Static checks plus a manual audit | Contrast and focus regressions get caught automatically. |
| `tsc` + `prettier` | Mirroring the app's ESLint setup (+97 pkgs) | Strict `tsc` covers most of it for a ~1k-line build script. |

### 3.12 Delivery slices (each ships with its tests)

1. **Skeleton** (`/kickoff`): `package.json` and the dependencies above; `tsconfig`;
   `config.ts`; `html.ts`; a minimal landing page through `build.ts`; `check.ts` items 2
   and 3; the Dockerfile, Caddyfile, `compose.test.yaml`, and `verify`. Fill in this
   repo's `CLAUDE.md` Commands table.
2. **Docs:** `sync.ts` (docs and fonts), `slug.ts`, `links.ts`, `markdown.ts`, the doc
   pages and banner, and `check.ts` items 1, 5, and 6.
3. **Serving:** Caddy headers, the 404 page, method restriction, log redaction, and stack
   tests.
4. **App repo:** the screenshots PR (§3.7). It can run in parallel with slices 2–3.
5. **Pages:** landing (with screenshots added to the sync manifest), host, privacy,
   docs index, styles and fonts, `check.ts` item 4, and Playwright plus axe.
6. **Release:** `release.ts` and `docs/deploy.md`.

## 4. Security & privacy

### 4.1 Data touched

- The site stores no user data. It has no cookies, forms, JS, or sessions, and makes no
  third-party requests.
- On the VPS: the redacted access log (§4.4) and Caddy's TLS keys and ACME account in the
  `caddy-data` volume.
- In the repo: no secrets of any kind. Origins, the league name, and the repo URL are
  public by nature.

### 4.2 Trust boundaries

1. **App repo → site (vendored content).** Treated as untrusted input, because a bad
   merge to the app's docs must not turn into script on the site.
   - `html: false`, and link schemes go through `validateLink`.
   - Images are allowed only from the synced manifest.
   - Size limits and type signatures apply to every file.
   - Only commits reachable from `origin/main` are accepted.
   - Lockfile hashes are checked at build time.
   - Backstop: the CSP has no `script-src`, so `default-src 'none'` blocks all script
     even if escaping fails.
2. **Visitor → Caddy.**
   - `GET` and `HEAD` only (others get `405`), static files only.
   - Dotfiles are hidden and there's no directory listing.
   - `admin off`. The container is unprivileged with a read-only rootfs.
3. **Developer machine → VPS (release).**
   - SSH with the operator's own keys.
   - No repo credential or source code on the VPS.
   - The `--host` value is validated, and remote commands are built from constants plus a
     hex tag.
4. **Site → app.** Links only, across different origins.
   - The app's session cookie is host-only (`apps/api/src/auth/middleware.ts`: `httpOnly`,
     `secure`, `SameSite=Lax`, `path: '/api'`, no `domain`), so the site never receives it.
   - The site sets no cookies.
   - HSTS here omits `includeSubDomains`.
   - `Referrer-Policy: no-referrer`, so the app never learns which site page a visitor
     came from.

### 4.3 New attack surface

- A second public VPS exposing SSH, 80, and 443. Mitigated by the `docs/deploy.md` runbook
  (key-only SSH, a firewall) and a container with no capabilities.
- Five new dev dependencies and one runtime build dependency, all pinned in
  `package-lock.json`. None ships to visitors, because the output is static HTML, CSS,
  fonts, and images.

### 4.4 What is logged and what is redacted

- **Logged** (JSON lines on stdout, Docker json-file 10 MB × 5):
  - `request.method`, `request.host`, `request.proto`
  - `request.uri` with the query string stripped
  - `status`, `size`, `bytes_read`, `duration`
  - `referer_origin`: scheme and host only
- **Redacted:** client IP and port (`remote_ip`, `remote_port`, `client_ip`), **every**
  request header (User-Agent, Cookie, Authorization, `X-Forwarded-For` added by a proxy on
  the client side, Accept-Language, Sec-CH-*), TLS details, all response headers, query
  strings, and the Referer path and query.
- `http.log.error` is dropped entirely, because handler errors can carry client addresses.
  So is the access log of a request for any other host (an IP address, a trailing-dot name),
  which Caddy would otherwise write unfiltered to the default log.
- Caveat: a visitor can type arbitrary text into a 404 path, and that path is logged.
  Accepted; the privacy page says paths are logged.

## 5. Test plan

The rules: test first, one behaviour per test, no mocks for our own code, no real network
and no real time. Stack and E2E tests talk only to local containers.

### 5.1 Unit tests (`tests/*.test.ts`, `node:test`)

**Config**

- It accepts a valid config, with `hostedLeague` set and with it `null`.
- It rejects `http:` origins.
- It rejects origins with a path, query, fragment, or userinfo.
- It rejects `siteOrigin === appOrigin`.
- It rejects a localhost origin in the file, but accepts one through the env override.
- It rejects a league name that is too short or too long.
- It rejects a non-GitHub `appRepo`.

**Escaping**

- A `hostedLeague.name` of `<script>alert(1)</script>"'&` renders fully escaped, both in
  text and in attributes.
- Arrays, `null`, `undefined`, `false`, and numbers interpolate as specified.
- `SafeHtml` passes through untouched.

**Slugger**

- It produces `4-create-the-league`, `2-create-env`, `for-commissioners`,
  `joining-a-league`, and `recover-a-league-with-no-commissioner`.
- Duplicate headings get `-1` and `-2`.
- Non-ASCII letters are kept, and emoji and punctuation are dropped.

**Link rewriting**

- Every row of the §3.5 table has its own test.
- `../../etc/passwd` fails the build.
- `javascript:alert(1)` and `data:text/html,…` render as text, not links.
- Autolinks (`<http://localhost:8025>`) stay links.

**Markdown**

- Raw `<script>` and `<img onerror>` in the source render as escaped text.
- An aligned table emits a class, not a `style` attribute.
- An image that isn't a synced screenshot fails the build.
- A remote image fails the build.

**Sync** (against a fixture git repo created in a temp dir, with no network)

- A short or non-hex SHA is refused.
- A SHA that isn't an ancestor of `origin/main` is refused.
- A manifest file missing at the SHA fails the sync, and `vendor/` is left unchanged.
- An oversized file fails the sync, and so does a file with the wrong signature.
- Uncommitted working-tree edits in the fixture repo are *not* copied.
- Running it twice is idempotent: same lock, no diff.
- A stale vendor file is removed.
- `commitDate` comes from the commit, not the clock.

**Fingerprinting**

- The same bytes give the same name, and changed bytes give a new name.
- CSS `url()` references are rewritten to the fingerprinted names.

**Dev server:** `/../package.json` and percent-encoded traversal both return 404.

**Release (pure parts)**

- `--host` with `-oProxyCommand=x`, spaces, `;`, or an empty value is refused.
- The rendered compose file contains the literal tag and no `${`.
- The preconditions are refused when the tree is dirty, when not on `main`, when `HEAD`
  isn't `origin/main`, when an override is set, and when an origin is localhost. Git state
  comes from a fixture repo.

### 5.2 Build tests (`tests/build.test.ts`, building from fixture vendor files)

- Building twice gives a byte-identical `dist/`.
- Every page in §2 is emitted, and `sitemap.xml` lists exactly those pages, excluding 404.
- Each `check.ts` rule has a fixture page that violates it and fails the build with a
  message naming the page:
  - a broken internal link
  - a missing anchor, including a landing `learnMore` that points at a removed user-guide
    heading
  - two `<h1>`s
  - a duplicate `<title>`
  - a `<script>`, an `onclick=`, or a `style=`
  - an `<img>` without `alt`
  - a cross-origin `<link>`
- A hand-edited vendor file (hash mismatch) fails the build.
- With `hostedLeague: null`: no Sign in link anywhere, and no "Play in" card.
- The docs banner shows the 7-character SHA and the commit date from the lock.
- Every cross-doc anchor used in the *real* synced app docs resolves. This is the
  regression test for the slugger against GitHub.

### 5.3 Stack tests (`tests/stack/*.test.ts`, against `https://localhost:8443`)

**Headers and responses**

- Every page returns the exact CSP, `nosniff`, `no-referrer`, COOP, CORP, and
  Permissions-Policy headers, with no `Server` header.
- HSTS is absent for `localhost`. Its presence on a non-localhost host is covered by
  Caddyfile review, since the test can't get a public certificate.
- `/assets/*` gets `immutable` and pages get `no-cache`.
- `/docs` redirects to `/docs/`.
- `/nope` returns `404` with the 404 page's body.
- `/.well-known/../.git` and `/.hidden` return 404.
- `POST /` and `PUT /` return `405`.
- `zstd` and `gzip` are negotiated for HTML, CSS, and TTF.

**Log redaction**

- Send a request with a `User-Agent`, a `Cookie`, an `Authorization` header,
  `X-Forwarded-For: 10.1.2.3`, `Accept-Language`, a query of `?email=a@b.c`, and a
  `Referer` of `https://ref.example/p?q=x`.
- The last access-log line from `docker compose logs site` must contain
  `uri: "/index.html"` and `referer_origin: "https://ref.example"`.
- It must contain none of `10.1.2.3`, `a@b.c`, `?`, `/p`, the UA string, the cookie
  value, `remote_ip`, `client_ip`, or `headers`.
- The log has no `http.log.error` entries after a 404.

**Container hardening:** `docker inspect` shows no added capabilities, `ReadonlyRootfs:
true`, a non-root `User`, and `no-new-privileges`.

### 5.4 E2E (`e2e/*.spec.ts`, Playwright + axe, in Docker)

For every URL in `sitemap.xml` plus `/404.html`, at 390×844 and at 1280×800:

- axe reports no violations for the `wcag2a`, `wcag2aa`, `wcag21aa`, and `wcag22aa` tags.
- No request goes to any origin other than the site's.
- No console errors, which also catches CSP violations and blocked resources.
- `document.scripts.length === 0`.
- All fonts load: `document.fonts.check` for each family.

Landing page:

- The first Tab focuses the skip link, which moves focus to `<main>`.
- Focus is visible on every link.
- **Sign in** has `href` equal to `{APP_ORIGIN}/`, and **Host your own** goes to `/host/`.
- Every screenshot has loaded (`naturalWidth > 0`) at its declared aspect ratio.

Docs: following each cross-doc link lands on an element with the matching `id`.

## 6. Verification

From a clean clone, with Docker running and `../beer-die-league` fetched:

```bash
npm install \
  && npm run sync -- "$(node -p 'require("./vendor/app.lock.json").sha')" \
  && git diff --exit-code vendor/ \
  && npm run verify
```

It proves the site works when all of the following hold:

- `sync` at the pinned SHA reproduces the committed `vendor/` exactly. An empty diff
  means the vendored docs, fonts, and screenshots are untampered and match that app commit.
- `verify` exits 0 after typecheck, lint, unit and build tests, stack tests (headers,
  404/405, log redaction, hardening), and Playwright plus axe on every page. Its output is
  pasted into the PR.

To see whether the vendored docs are behind the app, run the same sync with
`$(git -C ../beer-die-league rev-parse origin/main)` and read the diff.

After the first `npm run release -- --host <alias>`, check production by hand:

```bash
curl -sI https://<site-origin>/ | rg -i 'content-security-policy|strict-transport|cache-control'
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<site-origin>/   # expect 405
ssh <alias> 'cd ~/beer-die-league-site && docker compose logs --tail 3 site'  # no IPs, no headers
```
