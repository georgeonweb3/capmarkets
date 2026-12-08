/**
 * traction.cjs — CapMarkets traction numbers read from devnet chain state.
 * Per market: transactions touching the market PDA, unique signers,
 * guarded volume (parsed from guard trade instructions), pm-AMM fees (2%).
 * Writes evidence/traction-<date>.json. These are the numbers the README
 * and submission quote; judges can re-derive them from the PDAs.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection, PublicKey } = require("@solana/web3.js");

const APP = __dirname;
const ROOT = path.resolve(APP, "..");
const RPC = "https://api.devnet.solana.com";
const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const SWAP_DISC = Buffer.from([248, 198, 158, 145, 225, 117, 135, 200]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Retry a single RPC read through gateway flickers / 429s. */
async function withRetry(fn, label) {
  let lastErr;
  for (let attempt = 1; attempt <= 12; attempt++) {
    try { return await fn(); }
    catch (e) {
      lastErr = e;
      console.log(`rpc retry ${label} attempt ${attempt}: ${String(e.message || e).slice(0, 100)}`);
      await sleep(Math.min(3000 * attempt, 20000));
    }
  }
  throw lastErr;
}

function guardId() {
  const toml = fs.readFileSync(path.join(ROOT, "Anchor.toml"), "utf8");
  return new PublicKey(toml.match(/capmarkets\s*=\s*"([^"]+)"/)[1]);
}

async function main() {
  const connection = process.env.CAP_RELAY === "1"
    ? require("./relay/mailbox.cjs").makeRelayConnection("confirmed")
    : new Connection(RPC, "confirmed");
  const GUARD_ID = guardId();
  const { markets } = JSON.parse(fs.readFileSync(path.join(APP, "markets.json"), "utf8"));

  const perMarket = [];
  const allTraders = new Set();
  let totalVolumeMicro = 0, totalGuardedTrades = 0, totalRefusals = 0;
  let totalBuys = 0, totalSells = 0, totalTokenSwaps = 0;

  // Guard-wide: parse every guard trade instruction.
  const guardSigs = await withRetry(() => connection.getSignaturesForAddress(GUARD_ID, { limit: 500 }), "guardSigs");
  console.log(`guard sigs: ${guardSigs.length}`);
  const guardTrades = [];
  let txIdx = 0;
  for (const s of guardSigs) {
    txIdx++;
    const tx = await withRetry(() => connection.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 }), `tx ${txIdx}/${guardSigs.length}`);
    await sleep(250);
    if (!tx) continue;
    const keys = tx.transaction.message.staticAccountKeys;
    const payer = keys[0].toBase58();
    for (const ix of tx.transaction.message.compiledInstructions) {
      if (!keys[ix.programIdIndex].equals(GUARD_ID)) continue;
      const data = Buffer.from(ix.data);
      if (data.length < 45) continue; // init_cap has no swap payload
      const amount = Number(data.readBigUInt64LE(8));
      // Embedded pm-AMM swap: [20..28] disc, [28] direction, [29..37] amount_in, [37..45] min_output.
      // USDC-leg volume (the leg the 2% pm-AMM fee applies to):
      // buys (0,1): amount_in USDC. sells (2,3): min_output USDC floor (actual >= floor).
      // token swaps (4,5): no USDC leg, fee-free.
      const direction = data[28];
      const minOutput = Number(data.readBigUInt64LE(37));
      const usdcLeg = direction <= 1 ? amount : direction <= 3 ? minOutput : 0;
      // market = remaining account index 1 of the swap (signer, market, ...)
      const marketKey = keys[ix.accountKeyIndexes[3]]; // [trader, capPda, signer, market, ...]
      guardTrades.push({ sig: s.signature, payer, amount, direction, usdcLeg, market: marketKey ? marketKey.toBase58() : null, ok: !s.err });
      if (!s.err) { totalVolumeMicro += usdcLeg; totalGuardedTrades++; allTraders.add(payer); if (direction <= 1) totalBuys++; else if (direction <= 3) totalSells++; else totalTokenSwaps++; }
      else totalRefusals++;
    }
  }

  for (const m of markets) {
    const sigs = await withRetry(() => connection.getSignaturesForAddress(new PublicKey(m.marketPda), { limit: 500 }), `marketSigs ${m.name}`);
    const ok = sigs.filter((s) => !s.err);
    const mine = guardTrades.filter((t) => t.market === m.marketPda);
    perMarket.push({
      name: m.name,
      marketPda: m.marketPda,
      transactions: ok.length,
      guardedTrades: mine.filter((t) => t.ok).length,
      refusals: mine.filter((t) => !t.ok).length,
      guardedVolumeMicro: mine.filter((t) => t.ok).reduce((a, t) => a + t.usdcLeg, 0),
      traders: [...new Set(mine.filter((t) => t.ok).map((t) => t.payer))].length,
    });
  }

  const traction = {
    when: new Date().toISOString(),
    cluster: "devnet",
    guard: GUARD_ID.toBase58(),
    totals: {
      traders: allTraders.size,
      guardedTrades: totalGuardedTrades,
      buys: totalBuys,
      sells: totalSells,
      tokenSwaps: totalTokenSwaps,
      refusals: totalRefusals,
      guardedVolumeMicro: totalVolumeMicro,
      guardedVolumeUsdc: totalVolumeMicro / 1e6,
      pmAmmFeesUsdc: (totalVolumeMicro / 1e6) * 0.02,
      volumeNote: "USDC-leg volume: buys at amount_in, sells at min_output floor (actual proceeds >= floor), token swaps excluded (fee-free). Fees = 2% of USDC legs, a floor estimate.",
    },
    perMarket,
  };
  const out = path.join(ROOT, "evidence", `traction-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(traction, null, 2)); fs.renameSync(tmp, out);
  console.log(JSON.stringify(traction, null, 2));
  console.log("evidence:", out);
}

main().catch((e) => { console.error("TRACTION FAILED:", e); process.exit(1); });
