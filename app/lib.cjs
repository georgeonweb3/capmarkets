/**
 * lib.cjs — shared helpers for CapMarkets app scripts (arena, vault,
 * markets-2). Guard v2 aware: buys credit spend, sells credit back
 * min_output, YES<->NO swaps pass through with no spend change.
 * Devnet only. Never prints keypair secrets.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
  SystemProgram, ComputeBudgetProgram, LAMPORTS_PER_SOL,
} = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient, PROTOCOL_DAO } = require("@pm-amm/sdk");
const math = require("@pm-amm/sdk/math");
const { getAssociatedTokenAddress, createAssociatedTokenAccountInstruction, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } = require("@solana/spl-token");

const APP = __dirname;
const ROOT = path.resolve(APP, "..");
const RPC = "https://api.devnet.solana.com";
const COLLATERAL_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const CAP_SEED = Buffer.from("cap");
const TRADE_DISC = Buffer.from([178, 144, 26, 216, 241, 187, 206, 130]);
const INIT_CAP_DISC = Buffer.from([128, 251, 27, 230, 10, 155, 68, 241]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Direct devnet connection, or the mailbox relay when CAP_RELAY=1
 * (shell egress down; see app/relay/). Same scripts either way. */
function makeConnection(commitment = "confirmed") {
  if (process.env.CAP_RELAY === "1") return require("./relay/mailbox.cjs").makeRelayConnection(commitment);
  return new Connection(RPC, commitment);
}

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

async function send(connection, tx, signers, skipPreflight = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const sig = await connection.sendTransaction(tx, signers, { skipPreflight });
    try {
      const r = await connection.confirmTransaction(sig);
      return { sig, ok: !r.value.err, err: r.value.err };
    } catch (e) {
      const st = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
      const s = st.value[0];
      if (s && !s.err) return { sig, ok: true, err: null };
      if (s && s.err) return { sig, ok: false, err: s.err };
      console.log(`  tx ${sig.slice(0, 8)} not landed, resending (attempt ${attempt + 2})`);
    }
  }
  throw new Error("send failed after 3 attempts");
}

function u64le(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
function customCode(err) { try { return err.InstructionError[1].Custom; } catch (_) { return null; } }
function decodeCap(data) {
  return {
    dailyCapMicro: Number(data.readBigUInt64LE(40)),
    spentTodayMicro: Number(data.readBigUInt64LE(48)),
    day: Number(data.readBigInt64LE(56)),
    trades: Number(data.readBigUInt64LE(64)),
  };
}

function loadOrCreateKeypair(file) {
  const p = path.join(APP, file);
  if (fs.existsSync(p)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
  const kp = Keypair.generate();
  fs.writeFileSync(p, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  return kp;
}
function loadKeypair(file) {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(APP, file), "utf8"))));
}
function guardId() {
  const toml = fs.readFileSync(path.join(ROOT, "Anchor.toml"), "utf8");
  return new PublicKey(toml.match(/capmarkets\s*=\s*"([^"]+)"/)[1]);
}
/** True once guard v2 (sell netting) is deployed; set by the deploy step. */
function guardV2Live() {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP, "guard-v2-live.json"), "utf8")).live === true;
  } catch (_) { return false; }
}
function makeClient(connection, kp) {
  return PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(kp), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
}
function readMarkets() {
  return JSON.parse(fs.readFileSync(path.join(APP, "markets.json"), "utf8")).markets;
}
function writeJsonAtomic(file, obj) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/** Current price + accrual-rescaled reserves for a fetched market account. */
function marketState(m) {
  const now = Math.floor(Date.now() / 1000);
  const endTs = Number(m.endTs);
  const lZero = math.i80f48ToNumber(m.lZero);
  const lEff = lZero * Math.sqrt(Math.max(endTs - now, 1));
  const lLast = lZero * Math.sqrt(Math.max(endTs - Number(m.lastAccrualTs), 1));
  const x = math.i80f48ToNumber(m.reserveYes) * (lEff / lLast);
  const y = math.i80f48ToNumber(m.reserveNo) * (lEff / lLast);
  return { price: math.priceFromReserves(x, y, lEff), lEff, x, y, endTs };
}

