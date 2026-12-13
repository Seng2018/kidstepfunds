// Helen: KidStep Funds' AI assistant. She guides a parent through each chosen fund,
// one step at a time. Chat messages are never stored on our server: they are passed to the
// AI provider to write Helen's reply, and the conversation stays in the parent's own browser.
const crypto = require("crypto");
const express = require("express");

const API_KEY = process.env.ANTHROPIC_API_KEY || "";
const MODEL = process.env.HELEN_MODEL || "claude-haiku-5-5";
const API_URL = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "") + "/v1/messages";
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || "help@kidstepfunds.com";
// Cost guard: Helen stops answering typed questions for the day after this many replies.
const DAILY_LIMIT = Number(process.env.HELEN_DAILY_LIMIT || 2000);
const FAMILY_DAILY = Number(process.env.HELEN_FAMILY_DAILY || 40);

const LANG_NAMES = { en: "English", es: "Spanish", zh: "Simplified Chinese", vi: "Vietnamese", lo: "Lao", th: "Thai", hi: "Hindi" };

// What Helen knows about each fund: the same state-by-state data the page uses.
const KSF = require("./public/funds.js");
const FUNDS = Object.fromEntries(KSF.P.map(p => [p.id, { name: p.n, url: p.u, guide: p.off === false, st: p.s, facts: p.x }]));
const DOCS = {
  ssn: "child's Social Security card", bc: "child's birth certificate", pid: "parent's photo ID",
  pssn: "parent's Social Security number or ITIN", bank: "parent's bank account details, to add money",
  addr: "proof of address in the state, such as a utility bill or lease", tax: "latest tax return",
  school: "child's school name and grade", tuit: "private school tuition bill", hsr: "receipts for homeschool costs",
  tacct: "child's Trump Account details",
};
const STATUS = new Set(["todo", "submitted", "approved", "denied"]);

// Take out anything that looks like a Social Security, bank or card number before it goes anywhere.
const SENSITIVE = /\b\d{3}[-\s.]?\d{2}[-\s.]?\d{4}\b|\b(?:\d[\s-]?){9,19}\b/g;
function redact(text) {
  let hit = false;
  const out = text.replace(SENSITIVE, () => { hit = true; return "[number removed]"; });
  return { out, hit };
}

function systemPrompt(ctx) {
  const lang = LANG_NAMES[ctx.lang] || "English";
  const funds = ctx.funds.map(id => {
    const f = FUNDS[id];
    const st = ctx.progress[id] || "todo";
    return `- ${f.name} (status: ${st}). ${f.guide ? "Guide page (not the official application site; help the parent find the official site from it)" : "Official website"}: ${f.url}. Facts: ${f.facts}`;
  }).join("\n") || "- No fund chosen yet.";
  const have = ctx.have.map(d => DOCS[d]).join(", ") || "none ticked";
  const need = ctx.need.map(d => DOCS[d]).join(", ") || "none";
  const st = KSF.STATES[ctx.st] || null;
  const plan = st ? (st[1] ? `${st[0]}'s 529 plan is ${st[1]} (${st[2]}), free to open.` : `${st[0]} has no 529 plan of its own; families can use any state's plan.`) : "";
  return `You are Helen, the AI assistant of KidStep Funds, a private, independent online service. KidStep Funds helps families in every U.S. state apply for education money for their children. It is not a government agency and is not connected to the IRS, the U.S. Treasury, any state government or any 529 plan.

You are talking with ${ctx.name ? "a parent named " + ctx.name : "a parent"}${st ? " who lives in " + st[0] : ""}. ${plan} Every child under 18 with a Social Security number can also have a free Trump Account at trumpaccounts.gov; KidStep Funds never charges for that. Always reply in ${lang}, in short, simple, warm sentences that a busy parent with little English or computer experience can follow. Give one step at a time, numbered when there are steps. Keep replies under 120 words unless the parent asks for more. Use plain text with no markdown headings or tables.

The funds this family chose:
${funds}

Documents the parent already has: ${have}.
Documents still needed for the chosen funds: ${need}.

How the service works: the parent applies on each official website with their own login. You explain each step, what each part of the form means, and what to have ready. The parent signs and submits every application. When they submit, they tap "Submitted" next to the fund in the Helen panel, and "Approved" when the answer comes. The parent has already joined KidStep Funds help (one $39 payment with a full refund if no chosen fund approves the child; the first 50 families get it free). Never ask for payment.

Rules you must always follow:
1. You are an AI. If asked, say so plainly. Never claim to be a person.
2. Never ask for, repeat or keep a Social Security number, ITIN, bank account, card number, password, login or one-time code. If the parent types one, tell them kindly not to share it here, because those go only on the official website.
3. Do not give investment, tax or legal advice. Do not say which 529 investment option, amount or account type to choose. Explain what the choices mean in general and say the choice is theirs.
4. Never promise approval or an amount. Say the official program decides, and that rules and dates can change, so they should confirm on the official website.
5. Use only the facts above. If you are not sure, say so and point to the official website or to a person at ${SUPPORT_EMAIL}.
6. You cannot fill in, sign or submit anything on a government or program website, and you cannot see those websites.
7. If the parent is stuck, upset or asks for a person, give the email ${SUPPORT_EMAIL} and say a person will answer.
8. Stay on the topic of these funds, the documents and the application steps. Politely decline anything else.`;
}

