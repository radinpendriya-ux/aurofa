#!/usr/bin/env bash
# Vercel cron "/api/tiktok-cleanup" (0 19 * * * UTC) on the VPS: /etc/cron.d/apps-cron at 02.00 WIB.
set -euo pipefail
secret=$(sed -n 's/^CRON_SECRET=`\(.*\)`$/\1/p' /opt/apps/env/aurofa.env)
curl -fsS -m 300 -H "Authorization: Bearer $secret" http://127.0.0.1:3000/api/tiktok-cleanup
echo
