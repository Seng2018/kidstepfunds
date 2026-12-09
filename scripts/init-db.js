const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const sql = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8");
// Retry for up to ~40 seconds so the app can start while the database is still waking up.
(async () => {
  for (let i = 1; i <= 20; i++) {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try { await pool.query(sql); await pool.end(); console.log("Database ready."); return; }
    catch (e) { await pool.end().catch(() => {}); if (i === 20) { console.error(e.message); process.exit(1); }
      console.log("Waiting for the database..."); await new Promise(r => setTimeout(r, 2000)); }
  }
})();
