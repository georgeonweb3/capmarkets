/**
 * faucet-topup.cjs — claim pm-AMM devnet faucet (1,000 mUSDC + SOL drip)
 * for every CapMarkets wallet. Resilient: balance reads are advisory,
 * faucet POSTs retry; never fatal on a single wallet.
 */
"use strict";
const { Connection } = require("@solana/web3.js");
const L = require("./lib.cjs");

const FILES = ["spike-keypair.json", "agent-keypair.json", "tilt-keypair.json",
  "arena-momentum-keypair.json", "arena-contrarian-keypair.json", "arena-value-keypair.json", "arena-tilt2-keypair.json"];

async function tryBalance(connection, kp) {
  try {
    const usdc = await L.tokenBalance(connection, kp.publicKey, L.COLLATERAL_MINT);
    const sol = await connection.getBalance(kp.publicKey);
    return { usdc, sol };
  } catch (_) { return null; }
}

async function main() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  for (const f of FILES) {
    const kp = L.loadOrCreateKeypair(f);
    const bal = await tryBalance(connection, kp);
    console.log(f, kp.publicKey.toBase58().slice(0, 8), bal ? `mUSDC ${bal.usdc / 1e6} SOL ${(bal.sol / 1e9).toFixed(3)}` : "balance read failed");
    if (bal && bal.usdc >= 500_000_000 && bal.sol >= 0.2e9) { console.log("  funded, skip"); continue; }
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const r = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ wallet: kp.publicKey.toBase58() }),
        });
        console.log("  faucet", r.status, (await r.text()).slice(0, 160));
        break;
      } catch (e) {
        console.log("  faucet attempt", attempt, "failed:", e.message);
        await L.sleep(4000);
      }
    }
    await L.sleep(2000);
  }
  console.log("FAUCET TOPUP DONE");
}
main().catch((e) => { console.error("FAUCET FAILED:", e); process.exit(1); });