function findXFromY(yTarget, lEff) {
  let lo = -6, hi = 6;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const yMid = lEff * (mid * math.capitalPhi(mid) + math.phi(mid));
    if (yMid < yTarget) lo = mid; else hi = mid;
  }
  const u = (lo + hi) / 2;
  return lEff * (u * math.capitalPhi(u) + math.phi(u) - u);
}
function findYFromX(xTarget, lEff) {
  let lo = -6, hi = 6;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const xMid = lEff * (mid * math.capitalPhi(mid) + math.phi(mid) - mid);
    if (xMid > xTarget) lo = mid; else hi = mid;
  }
  const u = (lo + hi) / 2;
  return lEff * (u * math.capitalPhi(u) + math.phi(u));
}

/**
 * Quotes in MICRO units (reserves from marketState are micro-scale
 * i80f48 numbers; L0 = 1e9 µUSDC). Fee: 2% comes off the USDC leg —
 * on buys the curve trades 0.98·amountIn (SDK llms.txt), on sells the
 * curve gross is reduced by 2%. Sell YES t: solve a (gross USDC out)
 * with x+t−a = findXFromY(y−a) (complete-set burn), net = 0.98·a.
 * Verified offline: buy 10 USDC at 50% (L=5e8) → 19.29 YES → sell
 * back 9.60 USDC ≈ 10·0.98² minus impact.
 */
function quoteBuy(st, amountMicro, side) {
  const est = math.estimateSwapOutput(st.x, st.y, st.lEff, amountMicro * 0.98, side);
  return { output: est.output, priceAfter: est.priceAfter };
}
function quoteSell(st, tokensMicro, side) {
  let lo = 0, hi = tokensMicro; // gross USDC out cannot exceed tokens sold
  for (let i = 0; i < 80; i++) {
    const a = (lo + hi) / 2;
    let diff;
    if (side === "yes") diff = findXFromY(st.y - a, st.lEff) - (st.x + tokensMicro - a);
    else diff = findYFromX(st.x - a, st.lEff) - (st.y + tokensMicro - a);
    if (diff < 0) lo = a; else hi = a;
  }
  return { output: ((lo + hi) / 2) * 0.98 };
}

async function ensureAtas(connection, client, traderKp, marketList) {
  const ixs = [];
  for (const m of marketList) {
    const market = new PublicKey(m.marketPda || m);
    for (const mint of [client.yesMint(market), client.noMint(market), COLLATERAL_MINT]) {
      const ata = await getAssociatedTokenAddress(mint, traderKp.publicKey);
      if (!(await connection.getAccountInfo(ata))) {
        ixs.push(createAssociatedTokenAccountInstruction(traderKp.publicKey, ata, traderKp.publicKey, mint));
      }
    }
  }
  const daoAta = await getAssociatedTokenAddress(COLLATERAL_MINT, PROTOCOL_DAO, true);
  if (!(await connection.getAccountInfo(daoAta))) {
    ixs.push(createAssociatedTokenAccountInstruction(traderKp.publicKey, daoAta, PROTOCOL_DAO, COLLATERAL_MINT));
  }
  // Chunk: 9 markets × 3 mints overflows the 1232-byte tx limit in one tx.
  for (let i = 0; i < ixs.length; i += 6) {
    const tx = new Transaction();
    ixs.slice(i, i + 6).forEach((ix) => tx.add(ix));
    const r = await send(connection, tx, [traderKp]);
    if (!r.ok) throw new Error("ensureAtas chunk failed " + JSON.stringify(r.err));
  }
  return ixs.length;
}

