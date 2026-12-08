/**
 * pump.cjs — agent-side mailbox pump.
 *   node app/relay/pump.cjs next     -> print oldest unanswered request + relay URL (or NONE)
 *   node app/relay/pump.cjs respond  -> read app/.relay/res-in.txt (raw relay fetch text),
 *                                       verify SHA256 header, write res-<seq>.json
 *   node app/relay/pump.cjs status   -> pending/answered counts + last request summary
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { DIR, sha256Hex } = require("./mailbox.cjs");

function listSeqs(prefix) {
  return fs.readdirSync(DIR)
    .filter((f) => f.startsWith(prefix) && f.endsWith(".json"))
    .map((f) => parseInt(f.slice(prefix.length, -5), 10))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

function pending() {
  const answered = new Set(listSeqs("res-"));
  return listSeqs("req-").filter((s) => !answered.has(s));
}

const cmd = process.argv[2];

if (cmd === "next") {
  const p = pending();
  if (!p.length) { console.log("NONE"); process.exit(0); }
  const seq = p[0];
  const req = JSON.parse(fs.readFileSync(path.join(DIR, `req-${seq}.json`), "utf8"));
  console.log(`SEQ ${seq} METHOD ${JSON.stringify(req.method)} PENDING ${p.length}`);
  console.log(`URL ${req.url}`);
} else if (cmd === "respond") {
  const p = pending();
  if (!p.length) { console.log("NO_PENDING"); process.exit(1); }
  const seq = p[0];
  const raw = fs.readFileSync(path.join(DIR, "res-in.txt"), "utf8");
  const m = raw.match(/SHA256:([0-9a-f]{64}) LEN:(\d+)/);
  if (!m) {
    if (/method not allowed|forbidden|bad request/.test(raw)) {
      const req = JSON.parse(fs.readFileSync(path.join(DIR, `req-${seq}.json`), "utf8"));
      const id = Array.isArray(JSON.parse(req.body)) ? null : JSON.parse(req.body).id;
      const response = { jsonrpc: "2.0", id: id === undefined ? 1 : id, error: { code: -32601, message: "relay: " + raw.trim().slice(0, 120) } };
      fs.writeFileSync(path.join(DIR, `res-${seq}.json`), JSON.stringify({ seq, response }));
      console.log(`OK seq=${seq} synthetic relay error written (${raw.trim().slice(0, 80)}) pending=${p.length - 1}`);
      process.exit(0);
    }
    console.log("NO_HEADER in res-in.txt; first 200 chars:", raw.slice(0, 200)); process.exit(2);
  }
  const after = raw.slice(raw.indexOf(m[0]) + m[0].length);
  let parsed;
  try {
    parsed = JSON.parse(after.trim());
  } catch (_) {
    // Browser text extraction may wrap lines; joining lines is safe for
    // JSON outside string literals, and the hash check below catches
    // any in-string corruption.
    parsed = JSON.parse(after.split("\n").map((l) => l.trim()).join(""));
  }
  const canonical = JSON.stringify(parsed);
  const hash = sha256Hex(canonical);
  if (hash !== m[1]) {
    console.log(`HASH_MISMATCH seq=${seq} expected=${m[1]} got=${hash} len=${canonical.length}/${m[2]} — re-fetch required`);
    process.exit(3);
  }
  fs.writeFileSync(path.join(DIR, `res-${seq}.json`), JSON.stringify({ seq, response: parsed }));
  const summary = parsed.error ? `error ${JSON.stringify(parsed.error).slice(0, 160)}`
    : Array.isArray(parsed) ? `batch[${parsed.length}]`
    : `result ${JSON.stringify(parsed.result).slice(0, 160)}`;
  console.log(`OK seq=${seq} ${summary} pending=${p.length - 1}`);
} else if (cmd === "status") {
  const reqs = listSeqs("req-");
  const p = pending();
  console.log(`requests=${reqs.length} pending=${p.length}${p.length ? " oldest=" + p[0] : ""}`);
  if (reqs.length) {
    const last = JSON.parse(fs.readFileSync(path.join(DIR, `req-${reqs[reqs.length - 1]}.json`), "utf8"));
    console.log(`last seq=${last.seq} method=${JSON.stringify(last.method)} when=${last.when}`);
  }
} else {
  console.log("usage: pump.cjs next|respond|status");
  process.exit(1);
}
