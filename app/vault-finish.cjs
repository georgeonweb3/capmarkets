/**
 * vault-finish.cjs — complete the SOL $220 commitment-vault market:
 * top up momentum SOL, commit 40 YES (110 already committed of 150
 * min), wait out the commit window, launch, claim committers,
 * append to markets.json, write evidence.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { Connection, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const L = require("./lib.cjs");

const VAULT_PDA = "GkmdVzP9nCH73gESqE2BSMdCw3iepoVmJm6WwBJVRdgg";

async function main() {
  const connection = new Connection(L.RPC, "confirmed"); L.patchConfirm(connection);
  const spike = L.loadKeypair("spike-keypair.json");
  const momentum = L.loadOrCreateKeypair("arena-momentum-keypair.json");
  const creator = L.makeClient(connection, spike);

  // 1) SOL for fees (faucet drip was skipped: "reserve")
  const mSol = await connection.getBalance(momentum.publicKey);
  console.log("momentum SOL:", mSol / LAMPORTS_PER_SOL);
  if (mSol < 0.05 * LAMPORTS_PER_SOL) {
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: spike.publicKey, toPubkey: momentum.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL,
    }));
    const r = await L.send(connection, tx, [spike]);
    console.log("SOL top-up:", r.ok ? r.sig : JSON.stringify(r.err));
    if (!r.ok) throw new Error("SOL top-up failed");
  }

  // 2) momentum commits 40 YES
  const vaultPda = new PublicKey(VAULT_PDA);
  const mClient = L.makeClient(connection, momentum);
  const commit = await mClient.send.vaultCommit(vaultPda, "yes", 40);
  console.log("momentum commit 40 YES ->", commit.signature || commit);

  // 3) wait for commit window to close, then launch
  const vault = await creator.fetchVault(vaultPda);
  const commitEnd = Number(vault.commitEndTs || vault.commit_end_ts || 0);
  const nowSec = Math.floor(Date.now() / 1000);
  console.log("commitEnd:", commitEnd, "now:", nowSec, "total committed:", vault.totalCommittedUsdc ?? vault.total_committed_usdc ?? "?");
  if (commitEnd > nowSec) {
    const waitMs = (commitEnd - nowSec + 10) * 1000;
    console.log("waiting", Math.round(waitMs / 1000), "s for commit window");
    await L.sleep(waitMs);
  }
  const launch = await creator.send.launchVaultMarket(vaultPda);
  console.log("launched:", JSON.stringify(launch).slice(0, 300));
  const marketPda = launch.marketPda || launch.market;
  if (!marketPda) throw new Error("launch returned no market PDA: " + JSON.stringify(launch).slice(0, 300));

  // 4) committers claim their tokens
  const claims = [];
  for (const f of ["spike-keypair.json", "agent-keypair.json", "arena-momentum-keypair.json"]) {
    const kp = L.loadOrCreateKeypair(f);
    const c = L.makeClient(connection, kp);
    const cl = await c.send.claimCommitter(vaultPda, new PublicKey(marketPda));
    claims.push({ wallet: f, sig: cl.signature || String(cl) });
    console.log("claim", f, "->", claims[claims.length - 1].sig);
  }

  // 5) record market + evidence
  const marketsPath = path.join(L.APP, "markets.json");
  const data = JSON.parse(fs.readFileSync(marketsPath, "utf8"));
  if (!data.markets.some((m) => m.marketPda === marketPda)) {
    data.markets.push({
      name: "Will SOL close above $220 on Dec 7?",
      marketPda,
      endUtc: "2026-12-07T20:00:00Z",
      kind: "vault",
      committers: 3,
      vaultPda: VAULT_PDA,
      createSig: "3smKPv1DCgFhEcDxbfD5CeQQNkjiqExeiMTutre3Z41rTvFSUTBTTJn6oxd3xfdLuR2b4aahL9iZQ7uUBT7JK6d8",
    });
    fs.writeFileSync(marketsPath + ".tmp", JSON.stringify(data, null, 2));
    fs.renameSync(marketsPath + ".tmp", marketsPath);
  }
  const out = path.join(L.ROOT, "evidence", `vault-${new Date().toISOString().slice(0, 10)}.json`);
  L.writeJsonAtomic(out, {
    when: new Date().toISOString(), vaultPda: VAULT_PDA, marketPda,
    commits: [
      { wallet: "spike", side: "yes", usdc: 60, sig: "65TDK3N72fST5BDAnfvQm1PFAVJm2aXdkFwrrqXPZycCHPjS4C68jZ8BYo7zSLaFCMQ9UurMpnGMqngGEN7j7nv" },
      { wallet: "agent", side: "no", usdc: 50, sig: "CmrWp1MFNbyJr2bxw1rJMuKwDzXHinJckGB5WgygfQxVvBpqNevjfcmaFwUFLv4R2Uh4WJYYV2GEMT3oDNZ8mtG" },
      { wallet: "momentum", side: "yes", usdc: 40, sig: commit.signature || String(commit) },
    ],
    launch: JSON.stringify(launch).slice(0, 500), claims,
  });
  console.log("evidence:", out);
  console.log("VAULT DONE", marketPda);
}
main().catch((e) => { console.error("VAULT-FINISH FAILED:", e); process.exit(1); });
