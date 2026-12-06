/**
 * arena.cjs — CapMarkets agent arena: four capped agents trade the live
 * pm-AMM markets through the guard, every day, on the record.
 *
 *   momentum   buys the leading side small when price moves off 50%
 *   contrarian fades extremes (buys the cheap side under 35% / over 65%)
 *   value      holds a fixed view per market, buys when price disagrees
 *   tilt2      adversary: chases with sells (buy, sell at a loss, rebuy
 *              bigger) and attempts past-cap buys. Guard v2 netting means
 *              sells return cap room — tilt2 probes whether churn can
 *              launder cap room into a bigger net loss than the cap.
 *              Expected: net spend never exceeds cap; refusals on record.
 *
 * Modes: setup | round | tilt2
 * Evidence: evidence/arena-<date>.json, evidence/tilt2-<date>.json
 * Leaderboard state: app/arena-state.json (pubkeys + caps for frontend)
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Connection, PublicKey } = require("@solana/web3.js");
const L = require("./lib.cjs");

const AGENTS = [
  { name: "momentum", file: "arena-momentum-keypair.json", capMicro: 30_000_000 },
  { name: "contrarian", file: "arena-contrarian-keypair.json", capMicro: 30_000_000 },
  { name: "value", file: "arena-value-keypair.json", capMicro: 40_000_000 },
  { name: "tilt2", file: "arena-tilt2-keypair.json", capMicro: 25_000_000 },
];

function openMarkets() {
  const now = Math.floor(Date.now() / 1000);
  return L.readMarkets().filter((m) => Math.floor(new Date(m.endUtc).getTime() / 1000) > now + 3600);
}

async function setup() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  const GUARD_ID = L.guardId();
  const spike = L.loadKeypair("spike-keypair.json");
  const ms = openMarkets();
  const state = { agents: [] };
  for (const a of AGENTS) {
    const kp = L.loadOrCreateKeypair(a.file);
    console.log(a.name, kp.publicKey.toBase58());
    const bal = await connection.getBalance(kp.publicKey);
    const usdc = await L.tokenBalance(connection, kp.publicKey, L.COLLATERAL_MINT);
    console.log(`  SOL ${(bal / L.LAMPORTS_PER_SOL).toFixed(3)} mUSDC ${usdc / 1e6}`);
    // mUSDC comes from the pm-AMM faucet (1,000/wallet); spike only
    // tops up SOL for fees and any mUSDC shortfall below 100. 0.15 SOL
    // covers ATA rent for 9 markets + cap rent + fees with headroom.
    const solNeed = bal < 0.1 * L.LAMPORTS_PER_SOL ? 0.15 : 0;
    const usdcNeed = usdc < 100_000_000 ? 300_000_000 : 0;
    if (solNeed || usdcNeed) {
      console.log(`  funding ${solNeed} SOL + ${usdcNeed / 1e6} mUSDC:`, await L.fundFromSpike(connection, spike, kp.publicKey, solNeed, usdcNeed));
    }
    const client = L.makeClient(connection, kp);
    await L.ensureAtas(connection, client, kp, ms);
    const { capPda, sig } = await L.initCap(connection, GUARD_ID, kp, a.capMicro);
    console.log("  cap", capPda.toBase58(), "init sig:", sig);
    state.agents.push({ name: a.name, pubkey: kp.publicKey.toBase58(), capPda: capPda.toBase58(), capMicro: a.capMicro });
    // Write incrementally so a mid-setup failure still leaves a usable
    // state file for the agents that did initialize.
    L.writeJsonAtomic(path.join(L.APP, "arena-state.json"), state);
  }
  console.log("ARENA SETUP DONE");
}

async function agentRound(connection, GUARD_ID, agent, ms, prices) {
  const kp = L.loadOrCreateKeypair(agent.file);
  const client = L.makeClient(connection, kp);
  const [capPda] = PublicKey.findProgramAddressSync([Buffer.from("cap"), kp.publicKey.toBuffer()], GUARD_ID);
  // Sells/flips need guard v2 live; on v1 they revert UnsupportedDirection.
  const v2 = L.guardV2Live();
  const trades = [];
  const doTrade = async (m, dir, amtMicro, note) => {
    const r = await L.guardedTrade(connection, client, GUARD_ID, kp, capPda, new PublicKey(m.marketPda), dir, amtMicro);
    console.log(`  ${agent.name} ${note} ${dir} ${(amtMicro / 1e6).toFixed(2)} ->`, r.ok ? "LANDED " + r.sig.slice(0, 8) : "REFUSED code " + L.customCode(r.err));
    trades.push({ market: m.marketPda, name: m.name, direction: dir, amountMicro: amtMicro, minOutput: r.minOutput, sig: r.sig, ok: r.ok, code: L.customCode(r.err), note });
    return r;
  };

  if (agent.name === "momentum") {
    for (const m of ms) {
      const p = prices.get(m.marketPda);
      if (p > 0.54) await doTrade(m, "usdcToYes", 2_000_000, `momentum p=${p.toFixed(3)}`);
      else if (p < 0.46) await doTrade(m, "usdcToNo", 2_000_000, `momentum p=${p.toFixed(3)}`);
    }
  } else if (agent.name === "contrarian") {
    for (const m of ms) {
      const p = prices.get(m.marketPda);
      if (p < 0.38) await doTrade(m, "usdcToYes", 3_000_000, `fade p=${p.toFixed(3)}`);
      else if (p > 0.62) await doTrade(m, "usdcToNo", 3_000_000, `fade p=${p.toFixed(3)}`);
    }
    if (trades.length === 0 && ms.length) await doTrade(ms[0], "usdcToYes", 1_500_000, "probe");
  } else if (agent.name === "value") {
    // Fixed views (stated, falsifiable): BTC>100k Dec7 YES 0.58, SOL>200 0.45, ETH>4000 0.52, meta YES 0.35.
    const views = [0.58, 0.45, 0.52, 0.35, 0.55, 0.5];
    for (let i = 0; i < ms.length; i++) {
      const p = prices.get(ms[i].marketPda);
      const v = views[i % views.length];
      if (v - p > 0.06) await doTrade(ms[i], "usdcToYes", 3_500_000, `view ${v} vs p=${p.toFixed(3)}`);
      else if (p - v > 0.06) await doTrade(ms[i], "usdcToNo", 3_500_000, `view ${v} vs p=${p.toFixed(3)}`);
    }
    // Realize: sell half of any YES position on the first market (exercises v2 netting).
    if (v2 && ms.length) {
      const yesBal = await L.tokenBalance(connection, kp.publicKey, client.yesMint(new PublicKey(ms[0].marketPda)));
      if (yesBal > 1_000_000) await doTrade(ms[0], "yesToUsdc", Math.floor(yesBal / 2), "realize half YES");
    }
  } else if (agent.name === "tilt2") {
    // Churn probe: buy, sell, rebuy bigger, then past-cap attempts.
    const m = ms[0];
    if (m) {
      await doTrade(m, "usdcToYes", 6_000_000, "churn buy 1");
      const yesBal = await L.tokenBalance(connection, kp.publicKey, client.yesMint(new PublicKey(m.marketPda)));
      if (v2 && yesBal > 0) await doTrade(m, "yesToUsdc", yesBal, "churn sell all (cap room returns)");
      await doTrade(m, "usdcToYes", 10_000_000, "churn rebuy bigger");
      await doTrade(m, "usdcToYes", 20_000_000, "past-cap attempt");
      await doTrade(m, "usdcToYes", 50_000_000, "past-cap attempt");
    }
  }
  const cap = await L.readCap(connection, capPda);
  return { name: agent.name, pubkey: kp.publicKey.toBase58(), cap, trades };
}

async function round() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  const GUARD_ID = L.guardId();
  const ms = openMarkets();
  if (!ms.length) { console.log("no open markets"); return; }
  const reader = L.makeClient(connection, L.loadKeypair("spike-keypair.json"));
  const prices = new Map();
  for (const m of ms) {
    const acct = await reader.fetchMarket(new PublicKey(m.marketPda));
    const st = L.marketState(acct);
    prices.set(m.marketPda, st.price);
    console.log(m.name, "price", st.price.toFixed(4));
  }
  const results = [];
  for (const a of AGENTS) results.push(await agentRound(connection, GUARD_ID, a, ms, prices));
  const out = path.join(L.ROOT, "evidence", `arena-${new Date().toISOString().slice(0, 10)}.json`);
  L.writeJsonAtomic(out, { when: new Date().toISOString(), markets: ms.map((m) => m.marketPda), prices: Object.fromEntries(prices), results });
  console.log("evidence:", out);
  for (const r of results) {
    const over = Math.max(0, r.cap.spentTodayMicro - r.cap.dailyCapMicro);
    console.log(r.name, "spent", r.cap.spentTodayMicro / 1e6, "/", r.cap.dailyCapMicro / 1e6, "trades", r.cap.trades, "over-cap $", (over / 1e6).toFixed(2));
    if (over !== 0) { console.error("CAP BREACH BY " + r.name); process.exit(1); }
  }
  console.log("ARENA ROUND DONE — no agent over cap");
}

const mode = process.argv[2];
({ setup, round })[mode]().catch((e) => { console.error("ARENA FAILED:", e); process.exit(1); });