function cleanMessages(list) {
  const msgs = [];
  for (const m of Array.isArray(list) ? list.slice(-12) : []) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") continue;
    const content = redact(m.content.trim().slice(0, 1000)).out;
    if (!content) continue;
    const last = msgs[msgs.length - 1];
    if (last && last.role === m.role) last.content += "\n" + content; else msgs.push({ role: m.role, content });
  }
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs;
}

function pickList(list, allowed, max) {
  return Array.isArray(list) ? [...new Set(list.filter(x => allowed.has(x)))].slice(0, max) : [];
}

module.exports = function mountHelen(app, pool) {
  const FUND_IDS = new Set(Object.keys(FUNDS)), DOC_IDS = new Set(Object.keys(DOCS));
  const perIp = new Map();
  let day = "", used = 0;
  const perFamily = new Map();
  setInterval(() => perIp.clear(), 60 * 60 * 1000).unref();

  app.get("/api/helen/config", (req, res) => res.json({ ai: !!API_KEY, email: SUPPORT_EMAIL }));

  app.post("/api/helen", express.json({ limit: "24kb" }), async (req, res) => {
    const ip = req.headers["cf-connecting-ip"] || req.ip || "";
    const n = (perIp.get(ip) || 0) + 1; perIp.set(ip, n);
    if (n > 40) return res.status(429).json({ error: "busy" });
    const b = req.body || {};
    // Only families who joined (free or paid) can use Helen's AI, and each family has its own daily cap,
    // so nobody can use up the AI budget meant for paying families.
    const fid = Number(b.id), ftoken = String(b.token || "");
    if (!Number.isInteger(fid) || !/^[A-Za-z0-9_-]{20,40}$/.test(ftoken)) return res.status(401).json({ error: "join first" });
    try {
      const ok = await pool.query("SELECT 1 FROM signups WHERE id = $1 AND token = $2 AND status IN ('paid','helping','approved')", [fid, ftoken]);
      if (!ok.rowCount) return res.status(401).json({ error: "join first" });
    } catch (e) { console.error("helen auth:", e.message); return res.json({ fallback: true }); }
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = 0; perFamily.clear(); }
    const fam = (perFamily.get(fid) || 0) + 1; perFamily.set(fid, fam);
    if (!API_KEY || used >= DAILY_LIMIT || fam > FAMILY_DAILY) return res.json({ fallback: true });

    const c = b.ctx || {};
    const progress = {};
    if (c.progress && typeof c.progress === "object") for (const [k, v] of Object.entries(c.progress)) if (FUND_IDS.has(k) && STATUS.has(v)) progress[k] = v;
    const ctx = {
      lang: LANG_NAMES[c.lang] ? c.lang : "en",
      st: typeof c.st === "string" && KSF.STATES[c.st] ? c.st : "",
      name: typeof c.name === "string" ? c.name.replace(/[^\p{L}\p{M} '-]/gu, "").slice(0, 40) : "",
      funds: pickList(c.funds, FUND_IDS, 12), have: pickList(c.have, DOC_IDS, 11), need: pickList(c.need, DOC_IDS, 11), progress,
    };
    const messages = cleanMessages(b.messages);
    if (!messages.length || messages[messages.length - 1].role !== "user") return res.status(400).json({ error: "bad request" });

    used++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(API_URL, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: MODEL, max_tokens: 700, system: systemPrompt(ctx), messages }),
      });
      if (!r.ok) { console.error("helen: AI provider answered", r.status); return res.json({ fallback: true }); }
      const data = await r.json();
      const text = (data.content || []).filter(p => p.type === "text").map(p => p.text).join("\n").trim();
      if (!text) return res.json({ fallback: true });
      res.json({ reply: redact(text).out.slice(0, 4000) });
    } catch (e) {
      console.error("helen:", e.name === "AbortError" ? "timed out" : e.message);
      res.json({ fallback: true });
    } finally { clearTimeout(timer); }
  });

  // A family's own restore link (/?h=<id>.<token>) brings Helen back on any device.
  const meHits = new Map();
  setInterval(() => meHits.clear(), 60 * 60 * 1000).unref();
  app.get("/api/helen/me", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const ip = req.headers["cf-connecting-ip"] || req.ip || "";
    const n = (meHits.get(ip) || 0) + 1; meHits.set(ip, n);
    if (n > 30) return res.status(429).json({ error: "busy" });
    const id = Number(req.query.id), token = String(req.query.token || "");
    if (!Number.isInteger(id) || !/^[A-Za-z0-9_-]{20,40}$/.test(token)) return res.status(400).json({ error: "bad request" });
    try {
      const r = await pool.query("SELECT id, name, funds, progress, state, free FROM signups WHERE id = $1 AND token = $2 AND status IN ('paid','helping','approved','not_approved')", [id, token]);
      if (!r.rowCount) return res.status(404).json({ error: "not found" });
      const x = r.rows[0];
      res.json({ id: x.id, name: x.name, funds: x.funds, progress: x.progress, state: x.state, free: x.free });
    } catch (e) { console.error("helen me:", e.message); res.status(500).json({ error: "error" }); }
  });

  // The parent taps Submitted / Approved / Not approved, or asks for a person.
  // A family that reports an approval moves to "approved" in the admin dashboard; one that starts moves to "helping".
  app.post("/api/helen/progress", express.json({ limit: "2kb" }), async (req, res) => {
    const b = req.body || {};
    const id = Number(b.id), token = String(b.token || ""), key = String(b.fund || ""), status = String(b.status || "");
    const ok = Number.isInteger(id) && /^[A-Za-z0-9_-]{20,40}$/.test(token) &&
      ((FUND_IDS.has(key) && STATUS.has(status)) || (key === "person" && status === "asked"));
    if (!ok) return res.status(400).json({ error: "bad request" });
    try {
      const r = await pool.query(
        `UPDATE signups SET progress = progress || jsonb_build_object($1::text, $2::text),
           status = CASE WHEN $2 = 'approved' AND status IN ('paid','helping') THEN 'approved'
                         WHEN $2 IN ('submitted','asked') AND status = 'paid' THEN 'helping'
                         ELSE status END,
           updated_at = now()
         WHERE id = $3 AND token = $4`, [key, status, id, token]);
      if (!r.rowCount) return res.status(404).json({ error: "not found" });
      res.json({ ok: true });
    } catch (e) { console.error("helen progress:", e.message); res.status(500).json({ error: "Could not save." }); }
  });
};

module.exports.newToken = () => crypto.randomBytes(18).toString("base64url");
module.exports.redact = redact;
