/**
 * pow-topup.cjs — top up spike devnet SOL via the proof-of-work faucet
 * (program PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL), the method
 * faucet.solana.com directs AI agents to (web faucet refuses agents,
 * RPC faucet closed with 410 since 2026-12-01).
 *
 * Mechanics (verified against jarry-xiao/proof-of-work-faucet source):
 * a mined keypair whose base58 pubkey starts with `difficulty` 'A's
 * signs an Airdrop ix; the faucet source PDA transfers `amount`
 * lamports to payer (spike), then a 0-space receipt PDA is created
 * (rent paid by payer after the transfer). Net per claim at reward
 * 0.02 SOL: ~+0.0191 SOL after receipt rent + fee.
 *
 * Mining runs in app/pow-mine (C + libsodium, ~27k keygen/s/process).
 * Mined seeds are throwaway claim signers holding no funds; they are
 * never logged. Devnet only. Never prints spike secret.
 *
 * Usage: node app/pow-topup.cjs [--target-sol 3] [--timeout-sec 1500] [--workers 4]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn, execSync } = require("child_process");
const { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const L = require("./lib.cjs");

const POW_PROGRAM = new PublicKey("PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL");
const AIRDROP_DISC = crypto.createHash("sha256").update("global:airdrop").digest().subarray(0, 8);

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : dflt;
}
const TARGET_SOL = arg("--target-sol", 3);
const TIMEOUT_SEC = arg("--timeout-sec", 1500);
const WORKERS = arg("--workers", 4);

function ensureMiner() {
  const bin = path.join(L.APP, "pow-mine");
  if (fs.existsSync(bin)) return bin;
  const src = path.join(L.APP, "pow-mine.c");
  const sodium = "/usr/lib/x86_64-linux-gnu/libsodium.so.23";
  const link = fs.existsSync(sodium) ? sodium : "-lsodium";
  execSync(`gcc -O3 -o ${bin} ${src} ${link}`, { stdio: "inherit" });
  return bin;
}

async function discoverFaucets(connection) {
  const specs = await connection.getProgramAccounts(POW_PROGRAM, {
    filters: [{ dataSize: 17 }], // 8 disc + 1 difficulty + 8 amount
  });
  const faucets = [];
  for (const { pubkey, account } of specs) {
    const data = account.data;
    const difficulty = data[8];
    const amount = Number(data.readBigUInt64LE(9));
    if (amount < 895880) continue; // unprofitable after receipt rent
    const [spec] = PublicKey.findProgramAddressSync(
      [Buffer.from("spec"), Buffer.from([difficulty]), L.u64le(amount)], POW_PROGRAM);
    if (!spec.equals(pubkey)) continue;
    const [source] = PublicKey.findProgramAddressSync(
      [Buffer.from("source"), spec.toBuffer()], POW_PROGRAM);
    const balance = await connection.getBalance(source);
    faucets.push({ spec: spec.toBase58(), source: source.toBase58(), difficulty, amount, balance });
  }
  return faucets.filter((f) => f.balance >= f.amount);
}

async function claim(connection, spike, signer, faucet) {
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
  const tx = new Transaction().add(ix);
  return L.send(connection, tx, [spike, signer]);
}

async function main() {
  const connection = L.makeConnection("confirmed");
  L.patchConfirm(connection);
  const spike = L.loadKeypair("spike-keypair.json");
  const deadline = Date.now() + TIMEOUT_SEC * 1000;

  let faucets = [];
  for (let i = 0; i < 20 && faucets.length === 0; i++) {
    try { faucets = await discoverFaucets(connection); }
    catch (e) { console.log("faucet discovery retry:", String(e).slice(0, 100)); }
    if (faucets.length === 0) await L.sleep(15000);
  }
  if (faucets.length === 0) { console.log("POW_NO_FUNDED_FAUCETS"); process.exit(2); }
  faucets.sort((a, b) => b.amount - a.amount);
  console.log("funded PoW faucets:", JSON.stringify(faucets.map((f) => ({ d: f.difficulty, rewardSol: f.amount / 1e9, balanceSol: f.balance / 1e9, source: f.source }))));
  const minDifficulty = Math.min(...faucets.map((f) => f.difficulty));

  const balBefore = await connection.getBalance(spike.publicKey);
  console.log(`spike before: ${(balBefore / LAMPORTS_PER_SOL).toFixed(4)} SOL, target ${TARGET_SOL} SOL`);
  if (balBefore >= TARGET_SOL * LAMPORTS_PER_SOL) { console.log("POW_TARGET_ALREADY_MET"); return; }

  const bin = ensureMiner();
  const queue = [];
  const workers = [];
  for (let w = 0; w < WORKERS; w++) {
    const p = spawn(bin, [String(minDifficulty), "0"], { stdio: ["ignore", "pipe", "inherit"] });
    let buf = "";
    p.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      const lines = buf.split("\n"); buf = lines.pop();
      for (const line of lines) {
        const [seedHex, , pre] = line.trim().split(/\s+/);
        if (seedHex && seedHex.length === 64) queue.push({ seedHex, prefixLen: Number(pre) });
      }
    });
    workers.push(p);
  }

  const claims = [];
  let claimed = 0;
  try {
    while (Date.now() < deadline) {
      const bal = await connection.getBalance(spike.publicKey).catch(() => null);
      if (bal !== null && bal >= TARGET_SOL * LAMPORTS_PER_SOL) break;
      if (queue.length === 0) { await L.sleep(2000); continue; }
      const { seedHex, prefixLen } = queue.shift();
      const signer = Keypair.fromSeed(Buffer.from(seedHex, "hex"));
      const candidates = faucets
        .filter((f) => f.difficulty <= prefixLen)
        .sort((a, b) => b.amount - a.amount);
      const usedDifficulties = new Set();
      for (const faucet of candidates) {
        if (usedDifficulties.has(faucet.difficulty)) continue;
        let done = false;
        for (let attempt = 0; attempt < 5 && !done && Date.now() < deadline; attempt++) {
          try {
            const r = await claim(connection, spike, signer, faucet);
            if (r.ok) {
              claimed += faucet.amount;
              claims.push({ sig: r.sig, faucetSource: faucet.source, difficulty: faucet.difficulty, amountLamports: faucet.amount, signer: signer.publicKey.toBase58() });
              console.log(`claim +${faucet.amount / 1e9} SOL (d${faucet.difficulty}) sig ${r.sig.slice(0, 12)} total claimed ${(claimed / 1e9).toFixed(3)} SOL`);
              usedDifficulties.add(faucet.difficulty);
              done = true;
            } else {
              console.log("claim tx error:", JSON.stringify(r.err).slice(0, 160));
              done = true; // on-chain error (e.g. faucet drained): do not retry this seed/faucet
              faucet.balance -= faucet.amount;
              if (faucet.balance < faucet.amount) faucets = faucets.filter((f) => f !== faucet);
            }
          } catch (e) {
            console.log(`claim attempt ${attempt + 1} RPC error:`, String(e).slice(0, 120));
            await L.sleep(10000);
          }
        }
      }
    }
  } finally {
    for (const p of workers) p.kill("SIGTERM");
  }

  const balAfter = await connection.getBalance(spike.publicKey).catch(() => null);
  console.log(`spike after: ${balAfter === null ? "unreadable" : (balAfter / LAMPORTS_PER_SOL).toFixed(4) + " SOL"}, claims ${claims.length}, claimed ${(claimed / 1e9).toFixed(3)} SOL`);
  const date = new Date().toISOString().slice(0, 10);
  L.writeJsonAtomic(path.join(L.ROOT, "evidence", `pow-topup-${date}.json`), {
    when: new Date().toISOString(), spike: spike.publicKey.toBase58(),
    targetSol: TARGET_SOL, balBeforeLamports: balBefore, balAfterLamports: balAfter,
    claimedLamports: claimed, claims,
    faucets: faucets.map((f) => ({ spec: f.spec, source: f.source, difficulty: f.difficulty, amount: f.amount })),
  });
  console.log(balAfter !== null && balAfter >= TARGET_SOL * LAMPORTS_PER_SOL ? "POW_TARGET_MET" : "POW_TARGET_NOT_MET");
}

main().catch((e) => { console.error("POW_TOPUP_FAILED:", e); process.exit(1); });
