// School search: parents find their child's public school and see whether every student there eats free.
// Data: NCES Common Core of Data (CCD) school directory, served as JSON by the Urban Institute Education Data Portal.
// lunch_program codes: 0 No, 1 Yes (no provision), 2 Community Eligibility Provision (all students free),
// 3/4/5 Provision 1/2/3 (Provision 2 and 3 serve every student free), -1/-2/-3 missing.
// Each state's list is fetched once and kept in memory for a day. If the service cannot be reached,
// the page lets the parent skip this step; nothing else depends on it.
const BASE = process.env.SCHOOL_DATA_URL || "https://educationdata.urban.org/api/v1/schools/ccd/directory";
const YEAR = Number(process.env.SCHOOL_DATA_YEAR || 2023);
const FIPS = { AL: 1, AK: 2, AZ: 4, AR: 5, CA: 6, CO: 8, CT: 9, DE: 10, DC: 11, FL: 12, GA: 13, HI: 15, ID: 16, IL: 17, IN: 18,
  IA: 19, KS: 20, KY: 21, LA: 22, ME: 23, MD: 24, MA: 25, MI: 26, MN: 27, MS: 28, MO: 29, MT: 30, NE: 31, NV: 32, NH: 33, NJ: 34,
  NM: 35, NY: 36, NC: 37, ND: 38, OH: 39, OK: 40, OR: 41, PA: 42, RI: 44, SC: 45, SD: 46, TN: 47, TX: 48, UT: 49, VT: 50, VA: 51,
  WA: 53, WV: 54, WI: 55, WY: 56 };
const DAY = 24 * 60 * 60 * 1000;
const cache = new Map();   // state -> { at, list | null, p: Promise }

const title = s => String(s || "").toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Of|The|And|At)\b/g, w => w.toLowerCase());
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

async function fetchState(st) {
  const list = [];
  for (const year of [YEAR, YEAR - 1]) {
    let url = `${BASE}/${year}/?fips=${FIPS[st]}`;
    for (let page = 0; url && page < 10; page++) {
      const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 30000);
      let j;
      try {
        const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
        if (!r.ok) throw new Error("HTTP " + r.status);
        j = await r.json();
      } finally { clearTimeout(timer); }
      for (const x of j.results || []) {
        if (x.school_status != null && ![1, 3, 4, 5, 8].includes(Number(x.school_status))) continue; // skip closed schools
        const name = x.school_name || x.sch_name;
        if (!name) continue;
        list.push({ id: String(x.ncessch || ""), n: title(name), c: title(x.city_location || x.city_mailing || ""), z: String(x.zip_location || "").slice(0, 5),
          lp: Number(x.lunch_program ?? -1), lo: Number(x.lowest_grade_offered ?? -9), hi: Number(x.highest_grade_offered ?? -9) });
      }
      url = j.next || null;
    }
    if (list.length) return list;
  }
  return list;
}

function load(st) {
  const c = cache.get(st);
  if (c && c.list && Date.now() - c.at < DAY) return Promise.resolve(c.list);
  if (c && c.p) return c.p;
  const p = fetchState(st)
    .then(list => { cache.set(st, { at: Date.now(), list }); return list; })
    .catch(e => { console.error("schools", st + ":", e.message); cache.delete(st); return null; });
  cache.set(st, { p });
  return p;
}

module.exports = function mountSchools(app) {
  const hits = new Map();
  setInterval(() => hits.clear(), 60 * 1000).unref();
  app.get("/api/schools", async (req, res) => {
    const ip = req.headers["cf-connecting-ip"] || req.ip || "";
    const n = (hits.get(ip) || 0) + 1; hits.set(ip, n);
    if (n > 60) return res.status(429).json({ error: "busy" });
    const st = String(req.query.st || "").toUpperCase(), q = norm(req.query.q).slice(0, 60);
    if (!FIPS[st] || q.length < 2) return res.status(400).json({ error: "bad request" });
    const list = await load(st);
    if (!list) return res.json({ ok: false, results: [] });
    const words = q.split(" ");
    const results = [];
    for (const s of list) {
      const hay = norm(s.n + " " + s.c + " " + s.z);
      if (words.every(w => hay.includes(w))) { results.push(s); if (results.length >= 15) break; }
    }
    res.set("Cache-Control", "public, max-age=3600");
    res.json({ ok: true, results });
  });
};
module.exports.FIPS = FIPS;
