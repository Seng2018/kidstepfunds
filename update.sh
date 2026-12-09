#!/usr/bin/env bash
# Pull the newest code from GitHub and restart. Run on the server: bash /opt/kidstepfunds/update.sh
set -euo pipefail
cd /opt/kidstepfunds
git pull --ff-only
npm install --omit=dev
set -a; . ./.env; set +a
npm run db:init
pm2 restart kidstep --update-env
echo "Updated."
