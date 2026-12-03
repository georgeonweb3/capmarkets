/**
 * fill-frontend.cjs — write live config into docs/index.html:
 * MARKETS entries from app/markets.json (wave-1 + wave-2 + vault),
 * ARENA_AGENTS from app/arena-state.json. Idempotent: replaces the
 * marked blocks wholesale.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const L = require("./lib.cjs");

const htmlPath = path.join(L.ROOT, "docs", "index.html");
let html = fs.readFileSync(htmlPath, "utf8");

const markets = L.readMarkets();
const sourceFor = (m) => {
  if (m.kind === "vault") return "CoinGecko SOL/USD at Dec 7 20:00 UTC";
  if (/prize/i.test(m.name)) return "Hackathon winners announcement, Dec 15";
  if (/submit/i.test(m.name)) return "CapMarkets first filing (Dec 6) vs the Dec 5 21:00 UTC window in the question";
  const asset = /BTC/.test(m.name) ? "BTC/USD" : /SOL/.test(m.name) ? "SOL/USD" : "ETH/USD";
  const end = m.endUtc ? m.endUtc.replace("T", " ").replace(":00Z", " UTC").replace(":59Z", " UTC") : "";
  return `CoinGecko ${asset} at ${end}`;
};
const entries = markets.map((m) => {
  const extra = m.kind === "vault" ? `, kind: "vault", committers: ${m.committers || 3}` : `, kind: "binary"`;
  return `  { name: ${JSON.stringify(m.name)}, pda: ${JSON.stringify(m.marketPda)}, source: ${JSON.stringify(sourceFor(m))}${extra} },`;
}).join("\n");
const marketsBlock = `const MARKETS = [\n${entries}\n];`;
html = html.replace(/const MARKETS = \[[\s\S]*?\];/, marketsBlock);

let agents = [];
try { agents = JSON.parse(fs.readFileSync(path.join(L.APP, "arena-state.json"), "utf8")).agents || []; } catch (_) {}
const agentEntries = agents.map((a) => `  { name: ${JSON.stringify(a.name)}, pubkey: ${JSON.stringify(a.pubkey)} },`).join("\n");
const agentsBlock = `const ARENA_AGENTS = [\n${agentEntries}\n];`;
html = html.replace(/const ARENA_AGENTS = \[[\s\S]*?\];/, agentsBlock);

fs.writeFileSync(htmlPath, html);
console.log("frontend filled:", markets.length, "markets,", agents.length, "arena agents");
