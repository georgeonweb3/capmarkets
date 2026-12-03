/**
 * vault-market.cjs — launch a CapMarkets market through the pm-AMM
 * commitment vault (second pm-AMM primitive): the crowd commits USDC,
 * the YES/NO split sets starting odds, the pot launches as liquidity,
 * committers become LPs. Then guarded trading runs on the launched
 * market like any other CapMarkets market.
 *
 * Flow: createVault -> vaultCommit x3 (spike YES, agent NO, momentum YES)
 *       -> launchVaultMarket -> claimCommitter x3 -> guarded trades.
 * Evidence: evidence/vault-<date>.json; market appended to markets.json
 * with kind:"vault" (atomic).
 */
"use strict";

const path = require("path");
const { Connection, PublicKey } = require("@solana/web3.js");
const L = require("./lib.cjs");

const VAULT = {
  name: "Will SOL close above $220 on Dec 7?",
  endUtc: "2026-12-07T20:00:00Z",
  source: "CoinGecko SOL/USD price at Dec 7 20:00 UTC",
  commitDurationSecs: 3600,
  minTotalUsdc: 150,
  commits: [
    { file: "spike-keypair.json", side: "yes", amountUsdc: 60 },
    { file: "agent-keypair.json", side: "no", amountUsdc: 50 },
    { file: "arena-momentum-keypair.json", side: "yes", amountUsdc: 40 },
  ],
};

async function main() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  const GUARD_ID = L.guardId();
  const spike = L.loadKeypair("spike-keypair.json");
  const creator = L.makeClient(connection, spike);
  const now = Math.floor(Date.now() / 1000);
  const marketDurationSecs = Math.floor(new Date(VAULT.endUtc).getTime() / 1000) - now - VAULT.commitDurationSecs;
  if (marketDurationSecs < 3600) throw new Error("vault market window too short: " + marketDurationSecs);

  console.log("createVault:", VAULT.name);
  // Reuse the vault from the failed Dec 3 run if its commit window is
  // still open; otherwise create a fresh one.
  let vaultPda = new PublicKey("JCRpSYnY3t8ywJFzH3SfUS6WnN6pVQwQDxSewVFSTXDG");
  let vault = null;
  try {
    const existing = await creator.fetchVault(vaultPda);
    const nowSec = Math.floor(Date.now() / 1000);
    const commitEnd = existing ? Number(existing.commitEndTs || existing.commit_end_ts || 0) : 0;
    console.log("  existing vault commitEnd:", commitEnd, "now:", nowSec);
    if (!existing || (commitEnd && commitEnd <= nowSec)) vaultPda = null;
  } catch (_) { vaultPda = null; }
  if (!vaultPda) {
    vault = await creator.send.createVault({
      name: VAULT.name,
      commitDurationSecs: VAULT.commitDurationSecs,
      marketDurationSecs,
      minTotalUsdc: VAULT.minTotalUsdc,
    });
    console.log("  vault", vault.vaultPda, "sig", vault.signature);
    vaultPda = new PublicKey(vault.vaultPda);
  } else {
    vault = { vaultPda: vaultPda.toBase58(), signature: "f24si1AWHJL3Rorp4NTRcCURmq8dgeAjF9ZqYWF9V5i3jL3a2oEqzMJtGAnL9YFhvDSjFeFCrTd6kbfm1MHDwTo" };
    console.log("  reusing vault", vault.vaultPda);
  }

  const commitSigs = [];
  for (const c of VAULT.commits) {
    const kp = L.loadOrCreateKeypair(c.file);
    const client = L.makeClient(connection, kp);
    const sig = await client.send.vaultCommit(vaultPda, c.side, c.amountUsdc);
    console.log(`  commit ${c.file} ${c.side} ${c.amountUsdc} ->`, sig);
    commitSigs.push({ committer: kp.publicKey.toBase58(), side: c.side, amountUsdc: c.amountUsdc, sig });
  }

  const acct = await creator.fetchVault(vaultPda);
  console.log("  vault state:", JSON.stringify(acct, (k, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 400));

  console.log("launchVaultMarket...");
  const launched = await creator.send.launchVaultMarket(vaultPda);
  console.log("  market", launched.marketPda, "sig", launched.signature);
  const marketPda = new PublicKey(launched.marketPda);

  const claimSigs = [];
  for (const c of VAULT.commits) {
    const kp = L.loadOrCreateKeypair(c.file);
    const client = L.makeClient(connection, kp);
    try {
      const sig = await client.send.claimCommitter(vaultPda, marketPda);
      console.log(`  claimCommitter ${c.file} ->`, sig);
      claimSigs.push({ committer: kp.publicKey.toBase58(), sig });
    } catch (e) {
      console.log(`  claimCommitter ${c.file} failed (may auto-credit):`, String(e).slice(0, 200));
      claimSigs.push({ committer: kp.publicKey.toBase58(), error: String(e).slice(0, 200) });
    }
  }

  // Guarded trading on the vault-launched market (agent, cap 25).
  const agent = L.loadOrCreateKeypair("agent-keypair.json");
  const agentClient = L.makeClient(connection, agent);
  await L.ensureAtas(connection, agentClient, agent, [marketPda.toBase58()]);
  const { capPda } = await L.initCap(connection, GUARD_ID, agent, 25_000_000);
  const trades = [];
  for (const [dir, amt] of [["usdcToYes", 3_000_000], ["usdcToNo", 2_000_000]]) {
    const r = await L.guardedTrade(connection, agentClient, GUARD_ID, agent, capPda, marketPda, dir, amt);
    console.log(`  guarded ${dir} ${amt / 1e6} ->`, r.ok ? "LANDED " + r.sig : "REFUSED " + L.customCode(r.err));
    trades.push({ direction: dir, amountMicro: amt, sig: r.sig, ok: r.ok });
  }
  const mkt = await creator.fetchMarket(marketPda);
  const st = L.marketState(mkt);
  console.log("  launched market price:", st.price.toFixed(4));

  const entry = {
    name: VAULT.name, endUtc: VAULT.endUtc, seedUsdc: VAULT.minTotalUsdc, source: VAULT.source,
    kind: "vault", vaultPda: vault.vaultPda, marketId: String(launched.marketId), marketPda: launched.marketPda,
    createSig: launched.signature, creator: spike.publicKey.toBase58(), committers: commitSigs.length,
  };
  const statePath = path.join(L.APP, "markets.json");
  const state = JSON.parse(require("fs").readFileSync(statePath, "utf8"));
  if (!state.markets.some((m) => m.marketPda === entry.marketPda)) state.markets.push(entry);
  L.writeJsonAtomic(statePath, state);

  const out = path.join(L.ROOT, "evidence", `vault-${new Date().toISOString().slice(0, 10)}.json`);
  L.writeJsonAtomic(out, { when: new Date().toISOString(), vault, commitSigs, launched, claimSigs, trades, launchPrice: st.price, entry });
  console.log("evidence:", out);
  console.log("VAULT MARKET DONE");
}

main().catch((e) => { console.error("VAULT FAILED:", e); process.exit(1); });
