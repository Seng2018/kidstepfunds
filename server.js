// KidStep Funds server: serves the app, records anonymous visit events, and runs the admin dashboard.
// No cookies, no IP addresses and no eligibility answers are stored.
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const { Pool } = require("pg");
const mountHelen = require("./helen");

const PORT = Number(process.env.PORT || 3000);
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const SALT_SECRET = process.env.SALT_SECRET || "";
const TZ = process.env.TZ_REPORT || "America/Chicago";
// TEST_MODE=1 while testing by IP address: search engines are told not to list the site.
const TEST_MODE = process.env.TEST_MODE === "1";
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) { console.error("Set ADMIN_PASSWORD (12+ characters) in the environment."); process.exit(1); }
if (!SALT_SECRET || SALT_SECRET.length < 16) { console.error("Set SALT_SECRET (16+ random characters) in the environment."); process.exit(1); }

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);

app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.set("X-Frame-Options", "DENY");
  if (TEST_MODE) res.set("X-Robots-Tag", "noindex, nofollow");
  next();
});

// ---------- tracking ----------
const EVENTS = new Set(["view", "check", "pick", "ready", "offer", "apply", "more", "cta", "lang", "legal", "helen"]);
const PROGRAMS = new Set(["t1000", "tacct", "dell", "okst", "529", "prom", "pctc", "terms", "privacy", "x_ssn", "x_state", "x_prom", "x_pctc", "x_fafsa", "x_hs"]);
const LANGS = new Set(["en", "es", "zh", "vi", "lo", "th", "hi"]);
const BOT = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|curl|wget|python|axios/i;

function dayKey() { return new Date().toLocaleDateString("en-CA", { timeZone: TZ }); }
function visitorHash(req) {
  // Daily-rotating salt: the same browser counts once per day, and cannot be followed from day to day.
  const ip = req.headers["cf-connecting-ip"] || req.ip || "";
  const ua = req.headers["user-agent"] || "";
  return crypto.createHash("sha256").update(SALT_SECRET + dayKey() + ip + ua).digest("hex").slice(0, 24);
}
function deviceOf(ua) {
  if (/ipad|tablet|kindle|silk|(android(?!.*mobile))/i.test(ua)) return "tablet";
  if (/mobi|iphone|ipod|android/i.test(ua)) return "mobile";
  return "desktop";
}
function refHost(r, host) {
  try {
    if (!r) return null;
    const h = new URL(r).hostname.replace(/^www\./, "").toLowerCase();
    if (!h || h === host || h.endsWith(".kidstepfunds.com") || h === "kidstepfunds.com") return null;
    if (/(^|\.)facebook\.com$|fb\.me$/.test(h)) return "facebook.com";
    if (/(^|\.)google\./.test(h)) return "google";
    return h.slice(0, 80);
  } catch { return null; }
}
// Simple in-memory rate limit: 120 events per visitor per hour.
const hits = new Map();
setInterval(() => hits.clear(), 60 * 60 * 1000).unref();

app.post("/api/track", express.json({ limit: "2kb", type: ["application/json", "text/plain"] }), async (req, res) => {
  res.status(204).end();
  try {
    const ua = req.headers["user-agent"] || "";
    if (BOT.test(ua) || req.headers["dnt"] === "1") return;
    const b = req.body || {};
    if (!EVENTS.has(b.e)) return;
    const v = visitorHash(req);
    const n = (hits.get(v) || 0) + 1; hits.set(v, n); if (n > 120) return;
    const program = b.d && PROGRAMS.has(b.d.p) ? b.d.p : null;
    const lang = LANGS.has(b.l) ? b.l : null;
    const cc = String(req.headers["cf-ipcountry"] || "").toUpperCase();
    const country = /^[A-Z]{2}$/.test(cc) && cc !== "XX" && cc !== "T1" ? cc : null;
    const p = typeof b.p === "string" ? b.p.slice(0, 100) : null;
    await pool.query(
      "INSERT INTO events (visitor, event, program, lang, country, device, referrer, path) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [v, b.e, program, lang, country, deviceOf(ua), b.e === "view" ? refHost(b.r, req.hostname) : null, p]
    );
  } catch (e) { console.error("track:", e.message); }
});

