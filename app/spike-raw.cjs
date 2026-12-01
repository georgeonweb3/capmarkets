/**
 * CapMarkets raw pm-AMM spike — no guard, no frontend.
 * Faucet -> create market -> swap USDC->YES -> swap back -> resolve -> claim.
 * Devnet only, throwaway keypair (app/spike-keypair.json), $0, no mainnet.
 *
 * Usage: node spike-raw.cjs
 * Prints every tx signature + the market PDA/id. State is written to
 * app/spike-state.json so later spikes (CPI, agent) reuse the same market.
 */
const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");

const RPC = "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
const KEYPAIR_PATH = path.join(__dirname, "spike-keypair.json");
const STATE_PATH = path.join(__dirname, "spike-state.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { status: res.status, json, text };
}

async function main() {
  const connection = new Connection(RPC, "confirmed");

  // Throwaway devnet keypair (never a real wallet).
  let keypair;
  if (fs.existsSync(KEYPAIR_PATH)) {
    keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, "utf8"))));
    console.log("loaded keypair:", keypair.publicKey.toBase58());
  } else {
    keypair = Keypair.generate();
    fs.writeFileSync(KEYPAIR_PATH, JSON.stringify(Array.from(keypair.secretKey)));
    console.log("generated keypair:", keypair.publicKey.toBase58());
  }

  // Fund: pm-AMM faucet gives 1,000 mUSDC (+ SOL drip when low).
  console.log("faucet...");
  const f = await postJson(FAUCET, { wallet: keypair.publicKey.toBase58() });
  console.log("faucet status:", f.status, JSON.stringify(f.json || f.text).slice(0, 300));
  if (f.status === 429) {
    console.log("faucet rate-limited (1 claim/wallet/hour); continuing if mUSDC balance suffices.");
  }
  await sleep(3000);

  const sol = await connection.getBalance(keypair.publicKey);
  console.log("SOL balance (lamports):", sol);
  if (sol < 50_000_000) {
    console.log("NO SOL — cannot pay fees. Get devnet SOL first:");
    console.log("  (1) https://faucet.solana.com via a browser (captcha),");
    console.log("  (2) retry the pm-AMM faucet later (its SOL reserve is empty now),");
    console.log("  (3) ask the organiser (@mathis_btc on Telegram).");
    console.log("mUSDC is already in the wallet; re-run once SOL lands.");
    process.exit(3);
  }

  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  // Create a short binary market: "Will SOL close above $200 by Dec 5?" — 15 min
  // duration so resolve + claim can also prove out in the same session.
  const name = "SPIKE: SOL > $200 by Dec 5?";
  console.log("createMarket...");
  const created = await client.send.createMarket({
    name,
    durationSecs: 900,
    initialPriceBps: 5000,
    depositUsdc: 50,
  });
  console.log("market created:", JSON.stringify(created));
  const marketPda = new PublicKey(created.marketPda);

  // Buy 5 YES (raw micro units: 5_000_000 = 5 mUSDC).
  console.log("swap USDC->YES 5...");
  const sigBuy = await client.send.swap(marketPda, "usdcToYes", 5_000_000, 1);
  console.log("buy sig:", sigBuy);

  // Sell 2 YES back to USDC.
  console.log("swap YES->USDC 2...");
  const sigSell = await client.send.swap(marketPda, "yesToUsdc", 2_000_000, 1);
  console.log("sell sig:", sigSell);

  const market = await client.fetchMarket(marketPda);
  console.log("market state after trades:", JSON.stringify(market).slice(0, 600));

  // Resolve YES (creator is the authority; market must be past endTs, so
  // this step is expected to fail until the 1h duration elapses — record it).
  console.log("resolveMarket YES (expected to fail before endTs)...");
  try {
    const sigResolve = await client.send.resolveMarket(marketPda, "yes");
    console.log("resolve sig:", sigResolve);
    const sigClaim = await client.send.claimWinnings(marketPda);
    console.log("claim sig:", sigClaim);
  } catch (e) {
    console.log("resolve/claim not yet possible:", String(e.message || e).slice(0, 300));
  }

  const state = {
    wallet: keypair.publicKey.toBase58(),
    marketId: created.marketId,
    marketPda: created.marketPda,
    buySig: sigBuy,
    sellSig: sigSell,
    name,
  };
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  console.log("state written to", STATE_PATH);
  console.log("RAW SPIKE DONE");
}

main().catch((e) => {
  console.error("SPIKE FAILED:", e);
  process.exit(1);
});
