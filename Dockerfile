# syntax=docker/dockerfile:1
# The site image (SPEC §3.8): the static build in /srv, served by an unprivileged Caddy.

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# markdown-it, the only runtime dependency, has no install script.
RUN npm ci --omit=dev --ignore-scripts
COPY site.config.ts ./
COPY src src
COPY static static
# The app's docs, fonts, and screenshots, which the build checks against vendor/app.lock.json.
COPY vendor vendor
# The dev and test origin overrides (SPEC §3.3), set only by compose.test.yaml. Node reads them
# from the environment, where an empty value counts as unset.
ARG SITE_ORIGIN APP_ORIGIN
RUN node src/build.ts

FROM caddy:2.11-alpine AS site
# Runs unprivileged. compose.test.yaml lets it bind port 80 with a sysctl, and drops every
# capability, so the binary's own file capability goes too: the kernel won't exec it otherwise.
RUN setcap -r /usr/bin/caddy \
  && addgroup -S caddy && adduser -S -G caddy caddy && chown -R caddy:caddy /data /config
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
# The Caddyfile's site address. Required for now: defaulting it to site.config.ts's siteOrigin
# comes with release.
ARG SITE_ORIGIN
RUN test -n "$SITE_ORIGIN" || { echo 'the SITE_ORIGIN build arg is required' >&2; exit 1; }
ENV SITE_ORIGIN=$SITE_ORIGIN
USER caddy
