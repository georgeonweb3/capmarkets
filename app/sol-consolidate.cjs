/**
 * sol-consolidate.cjs — move surplus devnet SOL from agent/tilt wallets
 * to spike (guard upgrade buffer rent + arena fee top-ups). Keeps
 * 0.05 SOL in each source wallet. Also retries airdrops to spike.
 */
"use strict";
const { Connection, SystemProgram, Transaction, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const L = require("./lib.cjs");

async function main() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  const spike = L.loadKeypair("spike-keypair.json");
  const sources = ["agent-keypair.json", "tilt-keypair.json",
    "arena-momentum-keypair.json", "arena-contrarian-keypair.json", "arena-value-keypair.json", "arena-tilt2-keypair.json"];
  for (const f of sources) {
    const kp = L.loadOrCreateKeypair(f);
    const bal = await connection.getBalance(kp.publicKey);
    console.log(f, (bal / LAMPORTS_PER_SOL).toFixed(4), "SOL");
    const keep = 0.05 * LAMPORTS_PER_SOL;
    if (bal > keep + 5000) {
      const tx = new Transaction().add(SystemProgram.transfer({
        fromPubkey: kp.publicKey, toPubkey: spike.publicKey, lamports: bal - keep,
      }));
      const r = await L.send(connection, tx, [kp]);
      console.log("  -> spike", ((bal - keep) / LAMPORTS_PER_SOL).toFixed(4), r.ok ? r.sig.slice(0, 8) : JSON.stringify(r.err));
    }
  }
  let spikeBal = await connection.getBalance(spike.publicKey);
  console.log("spike SOL:", (spikeBal / LAMPORTS_PER_SOL).toFixed(4));
  // Public RPC faucet is closed on devnet (returns rate-limit style
  // errors); keep only two quick attempts as a cheap fallback.
  for (let i = 0; i < 2 && spikeBal < 2.2 * LAMPORTS_PER_SOL; i++) {
    try {
      const sig = await connection.requestAirdrop(spike.publicKey, LAMPORTS_PER_SOL);
      await connection.confirmTransaction(sig, "confirmed");
      console.log("airdrop 1 SOL landed", sig.slice(0, 8));
    } catch (e) {
      console.log("airdrop attempt", i + 1, "failed:", String(e).slice(0, 120));
      await L.sleep(20000);
    }
    spikeBal = await connection.getBalance(spike.publicKey);
    console.log("spike SOL:", (spikeBal / LAMPORTS_PER_SOL).toFixed(4));
  }
  console.log("SOL CONSOLIDATE DONE", (spikeBal / LAMPORTS_PER_SOL).toFixed(4));
}
main().catch((e) => { console.error("SOL CONSOLIDATE FAILED:", e); process.exit(1); });