// ---------- sign-ups for paid help ----------
const FUNDS = new Set(["t1000", "tacct", "dell", "okst", "529", "prom", "pctc"]);
const STATUSES = ["new", "helping", "approved", "billed", "paid", "not_approved"];
const signHits = new Map();
setInterval(() => signHits.clear(), 60 * 60 * 1000).unref();
app.post("/api/signup", express.json({ limit: "4kb" }), async (req, res) => {
  try {
    const ip = req.headers["cf-connecting-ip"] || req.ip || "";
    const n = (signHits.get(ip) || 0) + 1; signHits.set(ip, n);
    if (n > 10) return res.status(429).json({ error: "Too many requests." });
    const b = req.body || {};
    const name = String(b.name || "").trim().slice(0, 60);
    const email = String(b.email || "").trim().toLowerCase().slice(0, 120);
    const phone = String(b.phone || "").replace(/[^\d+]/g, "").slice(0, 16);
    const okE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email), digits = phone.replace(/\D/g, "");
    const okP = digits.length >= 10 && digits.length <= 15;
    if (!name || (!okE && !okP)) return res.status(400).json({ error: "Name and an email or phone are required." });
    const funds = Array.isArray(b.funds) ? [...new Set(b.funds.filter(f => FUNDS.has(f)))] : [];
    const lang = LANGS.has(b.lang) ? b.lang : null;
    // The token lets this family's browser report its own progress to Helen, and nobody else's.
    const token = mountHelen.newToken();
    const r = await pool.query(
      "INSERT INTO signups (name, email, phone, sms_ok, lang, funds, token) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [name, okE ? email : null, okP ? phone : null, !!b.sms && okP, lang, funds, token]
    );
    res.status(201).json({ ok: true, id: r.rows[0].id, token });
  } catch (e) { console.error("signup:", e.message); res.status(500).json({ error: "Could not save." }); }
});

// ---------- admin ----------
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const fails = new Map();
function adminAuth(req, res, next) {
  const ip = req.headers["cf-connecting-ip"] || req.ip || "";
  const f = fails.get(ip) || { n: 0, t: 0 };
  if (f.n >= 10 && Date.now() - f.t < 15 * 60 * 1000) return res.status(429).send("Too many attempts. Try again in 15 minutes.");
  const m = /^Basic (.+)$/.exec(req.headers.authorization || "");
  if (m) {
    const [u, ...rest] = Buffer.from(m[1], "base64").toString().split(":");
    if (safeEqual(u, ADMIN_USER) && safeEqual(rest.join(":"), ADMIN_PASSWORD)) { fails.delete(ip); return next(); }
    fails.set(ip, { n: f.n + 1, t: Date.now() });
  }
  res.set("WWW-Authenticate", 'Basic realm="KidStep Funds admin", charset="UTF-8"');
  res.status(401).send("Sign in required.");
}

app.get("/admin", adminAuth, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "admin", "admin.html"));
});

