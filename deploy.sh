#!/usr/bin/env bash
# One-time setup of KidStep Funds on a fresh Ubuntu 22.04/24.04 server, reachable at http://SERVER_IP
# Run as root:  bash deploy.sh
set -euo pipefail
REPO_DIR=/opt/kidstepfunds
cd "$(dirname "$0")"

echo "== Installing Node.js 20, PostgreSQL, nginx =="
apt-get update -y
apt-get install -y curl ca-certificates gnupg postgresql nginx
if ! command -v node >/dev/null || [ "$(node -v | cut -c2- | cut -d. -f1)" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

echo "== Copying the app to $REPO_DIR =="
if [ "$(pwd)" != "$REPO_DIR" ]; then mkdir -p "$REPO_DIR"; cp -r . "$REPO_DIR"; cd "$REPO_DIR"; fi

if [ ! -f .env ]; then
  echo "== Creating database and .env with new random secrets =="
  DBPASS=$(openssl rand -hex 16)
  sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='kidstep'" | grep -q 1 || sudo -u postgres psql -c "CREATE USER kidstep WITH PASSWORD '$DBPASS';"
  sudo -u postgres psql -c "ALTER USER kidstep WITH PASSWORD '$DBPASS';"
  sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='kidstep'" | grep -q 1 || sudo -u postgres psql -c "CREATE DATABASE kidstep OWNER kidstep;"
  ADMINPASS=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
  cat > .env <<ENV
PORT=3000
DATABASE_URL=postgres://kidstep:$DBPASS@localhost:5432/kidstep
ADMIN_USER=admin
ADMIN_PASSWORD=$ADMINPASS
SALT_SECRET=$(openssl rand -hex 24)
TZ_REPORT=America/Chicago
TEST_MODE=1
ENV
  chmod 600 .env
  NEWPASS=$ADMINPASS
fi

echo "== Installing app and creating tables =="
npm install --omit=dev
set -a; . ./.env; set +a
npm run db:init
pm2 delete kidstep >/dev/null 2>&1 || true
pm2 start npm --name kidstep --update-env -- run serve
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null || true

echo "== nginx on port 80 =="
cat > /etc/nginx/sites-available/kidstep <<'NGX'
server {
  listen 80 default_server;
  listen [::]:80 default_server;
  server_name _;
  client_max_body_size 64k;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
NGX
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/kidstep /etc/nginx/sites-enabled/kidstep
nginx -t && systemctl reload nginx
command -v ufw >/dev/null && { ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw --force enable >/dev/null; }

IP=$(curl -s -4 ifconfig.me || hostname -I | awk '{print $1}')
echo
echo "=============================================="
echo " KidStep Funds is running"
echo " App:    http://$IP"
echo " Admin:  http://$IP/admin   (user: admin)"
[ -n "${NEWPASS:-}" ] && echo " Admin password: $NEWPASS   <- write it down now"
echo "=============================================="
