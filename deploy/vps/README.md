# VPS aurofa.com + syafaa.com

Since 27 Dec 2026 both sites run on one VPS. Vercel (aurofa) and the Cloudflare Worker (syafaa) are kept, unused, as
the way back.

- **Server:** IDCloudHost Cloud VPS Basic 2 vCPU / 2 GB / 20 GB, Ubuntu 24.04, SouthJKT-a, `103.181.142.88`, billed
  hourly from the prepaid balance of billing account 1200295677 (console.idcloudhost.com, radinpendriya@gmail.com).
- **Access:** `ssh aurofa-vps` (root, port **2222**, key `~/.ssh/id_ed25519`). Port 22 is blocked by IDCloudHost's
  network. Password login is off. User `radin` (sudo) has its password in the Keychain (`idcloudhost-vm`), for the web
  Terminal in the IDCloudHost console. IDCloudHost firewall `web-ssh`: 22, 80, 443, 2222.
- **Layout:** `/opt/apps/{aurofa,syafaa}` = code, `compose.yml` = containers `aurofa` (3000), `syafaa` (3001), `caddy`
  (80/443), `env/*.env` = secrets (Node `--env-file`, values in backticks, mode 400), `certs/` = Cloudflare Origin
  certificates (valid until 2041, private keys made on the VPS), `data/syafaa/syafaa.db` = the former D1.
- **Cloudflare:** both zones proxied (orange) to the VPS; Caddy drops any connection that does not come from
  Cloudflare. API token "VPS aurofa-syafaa: DNS + SSL" in the Keychain (`cloudflare-api` / `vps-dns-ssl`).
- **Code:** `server.mjs` in each repo runs the unchanged Vercel functions / Worker on Node. syafaa's `wrangler.jsonc`
  has no routes, so a push to its repo (Workers Builds) does not take the domain back.

## Kasir (syafaa.com/kasir)

Since 27 Dec 2026 the Kasir Syafaa (`~/Projects/syafaa/pos`, Dockerfile `pos/Dockerfile`, context = the syafaa repo)
runs as container `kasir` (3002 → 4700). Caddy sends `/kasir*` there behind a browser password (user `syafaa`,
password in the Keychain `syafaa-kasir` / `pintu-syafaa`), so the 6-digit PINs cannot be guessed from the internet;
the rest of syafaa.com goes to `syafaa`. Data `data/kasir/` (kasir.db + `wa/` media), env `env/kasir.env` (Gemini,
RajaOngkir, Aurora WhatsApp token, KV read-only). Deploy: `bash deploy/vps/deploy.sh kasir`. On the VPS WhatsApp
sending starts switched off (Pengaturan AI); while the copy on the Mac still runs, turn it on in only one place.
The Gemini key cannot be changed from the Kasir screen here (that writes the Mac Keychain): edit `env/kasir.env`.

## Pulau Aurora, the public game (www.aurofa.com/game)

Since 2 Jan 2027. Code: `~/Projects/aurofa-game` (local folder, taken from the HRIS Virtual Office by `npm run ambil`;
office data is cut off in `ganti/`). Container `game` (3003), data `data/game/game.db` (players, purses, sessions), env
`env/game.env` (`RESEND_API_KEY`; optional `GAME_DAILY_MAIL`, default 70 sign-in emails a day). Sign-in = 6-digit code
by email. 8 rooms of 12 players. Deploy: `bash deploy/vps/deploy.sh game` (builds and tests on the Mac, sends the result).

## Deploy

`bash deploy/vps/deploy.sh aurofa` or `... syafaa` (copies the tree, rebuilds that container). No downtime: Caddy holds
requests up to 15 s while the container is replaced (tested 27 Dec: 106/106 answered during two recreates), and
dockerd has live-restore, so a Docker restart keeps the containers running. A push to GitHub
still deploys Vercel / the Worker, which no longer serve the domains.

## Secrets

From the Keychain: `sh ~/.config/aurofa/env-file.sh aurofa-env > aurofa.env` (and `syafaa-env`; syafaa also needs
`RESEND_API_KEY`). Copy to `/opt/apps/env/`, `chown 1000:1000`, `chmod 400`, then `docker compose up -d <app>`.

## Backup

`harden.sh` = SSH, fail2ban, ufw, Docker (log caps, live-restore, build cache caps), weekly image prune, sysctl,
as on the Core VPS. `site-watchdog.sh` every minute emails radinpendriya@gmail.com after 3 minutes down.

`backup.sh` at 02.00 WIB (`/etc/cron.d/apps-backup`): syafaa.db, aurofa's Upstash KV (JSON of every key) and the
server setup (env, certs, compose, Caddyfile, rclone.conf), to Google Drive radinpendriya@gmail.com folder
"Backup VPS Aurofa Syafaa", encrypted by rclone crypt through our own Google client "Backup VPS rclone" (Cloud project My First Project;
client id/secret in Keychain `aurofa-backup`; key: `crypt-password` and
`crypt-salt`). 7 daily + 4 weekly + 3 monthly; failure emails radinpendriya@gmail.com. `tiktok-cleanup.sh` replaces
the Vercel cron (`/etc/cron.d/apps-cron`, 02.00 WIB).

Restore on a new server: install Docker + rclone, create `radindrive` (drive, scope drive.file) and `radincrypt`
(crypt over `radindrive:Backup VPS Aurofa Syafaa`, the two Keychain passwords), then
`rclone copy radincrypt:config/<newest> .` and unpack at `/`, copy the code, `gunzip` the newest
`radincrypt:syafaa/...db.gz` to `/opt/apps/data/syafaa/syafaa.db`, `docker compose up -d`, point the DNS.

## Way back (rollback)

aurofa: A `aurofa.com` → `216.198.79.1`, CNAME `www` → `c748b784d8bb177d.vercel-dns-017.com` (both proxied).
syafaa: delete the two A records, put the `routes` back in `wrangler.jsonc`, export `syafaa.db` into D1, `npm run deploy`.
