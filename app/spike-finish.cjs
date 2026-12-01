/**
 * spike-finish.cjs — completes the raw pm-AMM spike after spike-raw.cjs
 * died on a 30s WS confirmation timeout (the createMarket tx landed).
 *
 * Patches Connection.confirmTransaction to HTTP polling (WS is broken
 * through this VM's proxy), reuses the spike market if it still has
 * >300s of life, else creates a fresh 1h market. Then: raw swap
 * USDC->YES 5, swap YES->USDC 2, writes app/spike-state.json.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey, Transaction, ComputeBudgetProgram } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");

const RPC = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const STATE_PATH = path.join(__dirname, "spike-state.json");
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

async function sendIx(connection, ix, keypair, label) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })).add(ix);
  const sig = await connection.sendTransaction(tx, [keypair]);
  const r = await connection.confirmTransaction(sig);
  if (r.value.err) throw new Error(label + " failed: " + JSON.stringify(r.value.err));
  console.log(label, "sig:", sig);
  return sig;
}

async function main() {
  const connection = new Connection(RPC, "confirmed");
  patchConfirm(connection);
  const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(__dirname, "spike-keypair.json"), "utf8"))));
  console.log("wallet:", keypair.publicKey.toBase58());
  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  // Reuse the spike market if it has >300s left.
  let marketPda = null, marketId = null, createSig = "3a9GpuQR4YvHtViNRp6yVce4CwFsFt1eCa6zqCGoJihHocyivNVmTP5Tc7eQCjQ1fC5P8tDmczVoHxvEBGmNVrQ3";
  const markets = await client.fetchAllMarkets();
  const mine = markets.filter((m) => m.account.authority && m.account.authority.equals(keypair.publicKey));
  const now = Math.floor(Date.now() / 1000);
  for (const m of mine) {
    const endTs = Number(m.account.endTs);
    console.log("existing market", m.publicKey.toBase58(), "endTs", endTs, "secs left", endTs - now, "resolved", m.account.resolved);
    if (!m.account.resolved && endTs - now > 300) { marketPda = m.publicKey; marketId = String(m.account.marketId); }
  }
  if (!marketPda) {
    console.log("creating fresh 1h market...");
    const created = await client.send.createMarket({
      name: "SPIKE: SOL > $200 by Dec 5?",
      durationSecs: 3600,
      initialPriceBps: 5000,
      depositUsdc: 50,
    });
    marketPda = new PublicKey(created.marketPda);
    marketId = String(created.marketId);
    createSig = created.signature;
    console.log("market created:", marketPda.toBase58(), "sig:", createSig);
  } else {
    console.log("reusing market:", marketPda.toBase58());
  }

  // Raw swaps via SDK send (creates user/DAO ATAs; confirm is HTTP-patched).
  const buySig = await client.send.swap(marketPda, "usdcToYes", 5_000_000, 1);
  console.log("swap USDC->YES 5 sig:", buySig);
  const sellSig = await client.send.swap(marketPda, "yesToUsdc", 2_000_000, 1);
  console.log("swap YES->USDC 2 sig:", sellSig);

  const market = await client.fetchMarket(marketPda);
  console.log("market state:", JSON.stringify({ endTs: String(market.endTs), resolved: market.resolved, authority: market.authority.toBase58() }));

  const state = { wallet: keypair.publicKey.toBase58(), marketId, marketPda: marketPda.toBase58(), createSig, buySig, sellSig, name: "SPIKE: SOL > $200 by Dec 5?" };
  const tmp = STATE_PATH + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_PATH);
  console.log("state written:", STATE_PATH);
  console.log("RAW SPIKE DONE");
}

main().catch((e) => { console.error("SPIKE-FINISH FAILED:", e); process.exit(1); });
