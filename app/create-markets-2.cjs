/**
 * create-markets-2.cjs — second wave of CapMarkets markets for the
 * Dec 6-8 window (official close Tue Dec 8, 4:00pm ET). Same pattern:
 * short, verifiable, seeded at 50% except the meta market seeded at
 * 20% YES (custom-seed primitive, honest odds). Appends to markets.json.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection } = require("@solana/web3.js");
const L = require("./lib.cjs");

const MARKETS = [
  { name: "Will BTC close above $100,000 on Dec 7?", endUtc: "2026-12-07T23:59:00Z", seedUsdc: 200, initialPriceBps: 5000, source: "CoinGecko BTC/USD daily close Dec 7 UTC" },
  { name: "Will SOL close above $200 on Dec 7?", endUtc: "2026-12-07T20:00:00Z", seedUsdc: 200, initialPriceBps: 5000, source: "CoinGecko SOL/USD price at Dec 7 20:00 UTC" },
  { name: "Will ETH close above $4,000 on Dec 7?", endUtc: "2026-12-07T20:00:00Z", seedUsdc: 200, initialPriceBps: 5000, source: "CoinGecko ETH/USD price at Dec 7 20:00 UTC" },
  { name: "Will CapMarkets win a prize in this hackathon?", endUtc: "2026-12-15T23:59:00Z", seedUsdc: 100, initialPriceBps: 2000, source: "hackathons.solana.com winners announcement (judging through Dec 15)" },
];

async function main() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  const spike = L.loadKeypair("spike-keypair.json");
  const client = L.makeClient(connection, spike);
  const now = Math.floor(Date.now() / 1000);
  const statePath = path.join(L.APP, "markets.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  for (const m of MARKETS) {
    if (state.markets.some((x) => x.name === m.name)) { console.log("exists, skip:", m.name); continue; }
    const durationSecs = Math.floor(new Date(m.endUtc).getTime() / 1000) - now;
    console.log(`createMarket "${m.name}" duration ${durationSecs}s seed ${m.seedUsdc} @ ${m.initialPriceBps}bps...`);
    const created = await client.send.createMarket({
      name: m.name, durationSecs, initialPriceBps: m.initialPriceBps, depositUsdc: m.seedUsdc,
    });
    console.log("  ->", created.marketPda, "sig:", created.signature);
    state.markets.push({ ...m, kind: "binary", marketId: String(created.marketId), marketPda: created.marketPda, createSig: created.signature, creator: spike.publicKey.toBase58() });
    L.writeJsonAtomic(statePath, state);
  }
  console.log("markets-2 written:", statePath);
}

main().catch((e) => { console.error("CREATE-MARKETS-2 FAILED:", e); process.exit(1); });
