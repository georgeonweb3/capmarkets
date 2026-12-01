/**
 * test-devnet.cjs — CapMarkets guard integration tests against live devnet.
 *
 * Covers (each refusal is a real on-chain failed tx, skipPreflight):
 *  1. init_trader_cap sets cap=10 USDC, spent=0, trades=0.
 *  2. Guarded buy 4 USDC lands as a real pm-AMM swap; spent=4, trades=1, YES>0.
 *  3. Slippage: buy 1 USDC with impossible minOutput -> pm-AMM refuses,
 *     guard tx fails, spent stays 4 (spend records only after CPI success).
 *  4. Guarded buy 6 USDC lands exactly at cap; spent=10, trades=2.
 *  5. Guarded buy 0.5 USDC over cap -> CapExceeded (6000); spent/balances unchanged.
 *  6. Lying client: declared 1 USDC, swap data says 5 -> AmountMismatch (6003).
 *  7. Unsupported direction (YesToUsdc) through guard -> UnsupportedDirection (6002).
 *
 * Day-rollover reset is not live-testable on devnet (no clock warp); it is
 * the same 3-line UTC-day check proven in CapPack. Stated, not hidden.
 *
 * Setup: fresh trader keypair funded with SOL + mUSDC from the spike
 * wallet; fresh 30-min market created via the pm-AMM SDK.
 * Writes evidence/test-devnet-<date>.json. Exit 1 on any failure.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
  SystemProgram, ComputeBudgetProgram, LAMPORTS_PER_SOL,
} = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { getAssociatedTokenAddress, createAssociatedTokenAccountInstruction, createTransferInstruction, TOKEN_PROGRAM_ID } = require("@solana/spl-token");

const APP = __dirname;
const ROOT = path.resolve(APP, "..");
const RPC = "https://api.devnet.solana.com";
const COLLATERAL_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const CAP_SEED = Buffer.from("cap");
const TRADE_DISC = Buffer.from([178, 144, 26, 216, 241, 187, 206, 130]);
const INIT_CAP_DISC = Buffer.from([128, 251, 27, 230, 10, 155, 68, 241]);
const CAP_MICRO = 10_000_000;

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

async function tokenBal(connection, ata) {
  try { return Number((await connection.getTokenAccountBalance(ata)).value.amount); }
  catch (_) { return 0; }
}

async function main() {
  const connection = new Connection(RPC, "confirmed");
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
  console.log("guard:", GUARD_ID.toBase58(), "test trader:", trader.publicKey.toBase58());

  // Fund trader: 0.5 SOL + 100 mUSDC from spike.
  const spikeUsdcAta = await getAssociatedTokenAddress(COLLATERAL_MINT, spike.publicKey);
  const traderUsdcAta = await getAssociatedTokenAddress(COLLATERAL_MINT, trader.publicKey);
  const fundTx = new Transaction()
    .add(SystemProgram.transfer({ fromPubkey: spike.publicKey, toPubkey: trader.publicKey, lamports: 0.5 * LAMPORTS_PER_SOL }))
    .add(createAssociatedTokenAccountInstruction(spike.publicKey, traderUsdcAta, trader.publicKey, COLLATERAL_MINT))
    .add(createTransferInstruction(spikeUsdcAta, traderUsdcAta, spike.publicKey, 100_000_000));
  const fr = await send(connection, fundTx, [spike]);
  if (!fr.ok) throw new Error("fund trader failed " + JSON.stringify(fr.err));
  console.log("trader funded:", fr.sig);

  // Fresh market via SDK (spike creates + seeds 50 mUSDC).
  const spikeClient = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(spike), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
  const created = await spikeClient.send.createMarket({
    name: "TEST: guard suite market",
    durationSecs: 1800,
    initialPriceBps: 5000,
    depositUsdc: 50,
  });
  const market = new PublicKey(created.marketPda);
  console.log("market:", market.toBase58(), "create sig:", created.signature);

  const traderClient = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(trader), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
  const [capPda] = PublicKey.findProgramAddressSync([CAP_SEED, trader.publicKey.toBuffer()], GUARD_ID);
  const yesAta = await getAssociatedTokenAddress(spikeClient.yesMint(market), trader.publicKey);

  // The guard CPI passes swap accounts through; the trader's YES/NO ATAs
  // and the protocol DAO's collateral ATA must exist before the first swap.
  const { PROTOCOL_DAO } = require("@pm-amm/sdk");
  const noAta = await getAssociatedTokenAddress(spikeClient.noMint(market), trader.publicKey);
  const daoAta = await getAssociatedTokenAddress(COLLATERAL_MINT, PROTOCOL_DAO, true);
  const ataTx = new Transaction()
    .add(createAssociatedTokenAccountInstruction(trader.publicKey, yesAta, trader.publicKey, spikeClient.yesMint(market)))
    .add(createAssociatedTokenAccountInstruction(trader.publicKey, noAta, trader.publicKey, spikeClient.noMint(market)));
  if (!(await connection.getAccountInfo(daoAta))) {
    ataTx.add(createAssociatedTokenAccountInstruction(trader.publicKey, daoAta, PROTOCOL_DAO, COLLATERAL_MINT));
  }
  const ar = await send(connection, ataTx, [trader]);
  if (!ar.ok) throw new Error("ATA setup failed " + JSON.stringify(ar.err));
  console.log("trader ATAs ready:", ar.sig);

  async function guarded(amountMicro, { direction = "usdcToYes", minOutput = 0, declared = null } = {}) {
    const swapIx = await traderClient.ix.swap({ signer: trader.publicKey, market, direction, amountIn: amountMicro, minOutput });
    const swapData = Buffer.from(swapIx.data);
    const len = Buffer.alloc(4); len.writeUInt32LE(swapData.length);
    const tradeData = Buffer.concat([TRADE_DISC, u64le(declared === null ? amountMicro : declared), len, swapData]);
    const tradeIx = new TransactionInstruction({
      programId: GUARD_ID,
      keys: [
        { pubkey: trader.publicKey, isSigner: true, isWritable: true },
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
    return send(connection, tx, [trader], true);
  }

  async function capState() { return decodeCap((await connection.getAccountInfo(capPda)).data); }

  // 1. init cap
  const initIx = new TransactionInstruction({
    programId: GUARD_ID,
    keys: [
      { pubkey: trader.publicKey, isSigner: true, isWritable: true },
      { pubkey: capPda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([INIT_CAP_DISC, u64le(CAP_MICRO)]),
  });
  const r1 = await send(connection, new Transaction().add(initIx), [trader]);
  const c1 = await capState();
  check("1 init cap", r1.ok && c1.dailyCapMicro === CAP_MICRO && c1.spentTodayMicro === 0 && c1.trades === 0, JSON.stringify(c1));

  // 2. buy 4 under cap
  const r2 = await guarded(4_000_000);
  const c2 = await capState();
  const yes2 = await tokenBal(connection, yesAta);
  check("2 under-cap buy lands + spend recorded", r2.ok && c2.spentTodayMicro === 4_000_000 && c2.trades === 1 && yes2 > 0, `spent=${c2.spentTodayMicro} yes=${yes2} sig=${r2.sig}`);

  // 3. slippage refusal (spend must NOT record)
  const r3 = await guarded(1_000_000, { minOutput: 999_000_000 });
  const c3 = await capState();
  check("3 slippage refusal leaves spend untouched", !r3.ok && c3.spentTodayMicro === 4_000_000 && c3.trades === 1, `err=${JSON.stringify(r3.err)} spent=${c3.spentTodayMicro}`);

  // 4. buy 6 -> exactly at cap
  const r4 = await guarded(6_000_000);
  const c4 = await capState();
  check("4 at-cap buy lands", r4.ok && c4.spentTodayMicro === 10_000_000 && c4.trades === 2, `spent=${c4.spentTodayMicro} sig=${r4.sig}`);

  // 5. over-cap 0.5 -> CapExceeded 6000, nothing moves
  const usdcBefore = await tokenBal(connection, traderUsdcAta);
  const yesBefore = await tokenBal(connection, yesAta);
  const r5 = await guarded(500_000);
  const c5 = await capState();
  const usdcAfter = await tokenBal(connection, traderUsdcAta);
  const yesAfter = await tokenBal(connection, yesAta);
  check("5 over-cap refused CapExceeded, zero funds move",
    !r5.ok && customCode(r5.err) === 6000 && c5.spentTodayMicro === 10_000_000 && usdcAfter === usdcBefore && yesAfter === yesBefore,
    `code=${customCode(r5.err)} spent=${c5.spentTodayMicro} usdc ${usdcBefore}->${usdcAfter} yes ${yesBefore}->${yesAfter} sig=${r5.sig}`);

  // 6. lying client: declared 1, swap data 5 -> AmountMismatch 6003
  const r6 = await guarded(5_000_000, { declared: 1_000_000 });
  check("6 lying client refused AmountMismatch", !r6.ok && customCode(r6.err) === 6003, `code=${customCode(r6.err)} sig=${r6.sig}`);

  // 7. unsupported direction -> UnsupportedDirection 6002
  const r7 = await guarded(1_000_000, { direction: "yesToUsdc" });
  check("7 unsupported direction refused", !r7.ok && customCode(r7.err) === 6002, `code=${customCode(r7.err)} sig=${r7.sig}`);

  const passed = results.filter((r) => r.pass).length;
  const evidence = {
    when: new Date().toISOString(), guard: GUARD_ID.toBase58(), market: market.toBase58(),
    trader: trader.publicKey.toBase58(), createSig: created.signature,
    sigs: { init: r1.sig, buy4: r2.sig, slippage: r3.sig, buy6: r4.sig, overCap: r5.sig, lying: r6.sig, direction: r7.sig },
    results, passed, total: results.length,
  };
  fs.mkdirSync(path.join(ROOT, "evidence"), { recursive: true });
  const out = path.join(ROOT, "evidence", `test-devnet-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(evidence, null, 2)); fs.renameSync(tmp, out);
  console.log(`\n${passed}/${results.length} passed. evidence: ${out}`);
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => { console.error("TEST SUITE ERROR:", e); process.exit(1); });
