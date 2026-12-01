/**
 * guarded-trade.cjs — the CapMarkets CPI proof (Dec 1, live on devnet).
 *
 * 1. init_trader_cap on the guard program (cap 10 USDC/day), if not set.
 * 2. Build a pm-AMM swap with the SDK (UsdcToYes, 1 USDC in).
 * 3. Send it THROUGH the guard's `trade` instruction (swap ix data +
 *    swap accounts as remaining accounts). The guard parses the swap
 *    data, checks the discriminator/direction/amount, checks the cap,
 *    CPIs into the pm-AMM, then records the spend.
 * 4. Read back TraderCap and print spent/cap.
 * 5. Try a second trade of 20 USDC — over the 10 USDC cap — sent with
 *    skipPreflight so the refusal lands ON-CHAIN as a failed tx with
 *    CapExceeded (6000) in its logs. That failed tx is the receipt.
 *
 * Needs: guard program deployed to devnet, a market in spike-state.json,
 * devnet SOL in the spike wallet. Run AFTER spike-raw.cjs succeeds.
 *
 * Confirmation uses HTTP polling (getSignatureStatuses): WebSocket
 * subscriptions are unreliable through this VM's egress proxy.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
  SystemProgram,
  ComputeBudgetProgram,
} = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");

const APP = __dirname;
const ROOT = path.resolve(APP, "..");
const RPC = "https://api.devnet.solana.com";
const COLLATERAL_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const CAP_SEED = Buffer.from("cap");
const TRADE_DISC = Buffer.from([178, 144, 26, 216, 241, 187, 206, 130]);
const INIT_CAP_DISC = Buffer.from([128, 251, 27, 230, 10, 155, 68, 241]);
const CAP_MICRO = 10_000_000; // 10 USDC/day

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function confirmHttp(connection, sig, label) {
  for (let i = 0; i < 90; i++) {
    const st = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const s = st.value[0];
    if (s) {
      if (s.err) return { ok: false, err: s.err };
      if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") return { ok: true };
    }
    await sleep(3000);
  }
  throw new Error(`confirm timeout: ${label} ${sig}`);
}

async function sendAndConfirm(connection, tx, signers, label, opts = {}) {
  const sig = await connection.sendTransaction(tx, signers, { skipPreflight: !!opts.skipPreflight });
  const r = await confirmHttp(connection, sig, label);
  return { sig, ...r };
}

function programId() {
  const toml = fs.readFileSync(path.join(ROOT, "Anchor.toml"), "utf8");
  const m = toml.match(/capmarkets\s*=\s*"([^"]+)"/);
  if (!m) throw new Error("program id not found in Anchor.toml");
  return new PublicKey(m[1]);
}

function u64le(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

function capPda(programId_, trader) {
  return PublicKey.findProgramAddressSync([CAP_SEED, trader.toBuffer()], programId_);
}

function decodeTraderCap(data) {
  return {
    owner: new PublicKey(data.subarray(8, 40)).toBase58(),
    dailyCapMicro: Number(data.readBigUInt64LE(40)),
    spentTodayMicro: Number(data.readBigUInt64LE(48)),
    day: Number(data.readBigInt64LE(56)),
    trades: Number(data.readBigUInt64LE(64)),
  };
}

async function main() {
  const programId_ = programId();
  console.log("guard program:", programId_.toBase58());
  const connection = new Connection(RPC, "confirmed");
  const keypair = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(path.join(APP, "spike-keypair.json"), "utf8")))
  );
  const trader = keypair.publicKey;
  console.log("trader:", trader.toBase58());

  const state = JSON.parse(fs.readFileSync(path.join(APP, "spike-state.json"), "utf8"));
  const market = new PublicKey(state.marketPda);
  console.log("market:", market.toBase58());

  const [capPda_, bump] = capPda(programId_, trader);
  console.log("trader-cap PDA:", capPda_.toBase58(), "bump", bump);

  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PM_AMM_ID, COLLATERAL_MINT);

  const evidence = {
    when: new Date().toISOString(),
    program: programId_.toBase58(),
    trader: trader.toBase58(),
    market: market.toBase58(),
    capMicro: CAP_MICRO,
  };

  // 1. init cap if the PDA does not exist yet.
  const capInfo = await connection.getAccountInfo(capPda_);
  if (!capInfo) {
    console.log("init_trader_cap (10 USDC/day)...");
    const data = Buffer.concat([INIT_CAP_DISC, u64le(CAP_MICRO)]);
    const ix = new TransactionInstruction({
      programId: programId_,
      keys: [
        { pubkey: trader, isSigner: true, isWritable: true },
        { pubkey: capPda_, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });
    const r = await sendAndConfirm(connection, new Transaction().add(ix), [keypair], "init_cap");
    if (!r.ok) throw new Error("init_cap failed: " + JSON.stringify(r.err));
    console.log("init_trader_cap sig:", r.sig);
    evidence.initCapSig = r.sig;
  } else {
    console.log("cap already set:", decodeTraderCap(capInfo.data));
  }

  async function guardedTrade(amountMicro, label, skipPreflight) {
    const swapIx = await client.ix.swap({
      signer: trader,
      market,
      direction: "usdcToYes",
      amountIn: amountMicro,
      minOutput: 0,
    });
    const swapData = Buffer.from(swapIx.data);
    if (swapData.length !== 25) throw new Error(`swap ix data len ${swapData.length}, expected 25`);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(swapData.length);
    const tradeData = Buffer.concat([TRADE_DISC, u64le(amountMicro), len, swapData]);
    const tradeIx = new TransactionInstruction({
      programId: programId_,
      keys: [
        { pubkey: trader, isSigner: true, isWritable: true },
        { pubkey: capPda_, isSigner: false, isWritable: true },
        ...swapIx.keys,
        // invoke() needs the CPI target program account present (see
        // test-devnet.cjs; matters when trader != market creator).
        ...(swapIx.keys.some((k) => k.pubkey.equals(PM_AMM_ID)) ? [] : [{ pubkey: PM_AMM_ID, isSigner: false, isWritable: false }]),
      ],
      data: tradeData,
    });
    const tx = new Transaction()
      .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }))
      .add(tradeIx);
    console.log(`${label}: sending guarded trade (${amountMicro / 1e6} USDC -> YES)...`);
    return sendAndConfirm(connection, tx, [keypair], label, { skipPreflight });
  }

  // 2. Under-cap trade: 1 USDC against a 10 USDC cap.
  const r1 = await guardedTrade(1_000_000, "under-cap", false);
  if (!r1.ok) throw new Error("under-cap trade failed: " + JSON.stringify(r1.err));
  console.log("guarded trade sig:", r1.sig);
  evidence.guardedTradeSig = r1.sig;

  const after = await connection.getAccountInfo(capPda_);
  const cap = decodeTraderCap(after.data);
  console.log("TraderCap after trade:", cap);
  evidence.capAfterTrade = cap;

  // 3. Over-cap attempt: 20 USDC (cap 10, spent 1). skipPreflight so the
  // refusal is recorded on-chain as a failed transaction.
  const r2 = await guardedTrade(20_000_000, "over-cap", true);
  console.log("over-cap result:", r2.ok ? "LANDED (BAD)" : "REFUSED on-chain", "sig:", r2.sig, r2.ok ? "" : JSON.stringify(r2.err));
  evidence.overCapSig = r2.sig;
  evidence.overCapRefused = !r2.ok;
  if (!r2.ok) {
    const txInfo = await connection.getTransaction(r2.sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    const logs = (txInfo && txInfo.meta && txInfo.meta.logMessages) || [];
    evidence.overCapLogs = logs.filter((l) => /CapExceeded|cap|Error|error/i.test(l)).slice(0, 12);
    console.log("refusal logs:", evidence.overCapLogs.join(" | ").slice(0, 600));
  }

  const finalCap = decodeTraderCap((await connection.getAccountInfo(capPda_)).data);
  console.log("TraderCap final:", finalCap);
  evidence.capFinal = finalCap;
  evidence.overCapMovedFunds = finalCap.spentTodayMicro !== cap.spentTodayMicro;

  fs.mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
  const out = path.join(ROOT, "evidence", `guarded-trade-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(evidence, null, 2));
  fs.renameSync(tmp, out);
  console.log("evidence:", out);
  console.log(r2.ok ? "CPI PROOF FAILED: over-cap trade landed" : "CPI PROOF OK: under-cap landed, over-cap refused on-chain");
  if (r2.ok) process.exit(1);
}

main().catch((e) => {
  console.error("GUARDED TRADE FAILED:", e);
  process.exit(1);
});
