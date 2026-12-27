#!/usr/bin/env bash
# Deploys aurofa or syafaa from this Mac to the VPS (ssh alias aurofa-vps = root@103.181.142.88 port 2222):
# copies the working tree, rebuilds that one container, checks it answers. The other app is not touched.
# Usage: bash deploy/vps/deploy.sh aurofa|syafaa|kasir
set -euo pipefail
app=${1:?aurofa, syafaa or kasir}
case "$app" in
  aurofa) src=~/Projects/aurofa; host=www.aurofa.com; port=3000; skip=(--exclude tests --exclude docs --exclude .vercel) ;;
  syafaa) src=~/Projects/syafaa; host=syafaa.com; port=3001; skip=(--exclude pos --exclude data --exclude .wrangler --exclude .dev.vars)
          (cd "$src" && node build.mjs) ;;
  kasir)  src=~/Projects/syafaa; host=syafaa.com; port=3002; skip=(--exclude data --exclude pos/data --exclude pos/dist --exclude .wrangler --exclude .dev.vars) ;;
  *) echo "aurofa, syafaa or kasir"; exit 1 ;;
esac
rsync -az --delete -e "ssh -p 2222" --exclude node_modules --exclude .git --exclude '.env*' "${skip[@]}" "$src/" "root@103.181.142.88:/opt/apps/$app/"
ssh aurofa-vps "cd /opt/apps && docker compose up -d --build $app >/dev/null 2>&1 && sleep 3 && curl -fsS -o /dev/null -w '$app %{http_code}\n' -H 'Host: $host' http://127.0.0.1:$port/$([ $app = kasir ] && echo kasir/)"
