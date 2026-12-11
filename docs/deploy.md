# Deploying the site

The site runs as one container, `site` (Caddy serving the static build), on its **own small
VPS**, apart from the app's deployment (SPEC §3.8). You never clone this repo on the VPS. Each
release builds the image on your machine and streams it over SSH, so the VPS holds no source,
no repo credential, and no `.env`: only Docker, the image, and one `compose.yaml`.

- [One-time setup](#one-time-setup)
- [Release](#release)
- [Check production](#check-production)
- [Roll back](#roll-back)
- [Read the log](#read-the-log)
- [Troubleshooting](#troubleshooting)

## One-time setup

Do this once per VPS. The commands are for Debian 13 or Ubuntu 24.04; adjust for others.

### 1. A deploy user with key-only SSH

As root, create a user, and give it your public key:

```bash
adduser --disabled-password --gecos '' deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy /dev/stdin /home/deploy/.ssh/authorized_keys <<'EOF'
ssh-ed25519 AAAA… you@laptop
EOF
```

The first time you connect, ssh shows the VPS's host key fingerprint and asks whether to trust
it. Compare it before you answer: in your provider's web console (not over SSH), run
`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. If they differ, you're not talking to your
VPS. Answer no.

Check that `ssh deploy@<vps>` works with the key. **Then**, keeping that session open in case
you lock yourself out, turn off password and root logins:

```bash
cat > /etc/ssh/sshd_config.d/10-key-only.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sshd -t && systemctl reload ssh
sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) '
```

All three must say `no`. sshd keeps the first value it reads for each setting, and reads the
files in `sshd_config.d/` in name order, so a provider's file that sorts before `10-` (or a
`Match` block in `sshd_config`) can override this one. If any line says `yes`, find and fix that
file first.

From a second terminal, check that `ssh deploy@<vps>` still works, and that both
`ssh -o PubkeyAuthentication=no deploy@<vps>` and `ssh root@<vps>` are refused.

### 2. A firewall: 22, 80, and 443 only

```bash
apt-get install -y ufw
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp        # HTTP/3
ufw enable
```

Port 80 must stay open: Caddy redirects it to HTTPS and answers ACME challenges on it.

Docker writes its own iptables rules for published ports, ahead of ufw's, so **ufw doesn't
filter a port that a container publishes**. That's harmless here, because the site publishes
only 80 and 443. Don't rely on ufw to hide any other container port on this host. If your VPS
provider has a network firewall, set the same four rules there too.

### 3. Docker Engine and the Compose plugin

Install them from Docker's own apt repository, following
<https://docs.docker.com/engine/install/debian/> (or `/ubuntu/`). The distribution's `docker.io`
package is often too old: the healthcheck's `start_interval` needs Docker Engine 25 or later.

```bash
docker version --format '{{.Server.Version}}'   # 25 or later
docker compose version
```

Let the deploy user run Docker:

```bash
usermod -aG docker deploy
```

Membership in the `docker` group is root on this host, in effect. That's why SSH is key-only,
and why this VPS runs nothing else.

### 4. Automatic security updates

Docker Engine, containerd, and runc are the boundary around the site's container, so their
fixes matter as much as the kernel's. Debian's `unattended-upgrades` installs only the
distribution's security updates by default, not packages from Docker's repository, so add that
repository's origin:

```bash
apt-get install -y unattended-upgrades
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
apt-cache policy docker-ce | grep -m1 'o=Docker'   # read the o= and l= values here
cat > /etc/apt/apt.conf.d/52unattended-upgrades-docker <<'EOF'
Unattended-Upgrade::Origins-Pattern {
  "origin=Docker,label=Docker CE";
};
EOF
unattended-upgrade --dry-run --debug 2>&1 | grep -i 'allowed origins'
```

If `apt-cache policy` shows other `o=` or `l=` values, use those in the pattern. The dry run's
"Allowed origins" line must list Docker's. An upgrade restarts the Docker daemon; the site's
container comes back by itself (`restart: unless-stopped`), after a few seconds' outage.

### 5. DNS

Point the site origin's host name at the VPS with an `A` record and, if the VPS has IPv6, an
`AAAA` record. Don't publish an `AAAA` record for an address that doesn't reach the VPS:
certificate validation over IPv6 would fail.

```bash
dig +short A example.com
dig +short AAAA example.com
```

Do this **before the first release**. Caddy requests the site's certificate from Let's Encrypt
when it first starts, and that needs the name to resolve to this VPS, with 80 and 443 open.

### 6. Your machine

Add an alias for the VPS to `~/.ssh/config`. A release takes its `--host` from here:

```
Host bdl-site
  HostName 203.0.113.7
  User deploy
  IdentityFile ~/.ssh/id_ed25519
  ForwardAgent no
```

Check it: `ssh bdl-site docker version`.

`ForwardAgent no` keeps your SSH agent off the VPS in your own sessions too. A release turns
off agent, X11, and port forwarding for its own connections whatever this file says, and gives
up on a connection that's dead for a minute.

The machine you release from needs Docker, Node 26, and `npm install` run in this checkout. It
doesn't need the app checkout (`../beer-die-league`): a release builds from the committed
`vendor/`.

### 7. The site's origin

`site.config.ts` holds `siteOrigin` (and the hosted league's `appOrigin`), and the `Dockerfile`'s
`site` stage defaults its `SITE_ORIGIN` build arg to the same value. Change both together in a
PR; `npm test` fails if they differ. A release builds the image with no build args, so this
default is the address Caddy serves and gets a certificate for.

## Release

From a clean `main` that matches `origin/main`:

```bash
npm run release -- --host bdl-site
```

It refuses, naming the problem, unless:

- the working tree is clean, the branch is `main`, and `HEAD` is `origin/main` after a fetch;
- neither `SITE_ORIGIN` nor `APP_ORIGIN` is set in your environment, and no origin in
  `site.config.ts` is localhost;
- `--host` is an alias or `user@host` that ssh can't mistake for an option;
- `npm run verify` passes (this takes a few minutes, and needs Docker).

Then it:

1. builds the image `beer-die-league-site:<sha12>` from that commit's own tree (`git archive`,
   never the working tree), where `<sha12>` is the first 12 hex digits of the commit;
2. streams it to the VPS: `docker save | ssh bdl-site docker load`;
3. writes `~/beer-die-league-site/compose.yaml` on the VPS, the committed `compose.yaml` with that
   literal tag in place of `${SITE_TAG:?}`, so no env file is involved and a reboot restarts the
   same image. The file replaces the old one only once its SHA-256 matches, so a dropped
   connection can't leave a cut-short file behind;
4. runs `docker compose up -d --wait` there, on that file alone (`-f compose.yaml`, and
   `--env-file /dev/null`, so a stray `compose.override.yaml` or `.env` in that directory has no
   effect), and waits up to 5 minutes for the healthcheck;
5. fetches `https://<site-origin>/` from your machine, and expects a `200` with the site's
   Content-Security-Policy;
6. removes all but the 3 newest `beer-die-league-site` images from the VPS, keeping the one now
   running.

If any step from 3 on fails, the VPS's `compose.yaml` already names the new tag. The message says
how to [roll back](#roll-back).

The first release takes longer: step 4 waits (up to two minutes) while Caddy gets the
certificate.

### Base image updates

The image is built `FROM node:26-alpine` and `caddy:2.11-alpine`, as cached on your machine.
To pick up their security fixes, pull them before a release:

```bash
docker pull node:26-alpine && docker pull caddy:2.11-alpine
npm run release -- --host bdl-site
```

## Check production

After a release, and especially after the first one:

```bash
curl -sI https://<site-origin>/ | rg -i 'content-security-policy|strict-transport|cache-control'
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<site-origin>/   # expect 405
ssh bdl-site 'cd ~/beer-die-league-site && docker compose logs --tail 3 site'  # no IPs, no headers
ssh bdl-site 'cd ~/beer-die-league-site && docker compose ps'                  # (healthy)
```

`Strict-Transport-Security` is `max-age=31536000`, with no `includeSubDomains`, so it never
affects the app's subdomain.

## Roll back

Images from the last three releases stay on the VPS. List them, newest first:

```bash
ssh bdl-site docker image ls beer-die-league-site
```

Then point the VPS at one of them:

```bash
npm run release -- --host bdl-site --rollback <sha12>
```

A rollback checks the same things as a release, except that it doesn't run `npm run verify`: that
image was verified when it was released. It refuses a tag that isn't on the VPS before changing
anything, then runs steps 3 to 5 above. It writes your checkout's committed `compose.yaml`, so
if `compose.yaml` changed since that image was released, check that the old image still works
with it.

To go forward again, release `main` as usual.

## Read the log

```bash
ssh bdl-site 'cd ~/beer-die-league-site && docker compose logs site'
ssh bdl-site 'cd ~/beer-die-league-site && docker compose logs --follow --since 10m site'
```

The access log is JSON lines, one per request, redacted as SPEC §4.4 and the privacy page
describe:

- **Kept:** the method, host, protocol, path (with no query string), status, sizes, duration,
  and `referer_origin`: only the scheme and host of the Referer.
- **Never written:** the client's IP address and port, any request header (User-Agent, Cookie,
  Authorization, X-Forwarded-For, Accept-Language, …), TLS details, response headers, query
  strings, and handler errors.

The healthcheck's own requests show up as lines for `/` every 30 seconds.

Docker keeps at most 5 files of 10 MB each, and deletes the oldest as it goes. That's the
retention the privacy page promises, so don't add log shipping or a longer rotation without
changing that page.

Caddy's own messages, such as certificate renewals, are in the same output.

## Troubleshooting

**`docker compose up --wait` fails on the first release.** Caddy couldn't get a certificate. Read
`docker compose logs site` on the VPS for the ACME error. Usually the DNS record doesn't point at
this VPS yet, or port 80 or 443 is closed (ufw, or the provider's firewall). Fix it, then
run the same release again.

**The smoke check fails, but the VPS says healthy.** The check runs from your machine, so a stale
DNS cache there, or a proxy, can make it fail. Try `curl -sI https://<site-origin>/` yourself.

**`ssh: Could not resolve hostname bdl-site`.** The alias isn't in `~/.ssh/config` on the machine
you're releasing from.

**`HEAD: is …, but origin/main is …`.** Pull, or push and merge your work, then release `main`.
