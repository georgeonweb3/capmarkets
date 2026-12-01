/**
 * resolve-claim.cjs — resolves the spike market YES (creator authority)
 * and claims winnings, proving the full pm-AMM lifecycle on devnet.
 * Usage: node resolve-claim.cjs [marketPda] [yes|no]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { getAssociatedTokenAddress } = require("@solana/spl-token");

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

async function usdcBal(connection, owner) {
  const ata = await getAssociatedTokenAddress(USDC_MINT, owner);
  try { return Number((await connection.getTokenAccountBalance(ata)).value.amount); } catch (_) { return 0; }
}

async function main() {
  const state = JSON.parse(fs.readFileSync(path.join(__dirname, "spike-state.json"), "utf8"));
  const marketPda = new PublicKey(process.argv[2] || state.marketPda);
  const side = process.argv[3] || "yes";
  const connection = new Connection(RPC, "confirmed");
  patchConfirm(connection);
  const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(__dirname, "spike-keypair.json"), "utf8"))));
  const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);

  const before = await client.fetchMarket(marketPda);
  console.log("market:", marketPda.toBase58(), "endTs:", String(before.endTs), "now:", Math.floor(Date.now() / 1000), "resolved:", before.resolved);
  const balBefore = await usdcBal(connection, keypair.publicKey);
  console.log("mUSDC before:", balBefore / 1e6);

  let resolveSig = null;
  if (!before.resolved) {
    resolveSig = await client.send.resolveMarket(marketPda, side);
    console.log("resolve sig:", resolveSig);
  } else {
    console.log("already resolved");
  }
  const claimSig = await client.send.claimWinnings(marketPda);
  console.log("claim sig:", claimSig);
  const balAfter = await usdcBal(connection, keypair.publicKey);
  console.log("mUSDC after:", balAfter / 1e6, "delta:", (balAfter - balBefore) / 1e6);

  const evidence = { when: new Date().toISOString(), market: marketPda.toBase58(), side, resolveSig, claimSig, usdcBefore: balBefore, usdcAfter: balAfter };
  const out = path.join(__dirname, "..", "evidence", `resolve-claim-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(evidence, null, 2)); fs.renameSync(tmp, out);
  console.log("evidence:", out);
}

main().catch((e) => { console.error("RESOLVE-CLAIM FAILED:", e); process.exit(1); });
