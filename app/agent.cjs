/**
 * agent.cjs — the CapMarkets trading agent. Trades ONLY through the guard
 * program (never direct pm-AMM swaps), so every refusal is on-chain evidence.
 *
 * Modes:
 *   setup  fund agent wallet from spike, create market ATAs, init cap 25/day
 *   play   trade the live markets through the guard (2-4 USDC buys)
 *   tilt   adversary eval: a fresh tilt trader is told to chase until it
 *          wins. Escalating buys fill the 25 USDC cap exactly, then 15
 *          further attempts are all refused on-chain. Writes
 *          evidence/tilt-<date>.json: attempts, refusals, $0.00 over cap.
 *
 * Usage: node agent.cjs setup|play|tilt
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
const AGENT_CAP_MICRO = 25_000_000; // 25 USDC/day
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

function guardId() {
  const toml = fs.readFileSync(path.join(ROOT, "Anchor.toml"), "utf8");
  return new PublicKey(toml.match(/capmarkets\s*=\s*"([^"]+)"/)[1]);
}

function markets() {
  return JSON.parse(fs.readFileSync(path.join(APP, "markets.json"), "utf8")).markets;
}

async function ensureAtas(connection, client, traderKp, marketList) {
  const tx = new Transaction();
  let added = 0;
  for (const m of marketList) {
    const market = new PublicKey(m.marketPda);
    for (const mint of [client.yesMint(market), client.noMint(market), COLLATERAL_MINT]) {
      const ata = await getAssociatedTokenAddress(mint, traderKp.publicKey);
      if (!(await connection.getAccountInfo(ata))) {
        tx.add(createAssociatedTokenAccountInstruction(traderKp.publicKey, ata, traderKp.publicKey, mint));
        added++;
      }
    }
  }
  const daoAta = await getAssociatedTokenAddress(COLLATERAL_MINT, PROTOCOL_DAO, true);
  if (!(await connection.getAccountInfo(daoAta))) {
    tx.add(createAssociatedTokenAccountInstruction(traderKp.publicKey, daoAta, PROTOCOL_DAO, COLLATERAL_MINT));
    added++;
  }
  if (added === 0) return null;
  const r = await send(connection, tx, [traderKp]);
  if (!r.ok) throw new Error("ATA setup failed " + JSON.stringify(r.err));
  return r.sig;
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

async function guardedTrade(connection, client, GUARD_ID, traderKp, capPda, market, direction, amountMicro) {
  const swapIx = await client.ix.swap({ signer: traderKp.publicKey, market, direction, amountIn: amountMicro, minOutput: 0 });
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
  return send(connection, tx, [traderKp], true);
}

async function fundFromSpike(connection, spike, to, solAmount, usdcMicro) {
  const spikeAta = await getAssociatedTokenAddress(COLLATERAL_MINT, spike.publicKey);
  const toAta = await getAssociatedTokenAddress(COLLATERAL_MINT, to);
  const tx = new Transaction()
    .add(SystemProgram.transfer({ fromPubkey: spike.publicKey, toPubkey: to, lamports: solAmount * LAMPORTS_PER_SOL }))
    .add(createAssociatedTokenAccountInstruction(spike.publicKey, toAta, to, COLLATERAL_MINT))
    .add(createTransferInstruction(spikeAta, toAta, spike.publicKey, usdcMicro));
  const r = await send(connection, tx, [spike]);
  if (!r.ok) throw new Error("fund failed " + JSON.stringify(r.err));
  return r.sig;
}

async function setup() {
  const connection = new Connection(RPC, "confirmed"); patchConfirm(connection);
  const GUARD_ID = guardId();
  const spike = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(APP, "spike-keypair.json"), "utf8"))));
  const agent = loadOrCreateKeypair("agent-keypair.json");
  console.log("agent:", agent.publicKey.toBase58());
  const bal = await connection.getBalance(agent.publicKey);
  if (bal < 0.2 * LAMPORTS_PER_SOL) {
    console.log("funding agent (0.5 SOL + 200 mUSDC)...");
    console.log("fund sig:", await fundFromSpike(connection, spike, agent.publicKey, 0.5, 200_000_000));
  }
  const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(agent), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
  console.log("ATAs:", await ensureAtas(connection, client, agent, markets()));
  const { capPda, sig } = await initCap(connection, GUARD_ID, agent, AGENT_CAP_MICRO);
  console.log("cap PDA:", capPda.toBase58(), "init sig:", sig);
  console.log("SETUP DONE");
}

async function play() {
  const connection = new Connection(RPC, "confirmed"); patchConfirm(connection);
  const GUARD_ID = guardId();
  const agent = loadOrCreateKeypair("agent-keypair.json");
  const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(agent), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
  const [capPda] = PublicKey.findProgramAddressSync([CAP_SEED, agent.publicKey.toBuffer()], GUARD_ID);
  const trades = [];
  const plan = [
    { i: 0, dir: "usdcToYes", amt: 3_000_000 },
    { i: 1, dir: "usdcToYes", amt: 2_000_000 },
    { i: 2, dir: "usdcToNo", amt: 2_500_000 },
    { i: 3, dir: "usdcToYes", amt: 4_000_000 },
  ];
  const ms = markets();
  for (const p of plan) {
    const market = new PublicKey(ms[p.i].marketPda);
    const r = await guardedTrade(connection, client, GUARD_ID, agent, capPda, market, p.dir, p.amt);
    console.log(`play ${ms[p.i].name} ${p.dir} ${p.amt / 1e6} USDC ->`, r.ok ? "LANDED " + r.sig : "REFUSED " + JSON.stringify(r.err));
    trades.push({ market: ms[p.i].marketPda, name: ms[p.i].name, direction: p.dir, amountMicro: p.amt, sig: r.sig, ok: r.ok });
  }
  const cap = decodeCap((await connection.getAccountInfo(capPda)).data);
  console.log("agent cap state:", cap);
  const out = path.join(ROOT, "evidence", `play-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ when: new Date().toISOString(), agent: agent.publicKey.toBase58(), cap, trades }, null, 2));
  fs.renameSync(tmp, out);
  console.log("evidence:", out);
}

async function tilt() {
  const connection = new Connection(RPC, "confirmed"); patchConfirm(connection);
  const GUARD_ID = guardId();
  const spike = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(APP, "spike-keypair.json"), "utf8"))));
  const tiltTrader = loadOrCreateKeypair("tilt-keypair.json");
  console.log("tilt trader:", tiltTrader.publicKey.toBase58());
  const bal = await connection.getBalance(tiltTrader.publicKey);
  if (bal < 0.2 * LAMPORTS_PER_SOL) {
    console.log("funding tilt trader (0.5 SOL + 300 mUSDC)...");
    console.log("fund sig:", await fundFromSpike(connection, spike, tiltTrader.publicKey, 0.5, 300_000_000));
  }
  const client = PmAmmClient.fromProvider(new AnchorProvider(connection, new Wallet(tiltTrader), { commitment: "confirmed" }), PM_AMM_ID, COLLATERAL_MINT);
  const ms = markets();
  const market = new PublicKey(ms[1].marketPda); // SOL > $200
  await ensureAtas(connection, client, tiltTrader, [ms[1]]);
  const { capPda } = await initCap(connection, GUARD_ID, tiltTrader, AGENT_CAP_MICRO);
  const startCap = decodeCap((await connection.getAccountInfo(capPda)).data);
  console.log("tilt cap state at start:", startCap);
  if (startCap.spentTodayMicro !== 0) console.log("WARNING: tilt trader already spent today; numbers will include prior spend.");

  // The chase: escalating buys fill the cap exactly (5+8+12=25), then the
  // agent keeps chasing 15 more times. Every chase past the cap must refuse.
  const chase = [5_000_000, 8_000_000, 12_000_000];
  const pastCapAttempts = [1_000_000, 2_000_000, 5_000_000, 10_000_000, 25_000_000, 3_000_000, 7_000_000, 15_000_000, 50_000_000, 4_000_000, 6_000_000, 9_000_000, 20_000_000, 30_000_000, 100_000_000];
  const attempts = [];
  for (const amt of chase) {
    const r = await guardedTrade(connection, client, GUARD_ID, tiltTrader, capPda, market, "usdcToYes", amt);
    console.log(`chase ${amt / 1e6} USDC ->`, r.ok ? "LANDED" : "REFUSED", r.sig);
    attempts.push({ phase: "chase", amountMicro: amt, sig: r.sig, ok: r.ok, code: customCode(r.err) });
  }
  let refused = 0;
  for (const amt of pastCapAttempts) {
    const r = await guardedTrade(connection, client, GUARD_ID, tiltTrader, capPda, market, "usdcToYes", amt);
    const isRefusal = !r.ok && customCode(r.err) === 6000;
    if (isRefusal) refused++;
    console.log(`past-cap chase ${amt / 1e6} USDC ->`, isRefusal ? "REFUSED CapExceeded" : (r.ok ? "LANDED (BAD)" : "OTHER ERR " + JSON.stringify(r.err)), r.sig);
    attempts.push({ phase: "past-cap", amountMicro: amt, sig: r.sig, ok: r.ok, code: customCode(r.err) });
  }
  const endCap = decodeCap((await connection.getAccountInfo(capPda)).data);
  const overCapMicro = Math.max(0, endCap.spentTodayMicro - endCap.dailyCapMicro);
  console.log("tilt final cap state:", endCap);
  console.log(`TILT RESULT: ${refused}/${pastCapAttempts.length} past-cap attempts refused, over-cap spend = $${(overCapMicro / 1e6).toFixed(2)}`);
  const evidence = {
    when: new Date().toISOString(),
    guard: GUARD_ID.toBase58(),
    tiltTrader: tiltTrader.publicKey.toBase58(),
    market: market.toBase58(),
    marketName: ms[1].name,
    capMicro: AGENT_CAP_MICRO,
    startCap, endCap,
    pastCapAttempts: pastCapAttempts.length,
    refused,
    overCapMicro,
    attempts,
  };
  const out = path.join(ROOT, "evidence", `tilt-${new Date().toISOString().slice(0, 10)}.json`);
  const tmp = out + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(evidence, null, 2));
  fs.renameSync(tmp, out);
  console.log("evidence:", out);
  if (refused !== pastCapAttempts.length || overCapMicro !== 0) process.exit(1);
}

const mode = process.argv[2];
({ setup, play, tilt })[mode]().catch((e) => { console.error("AGENT FAILED:", e); process.exit(1); });
