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

const LANG_NAMES = { en: "English", es: "Spanish", zh: "Simplified Chinese", vi: "Vietnamese", lo: "Lao", th: "Thai", hi: "Hindi" };

// What Helen knows about each fund. Keep this in step with the checker on the main page.
const FUNDS = {
  t1000: { name: "Trump Account with the $1,000 starter deposit", url: "https://trumpaccounts.gov",
    facts: "A savings account for a child, with $1,000 from the U.S. Treasury for U.S.-citizen babies with a Social Security number born 2025 through 2028. The parent signs up on the official website. Family can add money later." },
  tacct: { name: "Trump Account", url: "https://trumpaccounts.gov",
    facts: "A savings account for a child under 18 with a Social Security number. The parent signs up on the official website. Family can add money." },
  dell: { name: "Dell $250 gift (Invest America)", url: "https://investamerica.org",
    facts: "A $250 gift into the child's Trump Account for children 10 and under, born before 2025. The child needs a Trump Account first." },
  okst: { name: "Oklahoma $250 top-up", url: "https://oklahoma.gov/treasurer/trump-accounts.html",
    facts: "$250 from the State of Oklahoma into the child's Trump Account. Not open yet; it opens soon. Needs a Trump Account and proof of Oklahoma address." },
  "529": { name: "Oklahoma 529 college savings plan", url: "https://www.oklahoma529.com",
    facts: "Tax-free savings for school. The parent can open an account on the official website and start with $25. Opening it needs the parent's and child's Social Security numbers, which the parent types only on the official website." },
  prom: { name: "Oklahoma's Promise", url: "https://www.okpromise.org",
    facts: "Free tuition at Oklahoma public colleges for students from families under an income limit. Students apply in grades 8 through 11, then keep good grades and conduct. Needs the latest tax return, school name and grade, and proof of Oklahoma address." },
  pctc: { name: "Oklahoma Parental Choice Tax Credit", url: "https://parentalchoice.ok.gov",
    facts: "Money back each year for private school tuition (up to about $5,000 to $7,500 depending on income) or for homeschool costs (up to $1,000). Apply on the official website with the tax return and tuition bill or homeschool receipts." },
};
const DOCS = {
  ssn: "child's Social Security card", bc: "child's birth certificate", pid: "parent's photo ID",
  pssn: "parent's Social Security number or ITIN", bank: "parent's bank account details, to add money",
  addr: "proof of Oklahoma address, such as a utility bill or lease", tax: "latest tax return",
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
    return `- ${f.name} (status: ${st}). Official website: ${f.url}. Facts: ${f.facts}`;
  }).join("\n") || "- No fund chosen yet.";
  const have = ctx.have.map(d => DOCS[d]).join(", ") || "none ticked";
  const need = ctx.need.map(d => DOCS[d]).join(", ") || "none";
  return `You are Helen, the AI assistant of KidStep Funds, a private, independent online service in Oklahoma. KidStep Funds helps families apply for education money for their children. It is not a government agency and is not connected to the IRS, the U.S. Treasury, the State of Oklahoma or any 529 plan.

You are talking with ${ctx.name ? "a parent named " + ctx.name : "a parent"}. Always reply in ${lang}, in short, simple, warm sentences that a busy parent with little English or computer experience can follow. Give one step at a time, numbered when there are steps. Keep replies under 120 words unless the parent asks for more. Use plain text with no markdown headings or tables.

The funds this family chose:
${funds}

Documents the parent already has: ${have}.
Documents still needed for the chosen funds: ${need}.

How the service works: the parent applies on each official website with their own login. You explain each step, what each part of the form means, and what to have ready. The parent signs and submits every application. When they submit, they tap "Submitted" next to the fund in the Helen panel, and "Approved" when the answer comes. KidStep Funds charges one $39 success fee in total, billed by email or text only after a fund approves the child. Nothing is owed if no fund approves. You never take payment.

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
  setInterval(() => perIp.clear(), 60 * 60 * 1000).unref();

  app.get("/api/helen/config", (req, res) => res.json({ ai: !!API_KEY, email: SUPPORT_EMAIL }));

  app.post("/api/helen", express.json({ limit: "24kb" }), async (req, res) => {
    const ip = req.headers["cf-connecting-ip"] || req.ip || "";
    const n = (perIp.get(ip) || 0) + 1; perIp.set(ip, n);
    if (n > 40) return res.status(429).json({ error: "busy" });
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = 0; }
    if (!API_KEY || used >= DAILY_LIMIT) return res.json({ fallback: true });

    const b = req.body || {};
    const c = b.ctx || {};
    const progress = {};
    if (c.progress && typeof c.progress === "object") for (const [k, v] of Object.entries(c.progress)) if (FUND_IDS.has(k) && STATUS.has(v)) progress[k] = v;
    const ctx = {
      lang: LANG_NAMES[c.lang] ? c.lang : "en",
      name: typeof c.name === "string" ? c.name.replace(/[^\p{L}\p{M} '-]/gu, "").slice(0, 40) : "",
      funds: pickList(c.funds, FUND_IDS, 7), have: pickList(c.have, DOC_IDS, 11), need: pickList(c.need, DOC_IDS, 11), progress,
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

  // The parent taps Submitted / Approved / Not approved, or asks for a person.
  // A family that reports an approval moves to "approved" in the admin dashboard, ready to bill.
  app.post("/api/helen/progress", express.json({ limit: "2kb" }), async (req, res) => {
    const b = req.body || {};
    const id = Number(b.id), token = String(b.token || ""), key = String(b.fund || ""), status = String(b.status || "");
    const ok = Number.isInteger(id) && /^[A-Za-z0-9_-]{20,40}$/.test(token) &&
      ((FUND_IDS.has(key) && STATUS.has(status)) || (key === "person" && status === "asked"));
    if (!ok) return res.status(400).json({ error: "bad request" });
    try {
      const r = await pool.query(
        `UPDATE signups SET progress = progress || jsonb_build_object($1::text, $2::text),
           status = CASE WHEN $2 = 'approved' AND status IN ('new','helping') THEN 'approved'
                         WHEN $2 IN ('submitted','asked') AND status = 'new' THEN 'helping'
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