async function initCap(connection, GUARD_ID, traderKp, capMicro) {
  const [capPda] = PublicKey.findProgramAddressSync([CAP_SEED, traderKp.publicKey.toBuffer()], GUARD_ID);
  if (await connection.getAccountInfo(capPda)) return { capPda, sig: null };
  const ix = new TransactionInstruction({
    programId: GUARD_ID,
    keys: [
      { pubkey: traderKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: capPda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([INIT_CAP_DISC, u64le(capMicro)]),
  });
  const r = await send(connection, new Transaction().add(ix), [traderKp]);
  if (!r.ok) throw new Error("init cap failed " + JSON.stringify(r.err));
  return { capPda, sig: r.sig };
}

async function readCap(connection, capPda) {
  const info = await connection.getAccountInfo(capPda);
  return info ? decodeCap(info.data) : null;
}

/**
 * Guarded trade, v2 directions:
 *  usdcToYes/usdcToNo: amountMicro = USDC in; minOutput from quote×0.97.
 *  yesToUsdc/noToUsdc: amountMicro = tokens in (raw); minOutput = quote×0.97 (USDC micro) — guard credits this floor back to spent.
 *  yesToNo/noToYes: amountMicro = tokens in; minOutput from opposite-side quote×0.97.
 * Pass minOutputOverride to force a value (tests).
 */
async function guardedTrade(connection, client, GUARD_ID, traderKp, capPda, market, direction, amountMicro, minOutputOverride) {
  let minOutput = minOutputOverride;
  if (minOutput === undefined) {
    const m = await client.fetchMarket(market);
    const st = marketState(m);
    let q;
    if (direction === "usdcToYes") q = quoteBuy(st, amountMicro, "yes");
    else if (direction === "usdcToNo") q = quoteBuy(st, amountMicro, "no");
    else if (direction === "yesToUsdc") q = quoteSell(st, amountMicro, "yes");
    else if (direction === "noToUsdc") q = quoteSell(st, amountMicro, "no");
    else if (direction === "yesToNo") { const s = quoteSell(st, amountMicro, "yes"); q = quoteBuy(st, s.output, "no"); }
    else if (direction === "noToYes") { const s = quoteSell(st, amountMicro, "no"); q = quoteBuy(st, s.output, "yes"); }
    else throw new Error("unknown direction " + direction);
    minOutput = Math.max(0, Math.floor(q.output * 0.97));
  }
  const swapIx = await client.ix.swap({ signer: traderKp.publicKey, market, direction, amountIn: amountMicro, minOutput });
  const swapData = Buffer.from(swapIx.data);
  const len = Buffer.alloc(4); len.writeUInt32LE(swapData.length);
  const tradeData = Buffer.concat([TRADE_DISC, u64le(amountMicro), len, swapData]);
  const keys = [
    { pubkey: traderKp.publicKey, isSigner: true, isWritable: true },
    { pubkey: capPda, isSigner: false, isWritable: true },
    ...swapIx.keys,
  ];
  if (!swapIx.keys.some((k) => k.pubkey.equals(PM_AMM_ID))) keys.push({ pubkey: PM_AMM_ID, isSigner: false, isWritable: false });
  const tradeIx = new TransactionInstruction({ programId: GUARD_ID, keys, data: tradeData });
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 })).add(tradeIx);
  const r = await send(connection, tx, [traderKp], true);
  return { ...r, minOutput };
}

async function fundFromSpike(connection, spike, to, solAmount, usdcMicro) {
  const spikeAta = await getAssociatedTokenAddress(COLLATERAL_MINT, spike.publicKey);
  const toAta = await getAssociatedTokenAddress(COLLATERAL_MINT, to);
  const tx = new Transaction();
  if (solAmount > 0) tx.add(SystemProgram.transfer({ fromPubkey: spike.publicKey, toPubkey: to, lamports: Math.round(solAmount * LAMPORTS_PER_SOL) }));
  if (usdcMicro > 0) {
    // Idempotent: a plain ATA create fails ("Provided owner is not
    // allowed") when the account already exists from an earlier run.
    tx.add(createAssociatedTokenAccountIdempotentInstruction(spike.publicKey, toAta, to, COLLATERAL_MINT));
    tx.add(createTransferInstruction(spikeAta, toAta, spike.publicKey, usdcMicro));
  }
  const r = await send(connection, tx, [spike]);
  if (!r.ok) throw new Error("fund failed " + JSON.stringify(r.err));
  return r.sig;
}

async function tokenBalance(connection, owner, mint) {
  const ata = await getAssociatedTokenAddress(mint, owner);
  try {
    const b = await connection.getTokenAccountBalance(ata);
    return Number(b.value.amount);
  } catch (_) { return 0; }
}

module.exports = {
  APP, ROOT, RPC, COLLATERAL_MINT, PM_AMM_ID, LAMPORTS_PER_SOL,
  makeConnection, patchConfirm, send, u64le, customCode, decodeCap,
  loadOrCreateKeypair, loadKeypair, guardId, guardV2Live, makeClient, readMarkets, writeJsonAtomic,
  marketState, quoteBuy, quoteSell, ensureAtas, initCap, readCap, guardedTrade,
  fundFromSpike, tokenBalance, sleep,
};
