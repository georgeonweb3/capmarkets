/**
 * claim-wave1.cjs — claims due to CapMarkets' own wallets on the four
 * wave-1 markets after resolution. For each wallet x market:
 *   - trader claim: claimWinnings when the wallet holds winning tokens
 *     (winningSide 0 = YES, 1 = NO; raw value logged, payout verified
 *     by USDC delta)
 *   - LP exit (creator): withdrawLiquidity(all shares) then
 *     claimWinnings, when an LP position exists
 * Skips unresolved markets. Records every tx and delta to
 * evidence/claims-wave1-<date>.json. Devnet only, mock USDC.
 * Usage: node app/claim-wave1.cjs
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection, Keypair, PublicKey, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { getAssociatedTokenAddress } = require("@solana/spl-token");

const RPC = process.env.CAP_RPC || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WALLETS = [
  { label: "spike-creator", file: "spike-keypair.json" },
  { label: "agent", file: "agent-keypair.json" },
  { label: "tilt", file: "tilt-keypair.json" },
  { label: "arena-momentum", file: "arena-momentum-keypair.json" },
  { label: "arena-contrarian", file: "arena-contrarian-keypair.json" },
  { label: "arena-value", file: "arena-value-keypair.json" },
  { label: "arena-tilt2", file: "arena-tilt2-keypair.json" },
];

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

async function tokenBal(connection, owner, mint) {
  const ata = await getAssociatedTokenAddress(mint, owner);
  try { return Number((await connection.getTokenAccountBalance(ata)).value.amount); } catch (_) { return 0; }
}

function loadKp(file) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"))));
}

async function main() {
  const { markets } = JSON.parse(fs.readFileSync(path.join(__dirname, "markets.json"), "utf8"));
  const wave1 = markets.slice(0, 4);
  const connection = new Connection(RPC, "confirmed");
  patchConfirm(connection);
  const health = await connection.getHealth().catch((e) => "ERR " + e.message);
  console.log("RPC", RPC, "health:", health);

  const report = { when: new Date().toISOString(), rpc: RPC, markets: [] };

  for (const m of wave1) {
    const marketPda = new PublicKey(m.marketPda);
    const readerKp = loadKp("spike-keypair.json");
    const reader = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(readerKp), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);
    const acct = await reader.fetchMarket(marketPda);
    const mrep = {
      name: m.name, marketPda: m.marketPda, endUtc: m.endUtc,
      resolved: acct.resolved, winningSideRaw: acct.winningSide,
      winningSide: acct.resolved ? (acct.winningSide === 0 ? "yes" : acct.winningSide === 1 ? "no" : "unknown-" + acct.winningSide) : null,
      wallets: [],
    };
    console.log(`\n== ${m.name} ${m.marketPda} resolved=${acct.resolved} winningSideRaw=${acct.winningSide}`);
    if (!acct.resolved) { mrep.note = "unresolved, claims skipped"; report.markets.push(mrep); continue; }

    const winMint = acct.winningSide === 0 ? acct.yesMint : acct.noMint;
    for (const w of WALLETS) {
      const kp = loadKp(w.file);
      const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(kp), { commitment: "confirmed" }), PROGRAM_ID, USDC_MINT);
      const wrep = { label: w.label, pubkey: kp.publicKey.toBase58(), actions: [] };
      const sol = await connection.getBalance(kp.publicKey).catch(() => 0);
      wrep.solBefore = sol / LAMPORTS_PER_SOL;
      const usdc0 = await tokenBal(connection, kp.publicKey, USDC_MINT);
      const yes0 = await tokenBal(connection, kp.publicKey, acct.yesMint);
      const no0 = await tokenBal(connection, kp.publicKey, acct.noMint);
      wrep.before = { usdcMicro: usdc0, yesMicro: yes0, noMicro: no0 };
      console.log(`-- ${w.label} ${wrep.pubkey} SOL=${wrep.solBefore} USDC=${usdc0 / 1e6} YES=${yes0 / 1e6} NO=${no0 / 1e6}`);

      // LP exit first (withdraw mints YES+NO, then claim pays winners).
      let lp = null;
      try { lp = await client.fetchLpPosition(marketPda, kp.publicKey); } catch (e) { wrep.actions.push({ step: "fetchLpPosition", error: String(e.message || e) }); }
      if (lp && Number(lp.shares.toString()) > 0) {
        wrep.lpShares = lp.shares.toString();
        wrep.lpCollateralDepositedMicro = lp.collateralDeposited.toString();
        try {
          const sig = await client.send.withdrawLiquidity(marketPda, lp.shares);
          wrep.actions.push({ step: "withdrawLiquidity", sig });
          console.log(`   withdrawLiquidity sig=${sig}`);
        } catch (e) {
          wrep.actions.push({ step: "withdrawLiquidity", error: String(e.message || e).slice(0, 500) });
          console.log(`   withdrawLiquidity FAILED: ${String(e.message || e).slice(0, 200)}`);
        }
      }

      const winBal = await tokenBal(connection, kp.publicKey, winMint);
      wrep.winningBalMicroBeforeClaim = winBal;
      if (winBal > 0) {
        try {
          const sig = await client.send.claimWinnings(marketPda);
          wrep.actions.push({ step: "claimWinnings", sig });
          console.log(`   claimWinnings sig=${sig}`);
        } catch (e) {
          wrep.actions.push({ step: "claimWinnings", error: String(e.message || e).slice(0, 500) });
          console.log(`   claimWinnings FAILED: ${String(e.message || e).slice(0, 200)}`);
        }
      } else {
        wrep.actions.push({ step: "claimWinnings", skipped: "no winning tokens" });
        console.log("   no winning tokens, claim skipped");
      }

      const usdc1 = await tokenBal(connection, kp.publicKey, USDC_MINT);
      wrep.after = { usdcMicro: usdc1, usdcDeltaMicro: usdc1 - usdc0, usdcDelta: (usdc1 - usdc0) / 1e6 };
      console.log(`   USDC delta: ${wrep.after.usdcDelta}`);
      mrep.wallets.push(wrep);
    }
    report.markets.push(mrep);
  }

  const out = path.join(__dirname, "..", "evidence", `claims-wave1-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(report, null, 2)); fs.renameSync(tmp, out);
  console.log("\nevidence:", out);
}

main().catch((e) => { console.error("CLAIM-WAVE1 FAILED:", e); process.exit(1); });
