# KidStep Funds — kidstepfunds.com

The eligibility checker (7 languages), cookieless visit tracking, and a password-protected admin dashboard.

```
public/simple.html  the app parents use (main page) → https://kidstepfunds.com
public/index.html   the full version              → https://kidstepfunds.com/full.html
admin/admin.html    the admin dashboard           → https://kidstepfunds.com/admin
server.js           Express server + tracking API
schema.sql          PostgreSQL table
```

## What is tracked (and what is not)
Events: page visit, first answer changed ("checked a child"), click on an official program link (which program),
"Check free" button, language change, legal page opened. Stored with: language, device type, country
(from Cloudflare), and the referring website's name.

Not stored: cookies, IP addresses, names, eligibility answers. Visitors are counted with a hash that changes
every day, so nobody can be followed from day to day. Bots and browsers with "Do Not Track" are skipped.

## Test inside GitHub (Codespaces, free)
On the repo page: **Code → Codespaces → Create codespace on main**. After 2–3 minutes the app starts by itself
and opens in a new tab. Admin: add `/admin` to that address (user `admin`, password `kidstep-test-2026`).
To share the test link: **Ports** tab → right-click port 3000 → **Port visibility → Public**.

## Quick test by IP address (fresh Ubuntu droplet)
```
git clone https://github.com/Seng2018/kidstepfunds.git /opt/kidstepfunds
bash /opt/kidstepfunds/deploy.sh      # prints http://YOUR_IP and the admin password
```
Later updates: `bash /opt/kidstepfunds/update.sh`



## Deploy on a DigitalOcean droplet (same setup as Tanda Flash)
1. Install Node 18+ and PostgreSQL, then create the database:
   ```
   sudo -u postgres psql -c "CREATE USER kidstep WITH PASSWORD 'choose-a-password';"
   sudo -u postgres psql -c "CREATE DATABASE kidstep OWNER kidstep;"
   ```
2. Copy this folder to the server, then:
   ```
   cp .env.example .env      # fill in every value
   npm install
   set -a && . ./.env && set +a
   npm run db:init
   npm start                  # or: pm2 start server.js --name kidstep
   ```
3. Put nginx in front (proxy to port 3000) and point kidstepfunds.com to the droplet in Cloudflare
   with the orange cloud (proxied) on. Cloudflare supplies the visitor country.
4. Open https://kidstepfunds.com/admin and sign in with ADMIN_USER / ADMIN_PASSWORD.

## Keep it safe
- Use a long ADMIN_PASSWORD and a random SALT_SECRET; never commit `.env` to GitHub.
- Admin sign-in locks for 15 minutes after 10 wrong passwords.
- Always serve over HTTPS (Cloudflare does this).
