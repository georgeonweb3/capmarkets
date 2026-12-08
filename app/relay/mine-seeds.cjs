/** mine-seeds.cjs — pre-mine PoW faucet claim seeds (local CPU only).
 * Usage: node app/relay/mine-seeds.cjs [difficulty=3] [count=300]
 * Appends to app/.relay/pow-seeds.json (mode 600). Seeds are throwaway
 * claim signers; never logged. */
"use strict";
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const L = require("../lib.cjs");
const SEEDS_PATH = path.join(__dirname, "..", ".relay", "pow-seeds.json");
const difficulty = Number(process.argv[2] || 3);
const count = Number(process.argv[3] || 300);

let seeds = [];
try { seeds = JSON.parse(fs.readFileSync(SEEDS_PATH, "utf8")); } catch (_) {}
const bin = path.join(L.APP, "pow-mine");
const workers = [];
let done = false;
const t0 = Date.now();
function finish() {
  if (done) return; done = true;
  workers.forEach((p) => p.kill("SIGTERM"));
  fs.writeFileSync(SEEDS_PATH, JSON.stringify(seeds), { mode: 0o600 });
  const hist = seeds.reduce((a, s) => { a[s.prefixLen] = (a[s.prefixLen] || 0) + 1; return a; }, {});
  console.log(`mined total=${seeds.length} in ${Math.round((Date.now() - t0) / 1000)}s histogram=${JSON.stringify(hist)}`);
}
for (let w = 0; w < 4; w++) {
  const p = spawn(bin, [String(difficulty), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  let buf = "";
  p.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    const lines = buf.split("\n"); buf = lines.pop();
    for (const line of lines) {
      const [seedHex, , pre] = line.trim().split(/\s+/);
      if (seedHex && seedHex.length === 64) {
        seeds.push({ seedHex, prefixLen: Number(pre) });
        if (seeds.length >= count) finish();
      }
    }
  });
  workers.push(p);
}
setTimeout(finish, 900_000);
