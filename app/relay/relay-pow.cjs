/**
 * relay-pow.cjs — proof-of-work faucet top-up over the mailbox relay.
 * Same mechanics as app/pow-topup.cjs (program
 * PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL), optimized for relay
 * roundtrips: seeds are pre-mined in a batch, claims go out 4 per
 * blockhash with batched status checks. Seeds are throwaway claim
 * signers, kept in app/.relay/pow-seeds.json (mode 600) and deleted
 * on completion. Devnet only.
 *
 * Usage: node app/relay/relay-pow.cjs [--target-sol 3] [--mine 250]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const { rpcMethod, sleep, DIR } = require("./mailbox.cjs");
const L = require("../lib.cjs");

const POW_PROGRAM = new PublicKey("PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL");
const AIRDROP_DISC = crypto.createHash("sha256").update("global:airdrop").digest().subarray(0, 8);
const SEEDS_PATH = path.join(DIR, "pow-seeds.json");

function arg(name, dflt) { const i = process.argv.indexOf(name); return i >= 0 ? Number(process.argv[i + 1]) : dflt; }
const TARGET_SOL = arg("--target-sol", 3);
const MINE_COUNT = arg("--mine", 250);

async function discoverFaucets() {
  const specs = await rpcMethod("getProgramAccounts", [POW_PROGRAM.toBase58(), {
    encoding: "base64", commitment: "confirmed", filters: [{ dataSize: 17 }],
  }]);
  const faucets = [];
  for (const { pubkey, account } of specs) {
    const data = Buffer.from(account.data[0], "base64");
    const difficulty = data[8];
    const amount = Number(data.readBigUInt64LE(9));
    if (amount < 895880) continue;
    const [spec] = PublicKey.findProgramAddressSync([Buffer.from("spec"), Buffer.from([difficulty]), L.u64le(amount)], POW_PROGRAM);
    if (!spec.equals(new PublicKey(pubkey))) continue;
    const [source] = PublicKey.findProgramAddressSync([Buffer.from("source"), spec.toBuffer()], POW_PROGRAM);
    faucets.push({ spec: spec.toBase58(), source: source.toBase58(), difficulty, amount, balance: 0 });
  }
  if (faucets.length) {
    const infos = await rpcMethod("getMultipleAccounts", [faucets.map((f) => f.source), { commitment: "confirmed" }]);
    faucets.forEach((f, i) => { f.balance = infos.value[i] ? infos.value[i].lamports : 0; });
  }
  return faucets.filter((f) => f.balance >= f.amount);
}

function mineSeeds(minDifficulty, count) {
  return new Promise((resolve) => {
    const bin = path.join(L.APP, "pow-mine");
    const seeds = [];
    const workers = [];
    let done = false;
    const finish = () => { if (!done) { done = true; workers.forEach((p) => p.kill("SIGTERM")); resolve(seeds); } };
    for (let w = 0; w < 4; w++) {
      const p = spawn(bin, [String(minDifficulty), "0"], { stdio: ["ignore", "pipe", "inherit"] });
      let buf = "";
      p.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const lines = buf.split("\n"); buf = lines.pop();
        for (const line of lines) {
          const [seedHex, , pre] = line.trim().split(/\s+/);
          if (seedHex && seedHex.length === 64) {
            seeds.push({ seedHex, prefixLen: Number(pre) });
            if (seeds.length >= count) finish();
          }
        }
      });
      workers.push(p);
    }
    setTimeout(finish, 600_000);
  });
}

function claimTx(blockhash, spike, signer, faucet) {
  const spec = new PublicKey(faucet.spec);
  const source = new PublicKey(faucet.source);
  const [receipt] = PublicKey.findProgramAddressSync(
    [Buffer.from("receipt"), signer.publicKey.toBuffer(), Buffer.from([faucet.difficulty])], POW_PROGRAM);
  const ix = new TransactionInstruction({
    programId: POW_PROGRAM,
    keys: [
      { pubkey: spike.publicKey, isSigner: true, isWritable: true },
      { pubkey: signer.publicKey, isSigner: true, isWritable: false },
      { pubkey: receipt, isSigner: false, isWritable: true },
      { pubkey: spec, isSigner: false, isWritable: false },
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: AIRDROP_DISC,
  });
  const tx = new Transaction({ recentBlockhash: blockhash, feePayer: spike.publicKey }).add(ix);
  tx.sign(spike, signer);
  return tx;
}

async function main() {
  const spike = L.loadKeypair("spike-keypair.json");
  let faucets = await discoverFaucets();
  if (!faucets.length) { console.log("POW_NO_FUNDED_FAUCETS"); process.exit(2); }
  faucets.sort((a, b) => b.amount - a.amount);
  console.log("funded PoW faucets:", JSON.stringify(faucets.map((f) => ({ d: f.difficulty, rewardSol: f.amount / 1e9, balanceSol: f.balance / 1e9, source: f.source }))));
  const minDifficulty = Math.min(...faucets.map((f) => f.difficulty));

  const balBefore = (await rpcMethod("getBalance", [spike.publicKey.toBase58(), { commitment: "confirmed" }])).value;
  console.log(`spike before: ${(balBefore / LAMPORTS_PER_SOL).toFixed(4)} SOL target ${TARGET_SOL}`);
  if (balBefore >= TARGET_SOL * LAMPORTS_PER_SOL) { console.log("POW_TARGET_ALREADY_MET"); return; }

  let seeds = [];
  try { seeds = JSON.parse(fs.readFileSync(SEEDS_PATH, "utf8")); } catch (_) {}
  if (seeds.length < 50) {
    console.log(`mining ${MINE_COUNT} seeds at difficulty ${minDifficulty}...`);
    const t0 = Date.now();
    const mined = await mineSeeds(minDifficulty, MINE_COUNT);
    console.log(`mined ${mined.length} seeds in ${Math.round((Date.now() - t0) / 1000)}s, prefix histogram:`,
      JSON.stringify(mined.reduce((a, s) => { a[s.prefixLen] = (a[s.prefixLen] || 0) + 1; return a; }, {})));
    seeds = seeds.concat(mined);
    fs.writeFileSync(SEEDS_PATH, JSON.stringify(seeds), { mode: 0o600 });
  }

  // Build claim queue: per seed, one claim per difficulty <= prefixLen,
  // biggest reward first. Seeds with longer prefixes first (more claims).
  seeds.sort((a, b) => b.prefixLen - a.prefixLen);
  const queue = [];
  for (const s of seeds) {
    const signer = Keypair.fromSeed(Buffer.from(s.seedHex, "hex"));
    const seen = new Set();
    for (const f of faucets.filter((x) => x.difficulty <= s.prefixLen).sort((a, b) => b.amount - a.amount)) {
      if (seen.has(f.difficulty)) continue;
      seen.add(f.difficulty);
      queue.push({ signer, faucet: f });
    }
  }
  console.log(`claim queue: ${queue.length} claims from ${seeds.length} seeds`);

  const claims = [];
  let claimed = 0;
  let bal = balBefore;
  while (queue.length && bal < TARGET_SOL * LAMPORTS_PER_SOL) {
    const batch = queue.splice(0, 4);
    const bh = (await rpcMethod("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
    const sigs = [];
    const sigMeta = new Map();
    for (const { signer, faucet } of batch) {
      const tx = claimTx(bh, spike, signer, faucet);
      try {
        const sig = await rpcMethod("sendTransaction", [tx.serialize().toString("base64"), { encoding: "base64", skipPreflight: true }]);
        sigs.push(sig);
        sigMeta.set(sig, { signer, faucet });
      } catch (e) {
        console.log("claim send error:", String(e.message || e).slice(0, 160));
      }
    }
    if (sigs.length) {
      await sleep(1500);
      const st = await rpcMethod("getSignatureStatuses", [sigs, { searchTransactionHistory: true }]);
      st.value.forEach((s, i) => {
        const meta = sigMeta.get(sigs[i]);
        if (s && !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) {
          claimed += meta.faucet.amount;
          claims.push({ sig: sigs[i], faucetSource: meta.faucet.source, difficulty: meta.faucet.difficulty, amountLamports: meta.faucet.amount, signer: meta.signer.publicKey.toBase58() });
          console.log(`claim +${meta.faucet.amount / 1e9} SOL (d${meta.faucet.difficulty}) total ${(claimed / 1e9).toFixed(3)}`);
        } else {
          console.log(`claim ${sigs[i].slice(0, 12)} status=${s ? s.confirmationStatus : "null"} err=${JSON.stringify(s && s.err)}`);
          if (s && s.err) { meta.faucet.balance -= meta.faucet.amount; }
          else queue.push(meta); // not landed yet: retry with fresh blockhash
        }
      });
    }
    bal = (await rpcMethod("getBalance", [spike.publicKey.toBase58(), { commitment: "confirmed" }])).value;
    console.log(`spike ${(bal / LAMPORTS_PER_SOL).toFixed(4)} SOL, queue ${queue.length}`);
    fs.writeFileSync(SEEDS_PATH, JSON.stringify(seeds.slice(Math.min(seeds.length, claims.length))), { mode: 0o600 });
  }

  const balAfter = bal;
  console.log(`spike after: ${(balAfter / LAMPORTS_PER_SOL).toFixed(4)} SOL claims ${claims.length} claimed ${(claimed / 1e9).toFixed(3)}`);
  const date = new Date().toISOString().slice(0, 10);
  L.writeJsonAtomic(path.join(L.ROOT, "evidence", `pow-topup-${date}.json`), {
    when: new Date().toISOString(), spike: spike.publicKey.toBase58(), via: "mailbox-relay",
    targetSol: TARGET_SOL, balBeforeLamports: balBefore, balAfterLamports: balAfter,
    claimedLamports: claimed, claims,
    faucets: faucets.map((f) => ({ spec: f.spec, source: f.source, difficulty: f.difficulty, amount: f.amount })),
  });
  if (balAfter >= TARGET_SOL * LAMPORTS_PER_SOL) {
    try { fs.unlinkSync(SEEDS_PATH); } catch (_) {}
    console.log("POW_TARGET_MET");
  } else {
    console.log("POW_TARGET_NOT_MET");
    process.exit(3);
  }
}

main().catch((e) => { console.error("RELAY-POW FAILED:", e.message || e); process.exit(1); });
