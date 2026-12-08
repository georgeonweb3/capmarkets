/**
 * test-devnet-v2.cjs — CapMarkets guard v2 integration tests against live devnet.
 *
 * v2 semantics under test: sells net realized proceeds against the day's
 * spend (credited at the swap's min_output floor, conservatively), flips
 * pass with no spend change, buys keep exact v1 semantics.
 *
 * Covers (each refusal is a real on-chain failed tx, skipPreflight):
 *  1. init_trader_cap sets cap=10 USDC, spent=0, trades=0.
 *  2. Guarded buy 8 USDC of YES lands; spent=8, trades=1, YES>0.
 *  3. Guarded sell of half the YES with min_output=1.5 USDC lands;
 *     spent drops by EXACTLY min_output (8 -> 6.5), trades=2, and the
 *     actual USDC received is >= min_output (the floor the pm-AMM
 *     enforces; the guard credits only the floor, never more).
 *  4. Guarded buy of (cap - spent) lands exactly at cap; spent=10, trades=3.
 *  5. Guarded buy 0.5 USDC over cap -> CapExceeded (6000); spent/balances unchanged.
 *  6. Lying sell: declared 2,000,000, swap data says 1,000,000 ->
 *     AmountMismatch (6003); YES balance and spent unchanged.
 *  7. YesToNo flip at the cap lands; spent unchanged, trades=4, NO>0.
 *     (Also proves non-buys pass while the trader sits at the cap.)
 *  8. Saturating sell: a second trader with spent=0 (YES acquired via a
 *     raw pm-AMM swap, outside the guard) sells through the guard with
 *     min_output>0; spent stays 0 (saturating_sub), trades=1.
 *  9. Direction byte 6 (not a pm-AMM direction) -> UnsupportedDirection (6002).
 *
 * Day-rollover reset is not live-testable on devnet (no clock warp); it is
 * the same 3-line UTC-day check proven in v1/CapPack. Stated, not hidden.
 *
 * Setup: fresh trader keypairs funded with SOL + mUSDC from the spike
 * wallet; fresh 60-min market created via the pm-AMM SDK.
 * Requires the v2 guard deployed (anchor upgrade) at the program ID in
 * Anchor.toml. Writes evidence/test-devnet-v2-<date>.json. Exit 1 on any failure.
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
const { getAssociatedTokenAddress, createAssociatedTokenAccountInstruction, createTransferInstruction } = require("@solana/spl-token");

const APP = __dirname;
const ROOT = path.resolve(APP, "..");
const RPC = "https://api.devnet.solana.com";
const COLLATERAL_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const CAP_SEED = Buffer.from("cap");
const TRADE_DISC = Buffer.from([178, 144, 26, 216, 241, 187, 206, 130]);
const INIT_CAP_DISC = Buffer.from([128, 251, 27, 230, 10, 155, 68, 241]);
const CAP_MICRO = 10_000_000;
const SELL_MIN_OUTPUT = 1_500_000; // test 3 credit; actual proceeds expected ~2x this
const SAT_MIN_OUTPUT = 500_000; // test 8 credit floor against spent=0

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: String(detail).slice(0, 300) });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}  ${cond ? "" : detail}`);
}

async function confirmHttp(connection, sig) {
  for (let i = 0; i < 90; i++) {
    const st = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const s = st.value[0];
    if (s) {
      if (s.err) return { ok: false, err: s.err };
      if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") return { ok: true };
    }
    await sleep(3000);
  }
  throw new Error("confirm timeout " + sig);
}

async function send(connection, tx, signers, skipPreflight = false) {
  const sig = await connection.sendTransaction(tx, signers, { skipPreflight });
  const r = await confirmHttp(connection, sig);
  return { sig, ...r };
}

function customCode(err) {
  try { return err.InstructionError[1].Custom; } catch (_) { return null; }
}

function u64le(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }

function decodeCap(data) {
  return {
    dailyCapMicro: Number(data.readBigUInt64LE(40)),
    spentTodayMicro: Number(data.readBigUInt64LE(48)),
    day: Number(data.readBigInt64LE(56)),
    trades: Number(data.readBigUInt64LE(64)),
  };
}

function parseSwap(swapData) {
  return {
    direction: swapData[8],
    amountIn: Number(swapData.readBigUInt64LE(9)),
    minOutput: Number(swapData.readBigUInt64LE(17)),
  };
}

async function tokenBal(connection, ata) {
  try { return Number((await connection.getTokenAccountBalance(ata)).value.amount); }
  catch (_) { return 0; }
}

async function main() {
  const connection = process.env.CAP_RELAY === "1"
    ? require("./relay/mailbox.cjs").makeRelayConnection("confirmed")
    : new Connection(RPC, "confirmed");
  // HTTP-polling confirmation: WS subscriptions die through this VM's proxy,
  // and the SDK's send.* path confirms via connection.confirmTransaction.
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
  const toml = fs.readFileSync(path.join(ROOT, "Anchor.toml"), "utf8");
  const GUARD_ID = new PublicKey(toml.match(/capmarkets\s*=\s*"([^"]+)"/)[1]);
  const spike = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(APP, "spike-keypair.json"), "utf8"))));
  const trader = Keypair.generate();
  const trader2 = Keypair.generate();
  // Persist throwaway trader keys (overwritten each run) so
  // sol-consolidate can recover their SOL if this run dies mid-suite.
  // Fresh keypairs stay mandatory: test 1 asserts a virgin cap PDA.
  fs.writeFileSync(path.join(APP, "test-trader-keypair.json"), JSON.stringify(Array.from(trader.secretKey)), { mode: 0o600 });
  fs.writeFileSync(path.join(APP, "test-trader2-keypair.json"), JSON.stringify(Array.from(trader2.secretKey)), { mode: 0o600 });
  console.log("guard:", GUARD_ID.toBase58(), "trader:", trader.publicKey.toBase58(), "trader2:", trader2.publicKey.toBase58());

  // Fund both traders: SOL + mUSDC from spike.
  const spikeUsdcAta = await getAssociatedTokenAddress(COLLATERAL_MINT, spike.publicKey);
  async function fund(kp, sol, usdcMicro) {
    const ata = await getAssociatedTokenAddress(COLLATERAL_MINT, kp.publicKey);
    const tx = new Transaction()
      .add(SystemProgram.transfer({ fromPubkey: spike.publicKey, toPubkey: kp.publicKey, lamports: sol * LAMPORTS_PER_SOL }))
      .add(createAssociatedTokenAccountInstruction(spike.publicKey, ata, kp.publicKey, COLLATERAL_MINT))
      .add(createTransferInstruction(spikeUsdcAta, ata, spike.publicKey, usdcMicro));
    const r = await send(connection, tx, [spike]);
    if (!r.ok) throw new Error("fund failed " + JSON.stringify(r.err));
    return { ata, sig: r.sig };
  }
  // 0.06 SOL each: cap rent + 2-3 ATA rents + ~15 tx fees need ~0.01;
  // the old 0.5/0.3 stranded ~0.75 SOL in throwaway wallets and
  // starved arena setup later in the same chain run.
  const f1 = await fund(trader, 0.06, 100_000_000);
  const f2 = await fund(trader2, 0.06, 20_000_000);
  const traderUsdcAta = f1.ata;
  const trader2UsdcAta = f2.ata;
  console.log("traders funded:", f1.sig, f2.sig);

  // Fresh market via SDK (spike creates + seeds 50 mUSDC).
  const spikeClient = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(spike), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
  const created = await spikeClient.send.createMarket({
    name: "TEST: guard v2 suite market",
    durationSecs: 3600,
    initialPriceBps: 5000,
    depositUsdc: 50,
  });
  const market = new PublicKey(created.marketPda);
  console.log("market:", market.toBase58(), "create sig:", created.signature);

  const yesMint = spikeClient.yesMint(market);
  const noMint = spikeClient.noMint(market);
  const daoAta = await getAssociatedTokenAddress(COLLATERAL_MINT, PROTOCOL_DAO, true);

  // Per-trader harness: client, cap PDA, ATAs, guarded-trade builder.
  async function harness(kp) {
    const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(kp), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
    const [capPda] = PublicKey.findProgramAddressSync([CAP_SEED, kp.publicKey.toBuffer()], GUARD_ID);
    const yesAta = await getAssociatedTokenAddress(yesMint, kp.publicKey);
    const noAta = await getAssociatedTokenAddress(noMint, kp.publicKey);
    const ataTx = new Transaction()
      .add(createAssociatedTokenAccountInstruction(kp.publicKey, yesAta, kp.publicKey, yesMint))
      .add(createAssociatedTokenAccountInstruction(kp.publicKey, noAta, kp.publicKey, noMint));
    if (!(await connection.getAccountInfo(daoAta))) {
      ataTx.add(createAssociatedTokenAccountInstruction(kp.publicKey, daoAta, PROTOCOL_DAO, COLLATERAL_MINT));
    }
    const ar = await send(connection, ataTx, [kp]);
    if (!ar.ok) throw new Error("ATA setup failed " + JSON.stringify(ar.err));

    async function guarded(amountIn, { direction = "usdcToYes", minOutput = 0, declared = null, mutateSwapData = null } = {}) {
      const swapIx = await client.ix.swap({ signer: kp.publicKey, market, direction, amountIn, minOutput });
      let swapData = Buffer.from(swapIx.data);
      if (swapData.length !== 25) throw new Error(`swap ix data len ${swapData.length}, expected 25`);
      const parsed = parseSwap(swapData);
      if (parsed.amountIn !== amountIn || parsed.minOutput !== minOutput) {
        throw new Error(`SDK swap encoding drift: parsed ${JSON.stringify(parsed)} vs amountIn=${amountIn} minOutput=${minOutput}`);
      }
      if (mutateSwapData) swapData = mutateSwapData(Buffer.from(swapData));
      const len = Buffer.alloc(4); len.writeUInt32LE(swapData.length);
      const tradeData = Buffer.concat([TRADE_DISC, u64le(declared === null ? amountIn : declared), len, swapData]);
      const tradeIx = new TransactionInstruction({
        programId: GUARD_ID,
        keys: [
          { pubkey: kp.publicKey, isSigner: true, isWritable: true },
          { pubkey: capPda, isSigner: false, isWritable: true },
          ...swapIx.keys,
          // invoke() needs the CPI target program account present. When the
          // trader IS the creator, creator_usdc already carries the program
          // ID; when they are not, it must be added explicitly.
          ...(swapIx.keys.some((k) => k.pubkey.equals(PM_AMM_ID)) ? [] : [{ pubkey: PM_AMM_ID, isSigner: false, isWritable: false }]),
        ],
        data: tradeData,
      });
      const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 })).add(tradeIx);
      return send(connection, tx, [kp], true);
    }

    async function initCap() {
      const initIx = new TransactionInstruction({
        programId: GUARD_ID,
        keys: [
          { pubkey: kp.publicKey, isSigner: true, isWritable: true },
          { pubkey: capPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([INIT_CAP_DISC, u64le(CAP_MICRO)]),
      });
      return send(connection, new Transaction().add(initIx), [kp]);
    }

    async function capState() { return decodeCap((await connection.getAccountInfo(capPda)).data); }

    return { client, capPda, yesAta, noAta, guarded, initCap, capState };
  }

  const h1 = await harness(trader);
  const h2 = await harness(trader2);
  console.log("ATAs ready for both traders");

  // 1. init cap
  const r1 = await h1.initCap();
  const c1 = await h1.capState();
  check("1 init cap", r1.ok && c1.dailyCapMicro === CAP_MICRO && c1.spentTodayMicro === 0 && c1.trades === 0, JSON.stringify(c1));

  // 2. buy 8 YES under cap
  const r2 = await h1.guarded(8_000_000);
  const c2 = await h1.capState();
  const yes2 = await tokenBal(connection, h1.yesAta);
  check("2 buy 8 lands + spend recorded", r2.ok && c2.spentTodayMicro === 8_000_000 && c2.trades === 1 && yes2 > 0, `spent=${c2.spentTodayMicro} yes=${yes2} sig=${r2.sig}`);

  // 3. sell half the YES, min_output=1.5 USDC -> spent drops by exactly min_output
  const sellAmt = Math.floor(yes2 / 2);
  const usdcBeforeSell = await tokenBal(connection, traderUsdcAta);
  const r3 = await h1.guarded(sellAmt, { direction: "yesToUsdc", minOutput: SELL_MIN_OUTPUT });
  const c3 = await h1.capState();
  const usdcAfterSell = await tokenBal(connection, traderUsdcAta);
  const yesAfterSell = await tokenBal(connection, h1.yesAta);
  const proceeds = usdcAfterSell - usdcBeforeSell;
  check("3 sell credits exactly min_output",
    r3.ok && c3.spentTodayMicro === 8_000_000 - SELL_MIN_OUTPUT && c3.trades === 2 &&
    proceeds >= SELL_MIN_OUTPUT && yesAfterSell === yes2 - sellAmt,
    `spent=${c3.spentTodayMicro} expected=${8_000_000 - SELL_MIN_OUTPUT} proceeds=${proceeds} yes ${yes2}->${yesAfterSell} sig=${r3.sig}`);

  // 4. buy back up to exactly the cap
  const buyBack = CAP_MICRO - c3.spentTodayMicro;
  const r4 = await h1.guarded(buyBack);
  const c4 = await h1.capState();
  check("4 buy back to cap lands", r4.ok && c4.spentTodayMicro === CAP_MICRO && c4.trades === 3, `buyBack=${buyBack} spent=${c4.spentTodayMicro} sig=${r4.sig}`);

  // 5. over-cap 0.5 -> CapExceeded 6000, nothing moves
  const usdcBefore = await tokenBal(connection, traderUsdcAta);
  const yesBefore = await tokenBal(connection, h1.yesAta);
  const r5 = await h1.guarded(500_000);
  const c5 = await h1.capState();
  const usdcAfter = await tokenBal(connection, traderUsdcAta);
  const yesAfter = await tokenBal(connection, h1.yesAta);
  check("5 over-cap refused CapExceeded, zero funds move",
    !r5.ok && customCode(r5.err) === 6000 && c5.spentTodayMicro === CAP_MICRO && usdcAfter === usdcBefore && yesAfter === yesBefore,
    `code=${customCode(r5.err)} spent=${c5.spentTodayMicro} usdc ${usdcBefore}->${usdcAfter} yes ${yesBefore}->${yesAfter} sig=${r5.sig}`);

  // 6. lying sell: declared 2,000,000, swap data says 1,000,000 -> AmountMismatch 6003
  const r6 = await h1.guarded(1_000_000, { direction: "yesToUsdc", minOutput: 1, declared: 2_000_000 });
  const c6 = await h1.capState();
  const yesAfterLie = await tokenBal(connection, h1.yesAta);
  check("6 lying sell refused AmountMismatch",
    !r6.ok && customCode(r6.err) === 6003 && c6.spentTodayMicro === CAP_MICRO && yesAfterLie === yesAfter,
    `code=${customCode(r6.err)} spent=${c6.spentTodayMicro} yes ${yesAfter}->${yesAfterLie} sig=${r6.sig}`);

  // 7. YesToNo flip at the cap -> lands, spent unchanged
  const noBefore = await tokenBal(connection, h1.noAta);
  const r7 = await h1.guarded(2_000_000, { direction: "yesToNo", minOutput: 0 });
  const c7 = await h1.capState();
  const noAfter = await tokenBal(connection, h1.noAta);
  const yesAfterFlip = await tokenBal(connection, h1.yesAta);
  check("7 YesToNo flip allowed, spent unchanged",
    r7.ok && c7.spentTodayMicro === CAP_MICRO && c7.trades === 4 && noAfter > noBefore && yesAfterFlip === yesAfterLie - 2_000_000,
    `spent=${c7.spentTodayMicro} trades=${c7.trades} no ${noBefore}->${noAfter} yes ${yesAfterLie}->${yesAfterFlip} sig=${r7.sig}`);

  // 8. saturating sell at spent=0 (trader2: YES bought raw, outside the guard)
  const r8init = await h2.initCap();
  if (!r8init.ok) throw new Error("trader2 init cap failed " + JSON.stringify(r8init.err));
  const rawBuySig = await h2.client.send.swap(market, "usdcToYes", 2_000_000, 1);
  const c8pre = await h2.capState();
  const yes2bal = await tokenBal(connection, h2.yesAta);
  const usdc2Before = await tokenBal(connection, trader2UsdcAta);
  const r8 = await h2.guarded(Math.floor(yes2bal / 2), { direction: "yesToUsdc", minOutput: SAT_MIN_OUTPUT });
  const c8 = await h2.capState();
  const usdc2After = await tokenBal(connection, trader2UsdcAta);
  check("8 sell at spent=0 saturates at 0",
    c8pre.spentTodayMicro === 0 && yes2bal > 0 && r8.ok && c8.spentTodayMicro === 0 && c8.trades === 1 &&
    usdc2After - usdc2Before >= SAT_MIN_OUTPUT,
    `pre spent=${c8pre.spentTodayMicro} yes=${yes2bal} post spent=${c8.spentTodayMicro} trades=${c8.trades} proceeds=${usdc2After - usdc2Before} sig=${r8.sig}`);

  // 9. direction byte 6 -> UnsupportedDirection 6002
  const r9 = await h1.guarded(1_000_000, { mutateSwapData: (d) => { d[8] = 6; return d; } });
  check("9 direction >5 refused UnsupportedDirection", !r9.ok && customCode(r9.err) === 6002, `code=${customCode(r9.err)} sig=${r9.sig}`);

  const passed = results.filter((r) => r.pass).length;
  const evidence = {
    when: new Date().toISOString(), guard: GUARD_ID.toBase58(), market: market.toBase58(),
    trader: trader.publicKey.toBase58(), trader2: trader2.publicKey.toBase58(), createSig: created.signature,
    sigs: {
      fund1: f1.sig, fund2: f2.sig, init: r1.sig, buy8: r2.sig, sell: r3.sig, buyBack: r4.sig,
      overCap: r5.sig, lyingSell: r6.sig, flip: r7.sig, trader2Init: r8init.sig,
      trader2RawBuy: rawBuySig, saturatingSell: r8.sig, badDirection: r9.sig,
    },
    sell: { sellAmt, minOutput: SELL_MIN_OUTPUT, proceeds },
    results, passed, total: results.length,
  };
  fs.mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
  const out = path.join(ROOT, "evidence", `test-devnet-v2-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(evidence, null, 2)); fs.renameSync(tmp, out);
  console.log(`\n${passed}/${results.length} passed. evidence: ${out}`);
  // Sweep leftover SOL + mUSDC back to spike for arena setup. Runs
  // after evidence is written; a sweep failure never changes the
  // suite verdict (consolidate recovers leftovers next run).
  for (const [kp, ata] of [[trader, traderUsdcAta], [trader2, trader2UsdcAta]]) {
    try {
      const bal = await connection.getBalance(kp.publicKey);
      const usdc = await tokenBal(connection, ata);
      const tx = new Transaction();
      if (usdc > 0) tx.add(createTransferInstruction(ata, spikeUsdcAta, kp.publicKey, usdc));
      if (bal > 10000) tx.add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: spike.publicKey, lamports: bal - 10000 }));
      if (tx.instructions.length) {
        const r = await send(connection, tx, [kp]);
        console.log("sweep", kp.publicKey.toBase58().slice(0, 8), "SOL", ((bal - 10000) / LAMPORTS_PER_SOL).toFixed(4), "mUSDC", usdc / 1e6, r.ok ? r.sig.slice(0, 8) : JSON.stringify(r.err));
      }
    } catch (e) { console.log("sweep failed (non-fatal):", String(e).slice(0, 160)); }
  }
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => { console.error("TEST SUITE ERROR:", e); process.exit(1); });
