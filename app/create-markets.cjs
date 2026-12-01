/**
 * create-markets.cjs — creates the live CapMarkets demo markets on devnet.
 * Short, verifiable, public-outcome questions resolving Dec 4-5, seeded
 * at 50% (where the pm-AMM's uniform-LVR design beats a constant-product
 * pool hardest). Resolution: creator (spike wallet) resolves against the
 * public price source named in each market; resolution tx is public.
 * Writes app/markets.json (atomic).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");

const RPC = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function patchConfirm(connection) {
  connection.confirmTransaction = async (strategy) => {
    const sig = typeof strategy === "string" ? strategy : strategy.signature;
    for (let i = 0; i < 120; i++) {
      const st = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
      const s = st.value[0];
      if (s) {
        if (s.err) return { context: { slot: s.slot || 0 }, value: { err: s.err } };
        if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")
          return { context: { slot: s.slot || 0 }, value: { err: null } };
      }
      await sleep(3000);
    }
    throw new Error("confirm timeout " + sig);
  };
}

const MARKETS = [
  { name: "Will BTC close above $100,000 on Dec 4?", endUtc: "2026-12-04T23:59:00Z", seedUsdc: 200, source: "CoinGecko BTC/USD daily close Dec 4 UTC" },
  { name: "Will SOL close above $200 on Dec 5?", endUtc: "2026-12-05T20:00:00Z", seedUsdc: 200, source: "CoinGecko SOL/USD price at Dec 5 20:00 UTC" },
  { name: "Will ETH close above $4,000 on Dec 5?", endUtc: "2026-12-05T20:00:00Z", seedUsdc: 200, source: "CoinGecko ETH/USD price at Dec 5 20:00 UTC" },
  { name: "Will CapMarkets submit before the Dec 5 deadline?", endUtc: "2026-12-05T21:00:00Z", seedUsdc: 100, source: "hackathons.solana.com submission timestamp" },
];

async function main() {
  const connection = new Connection(RPC, "confirmed");
  patchConfirm(connection);
  const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(__dirname, "spike-keypair.json"), "utf8"))));
  const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);
  const now = Math.floor(Date.now() / 1000);
  const out = [];
  for (const m of MARKETS) {
    const durationSecs = Math.floor(new Date(m.endUtc).getTime() / 1000) - now;
    console.log(`createMarket "${m.name}" duration ${durationSecs}s seed ${m.seedUsdc}...`);
    const created = await client.send.createMarket({
      name: m.name,
      durationSecs,
      initialPriceBps: 5000,
      depositUsdc: m.seedUsdc,
    });
    console.log("  ->", created.marketPda, "sig:", created.signature);
    out.push({ ...m, marketId: String(created.marketId), marketPda: created.marketPda, createSig: created.signature, creator: keypair.publicKey.toBase58() });
  }
  const statePath = path.join(__dirname, "markets.json");
  const tmp = statePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ createdAt: new Date().toISOString(), markets: out }, null, 2));
  fs.renameSync(tmp, statePath);
  console.log("markets written:", statePath);
}

main().catch((e) => { console.error("CREATE-MARKETS FAILED:", e); process.exit(1); });
