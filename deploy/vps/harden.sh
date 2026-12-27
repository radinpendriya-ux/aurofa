#!/usr/bin/env bash
# Server hardening for the aurofa/syafaa VPS, modelled on the Core + HRIS VPS (security audit 8 Nov 2026, Docker
# incident 28 Nov 2026), sized for a 20 GB disk. Safe to run again. Run as root on the VPS.
set -euo pipefail

# SSH: keys only (set at install), plus the Core extras.
cat > /etc/ssh/sshd_config.d/30-core-like.conf <<'EOF'
PermitEmptyPasswords no
X11Forwarding no
LoginGraceTime 30
MaxAuthTries 4
EOF
sshd -t && systemctl restart ssh

# fail2ban: Ubuntu 24.04 logs sshd to journald, so backend systemd (as on Core). Lenient: keys only already.
cat > /etc/fail2ban/jail.d/sshd.local <<'EOF'
[sshd]
enabled = true
backend = systemd
port = 22,2222
maxretry = 10
findtime = 10m
bantime = 1h
ignoreip = 127.0.0.1/8 ::1
journalmatch = _SYSTEMD_UNIT=ssh.service + _COMM=sshd
EOF
systemctl restart fail2ban

# ufw as a second wall behind the IDCloudHost firewall (Docker's published 80/443 are handled by Docker's own rules).
ufw allow 2222/tcp >/dev/null; ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

# Docker: log caps, containers survive a dockerd restart, no userland proxy (use 127.0.0.1, never localhost),
# BuildKit cache capped for a 20 GB disk. One `type=x` filter per rule (see Core AGENTS.md).
cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": true,
  "userland-proxy": false,
  "builder": {
    "gc": {
      "enabled": true,
      "policy": [
        { "filter": ["type=exec.cachemount"], "maxUsedSpace": "1GB" },
        { "filter": ["type=source.local"], "maxUsedSpace": "512MB" },
        { "reservedSpace": "1GB", "maxUsedSpace": "4GB", "minFreeSpace": "4GB" },
        { "all": true, "reservedSpace": "1GB", "maxUsedSpace": "4GB", "minFreeSpace": "4GB" }
      ]
    }
  }
}
EOF
dockerd --validate --config-file /etc/docker/daemon.json
systemctl restart docker

# Weekly cleanup of unused images and build cache (Core: docker-image-prune, docker-builder-prune).
cat > /etc/cron.d/docker-prune <<'EOF'
30 3 * * 0 root docker image prune -af --filter "until=168h" > /dev/null 2>&1
45 3 * * 0 root docker builder prune -af --filter "until=168h" > /dev/null 2>&1
EOF

# Kernel/network: drop spoofed and redirect packets, SYN cookies.
cat > /etc/sysctl.d/90-apps-hardening.conf <<'EOF'
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.tcp_syncookies = 1
kernel.kptr_restrict = 2
EOF
sysctl -q --system

# Site watchdog every minute (Core: site-watchdog.sh).
echo '* * * * * root /opt/apps/backup/site-watchdog.sh' > /etc/cron.d/apps-watchdog
echo "hardening OK"
