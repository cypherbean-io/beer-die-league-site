# Beer Die League Website

<!-- Target: under 200 lines. If it grows past that, move topics into
     .claude/rules/<topic>.md with `paths:` frontmatter so they load on demand.
     HTML comments like this one are stripped before Claude sees the file. -->

This website is the public facing website for the Beer Die League app. It's purpose is to
promote the app, host how-to and setup docs for the app, and have a login option for the
web version of the app for users.

## Commands

<!-- The highest-value lines in this file. Claude cannot guess these. -->

| Task | Command |
| --- | --- |
| Install | `npm install` (Node 26) |
| Dev server | `npm run dev` (`scripts/dev.ts`): builds, serves `dist/` at `http://127.0.0.1:4321`, and rebuilds on changes to `src/ static/ vendor/ site.config.ts`. No Caddy headers; reload by hand |
| Test (all) | `npm test` (unit and build tests: `node --test "tests/*.test.ts"`) |
| Test (single file) | `node --test tests/<file>.test.ts` |
| Lint | `npm run lint` (`prettier --check .`); fix with `npm run format` |
| Typecheck | `npm run typecheck` (`tsc -p .`, then `tsc -p e2e`, which adds the DOM types) |
| Build | `npm run build` → `dist/`; `node src/build.ts --out <dir>` writes elsewhere |
| Sync | `npm run sync -- <sha> [--app-repo ../beer-die-league]` rewrites `vendor/`; the SHA must be on the app checkout's `origin/main` |
| Stack | `npm run stack -- up -d --build --wait`, then `npm run stack -- down` (Caddy on `https://localhost:8443`) |
| Release | `npm run release -- --host <ssh-alias> [--rollback <sha12>]` (`scripts/release.ts`); runs `verify` first. VPS runbook: `docs/deploy.md` |
| Test (stack) | `npm run test:stack` with the stack up (`scripts/stack.ts`: trusts Caddy's local CA, runs `tests/stack/*.test.ts`) |
| E2E | `npm run e2e`: Playwright plus axe (`e2e/*.spec.ts`) in the stack's `e2e` service, at 390×844 and 1280×800; starts the site if it isn't up |
| Verify | `npm run verify`: typecheck, lint, test, then build the image, bring the test stack up, run `test:stack` and `e2e`, then down |

Prefer running a single test file over the whole suite while iterating. The v1 design is
archived at `docs/specs/0001-promo-site-v1.md`; the `SPEC §…` references in code comments
point to it. A new `SPEC.md` at the root holds only work in flight (`docs/specs/README.md`).

## Architecture

<!-- Only what cannot be derived by reading the code: boundaries, invariants,
     and decisions with rationale. Not a directory listing. -->

- A static site: `src/build.ts` turns `site.config.ts` (validated by `src/config.ts`) into
  pages (`src/pages/*` inside `src/layout.ts`), runs `src/check.ts` on them, and writes
  `dist/`. Caddy serves `dist/` (`Dockerfile`, `Caddyfile`). No client JS, cookies, forms,
  or third-party requests, ever.
- **Invariant: all HTML goes through the `html` tagged template in `src/html.ts`.** It escapes every
  interpolation; only `html` itself (and, from slice 2, `markdown.ts`) produces `SafeHtml`.
  Never build markup by string concatenation.
- **Invariant: the build is deterministic and fails closed.** No wall-clock time in output;
  any `check.ts` problem fails the build and writes nothing.
- `vendor/` is written only by `npm run sync`, never by hand (SPEC §3.6).

## Conventions

- Node runs `.ts` directly (type stripping, `erasableSyntaxOnly`): no `enum`, `namespace`,
  or constructor parameter properties, and relative imports end in `.ts`.
- No ESLint, by decision (SPEC §3.11): strict `tsc` plus `prettier` are the checks.
- Prettier's `embeddedLanguageFormatting` is off, so `html` templates are emitted exactly
  as written.
- Config errors start with the field name (`siteOrigin: …`, `SITE_ORIGIN: …`).

## Workflow

- Work in plan mode for anything touching more than two files.
- Every change ships with a test. Run the relevant tests before calling a task done,
  and show the output rather than asserting success.
- Conventional Commits (`feat:`, `fix:`, `chore:`, ...). Branches: `type/short-slug`.
- Never commit directly to `main`; open a PR.

## Guardrails

<!-- Reminders only. Enforcement lives in .claude/settings.json and .claude/hooks/. -->

- IMPORTANT: never read, print, or copy the contents of `.env*`, `secrets/**`, or any
  private key. Read `.env.example` for variable *names* only.
- Do not add a dependency without asking first. Justify it and check its transitive
  footprint.
- Do not edit `.github/workflows/**` or `.claude/**` without an explicit request.

## Gotchas

<!-- Append here whenever a correction has to be given twice. Over time this becomes
     the highest-signal part of the file. -->

- `site.config.ts` rejects localhost origins. Dev and test builds set the non-secret
  `SITE_ORIGIN` / `APP_ORIGIN` env vars instead; an empty value counts as unset.
- The Dockerfile's `site` stage defaults `SITE_ORIGIN` to a literal copy of `site.config.ts`'s
  `siteOrigin`, since a Docker `ARG` default can't read a file. Change the two together;
  `tests/release.test.ts` fails if they differ.
- `npm run release` builds from `git archive <sha>` and ships `git show <sha>:compose.yaml`,
  never the working tree, so an uncommitted fix is never released.
- `npm test` globs `tests/*.test.ts` only, so the stack tests in `tests/stack/` and the E2E
  specs in `e2e/` stay out of it: both need the running stack. `compose.test.yaml` mounts the
  stack tests' probes (dotfiles, and a stylesheet and font under `/srv/assets/`), which
  production never serves.
- The E2E container mounts the checkout read-only and can't trust Caddy's local CA, so
  `playwright.config.ts` ignores certificate errors and writes only to the container's `/tmp`.
- Caddy's `header` block that removes `Server` is deferred, so it never reaches responses
  written by `handle_errors`. The Caddyfile imports the `security_headers` snippet there too.