app.get("/api/admin/stats", adminAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const cur = "ts >= now() - ($1 || ' days')::interval";
  const q = (sql, params = [days]) => pool.query(sql, params).then(r => r.rows);
  try {
    const [totals, prev, daily, langs, countries, devices, sources, programs, recent, live] = await Promise.all([
      q(`SELECT
           COUNT(DISTINCT visitor) FILTER (WHERE event='view')::int AS visitors,
           COUNT(*) FILTER (WHERE event='view')::int AS views,
           COUNT(DISTINCT visitor) FILTER (WHERE event='check')::int AS checked,
           COUNT(DISTINCT visitor) FILTER (WHERE event='ready')::int AS ready,
           COUNT(DISTINCT visitor) FILTER (WHERE event='offer')::int AS offers,
           COUNT(*) FILTER (WHERE event='apply')::int AS applies,
           COUNT(DISTINCT visitor) FILTER (WHERE event='apply')::int AS appliers,
           COUNT(DISTINCT visitor) FILTER (WHERE event='helen')::int AS helen
         FROM events WHERE ${cur}`),
      q(`SELECT
           COUNT(DISTINCT visitor) FILTER (WHERE event='view')::int AS visitors,
           COUNT(*) FILTER (WHERE event='view')::int AS views,
           COUNT(DISTINCT visitor) FILTER (WHERE event='check')::int AS checked,
           COUNT(DISTINCT visitor) FILTER (WHERE event='ready')::int AS ready,
           COUNT(DISTINCT visitor) FILTER (WHERE event='offer')::int AS offers,
           COUNT(*) FILTER (WHERE event='apply')::int AS applies,
           COUNT(DISTINCT visitor) FILTER (WHERE event='apply')::int AS appliers,
           COUNT(DISTINCT visitor) FILTER (WHERE event='helen')::int AS helen
         FROM events WHERE ts >= now() - ($1*2 || ' days')::interval AND ts < now() - ($1 || ' days')::interval`),
      q(`SELECT to_char(d, 'YYYY-MM-DD') AS day,
           COALESCE(COUNT(DISTINCT e.visitor) FILTER (WHERE e.event='view'),0)::int AS visitors,
           COALESCE(COUNT(DISTINCT e.visitor) FILTER (WHERE e.event='check'),0)::int AS checked,
           COALESCE(COUNT(e.*) FILTER (WHERE e.event='apply'),0)::int AS applies
         FROM generate_series((now() AT TIME ZONE $2)::date - ($1::int - 1), (now() AT TIME ZONE $2)::date, '1 day') d
         LEFT JOIN events e ON (e.ts AT TIME ZONE $2)::date = d::date
         GROUP BY d ORDER BY d`, [days, TZ]),
      q(`SELECT COALESCE(lang,'?') AS k, COUNT(DISTINCT visitor)::int AS n FROM events WHERE event='view' AND ${cur} GROUP BY 1 ORDER BY 2 DESC`),
      q(`SELECT COALESCE(country,'?') AS k, COUNT(DISTINCT visitor)::int AS n FROM events WHERE event='view' AND ${cur} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`),
      q(`SELECT device AS k, COUNT(DISTINCT visitor)::int AS n FROM events WHERE event='view' AND ${cur} GROUP BY 1 ORDER BY 2 DESC`),
      q(`SELECT COALESCE(referrer,'direct') AS k, COUNT(DISTINCT visitor)::int AS n FROM events WHERE event='view' AND ${cur} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`),
      q(`SELECT program AS k, COUNT(*)::int AS n FROM events WHERE event='apply' AND program IS NOT NULL AND ${cur} GROUP BY 1 ORDER BY 2 DESC`),
      q(`SELECT ts, event, program, lang, country, device FROM events ORDER BY ts DESC LIMIT 25`, []),
      q(`SELECT COUNT(DISTINCT visitor)::int AS n FROM events WHERE ts >= now() - interval '5 minutes'`, []),
    ]);
    res.json({ days, tz: TZ, generated: new Date().toISOString(), totals: totals[0], prev: prev[0], daily, langs, countries, devices, sources, programs, recent, live: live[0].n });
  } catch (e) {
    console.error("stats:", e.message);
    res.status(500).json({ error: "Could not load stats." });
  }
});

app.get("/api/admin/signups", adminAuth, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const r = await pool.query("SELECT id, created_at, name, email, phone, sms_ok, lang, funds, status, note, progress FROM signups ORDER BY created_at DESC LIMIT 500");
    res.json({ statuses: STATUSES, rows: r.rows });
  } catch (e) { console.error("signups:", e.message); res.status(500).json({ error: "Could not load." }); }
});
app.post("/api/admin/signups/:id", adminAuth, express.json({ limit: "4kb" }), async (req, res) => {
  const id = Number(req.params.id);
  const status = String((req.body || {}).status || "");
  const note = (req.body || {}).note;
  if (!Number.isInteger(id) || !STATUSES.includes(status)) return res.status(400).json({ error: "Bad request." });
  try {
    await pool.query("UPDATE signups SET status=$1, note=COALESCE($2, note), updated_at=now() WHERE id=$3", [status, typeof note === "string" ? note.slice(0, 500) : null, id]);
    res.json({ ok: true });
  } catch (e) { console.error("signup update:", e.message); res.status(500).json({ error: "Could not save." }); }
});

// ---------- Helen, the AI assistant ----------
mountHelen(app, pool);

// ---------- the public app ----------
// The simple step-by-step version is the main page; the full version stays at /full.html.
app.get(["/", "/index.html"], (req, res) => res.sendFile(path.join(__dirname, "public", "simple.html")));
app.get("/full.html", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
if (TEST_MODE) app.get("/robots.txt", (req, res) => res.type("text/plain").send("User-agent: *\nDisallow: /\n"));
app.use(express.static(path.join(__dirname, "public"), { maxAge: "1h", index: "index.html" }));
app.get("/healthz", (req, res) => res.send("ok"));

app.listen(PORT, () => console.log(`KidStep Funds running on port ${PORT}`));
