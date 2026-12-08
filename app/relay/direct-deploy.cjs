/**
 * direct-deploy.cjs — guard v2 upgrade over direct devnet RPC, resumable
 * across egress flickers. Same manual BPFLoaderUpgradeable flow as
 * relay-deploy.cjs (create buffer, write chunks, upgrade) with locally
 * signed transactions, but every RPC call retries through flickers and
 * chunk progress persists in app/.relay/deploy-state.json, so short
 * egress windows accumulate written chunks instead of restarting.
 * Before upgrading, the buffer bytes are read back and compared to the
 * artifact; mismatched chunks are rewritten. Devnet only.
 *
 * Phases: state | buffers | deploy | verify
 * Overall budget: CAP_DEPLOY_BUDGET_MIN (default 50) minutes.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const {
  Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, LAMPORTS_PER_SOL,
} = require("@solana/web3.js");
const bs58 = require("bs58");
const { rpcMethod, probeOnce, sleep } = require("./direct-rpc.cjs");
const L = require("../lib.cjs");

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const RENT_SYSVAR = new PublicKey("SysvarRent111111111111111111111111111111111");
const CLOCK_SYSVAR = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const BUFFER_METADATA = 37;
const CHUNK = 1000;
const STATE_PATH = path.join(__dirname, "..", ".relay", "deploy-state.json");
const DEADLINE = Date.now() + (parseInt(process.env.CAP_DEPLOY_BUDGET_MIN || "50", 10) * 60_000);

function loadState() { try { return JSON.parse(fs.readFileSync(STATE_PATH, "utf8")); } catch (_) { return {}; } }
function saveState(s) { fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }
function u32le(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function ts() { return new Date().toISOString(); }

async function waitForEgress(label) {
  let n = 0;
  while (Date.now() < DEADLINE) {
    n++;
    if (await probeOnce()) { console.log(`egress up (${label}, probe ${n}) ${ts()}`); return true; }
    await sleep(5000);
  }
  console.log(`egress budget exhausted waiting (${label})`);
  return false;
}

async function latestBlockhash() {
  const r = await rpcMethod("getLatestBlockhash", [{ commitment: "confirmed" }], 90000);
  return r.value.blockhash;
}

async function sendSigned(tx, { skipPreflight = false } = {}) {
  const raw = tx.serialize();
  if (raw.length > 1232) throw new Error(`tx too large ${raw.length}`);
  return rpcMethod("sendTransaction", [raw.toString("base64"), { encoding: "base64", skipPreflight, preflightCommitment: "confirmed" }], 60000);
}

async function confirmSigs(sigs, label, budgetMs = 100000) {
  const deadline = Date.now() + budgetMs;
  const done = new Map();
  while (Date.now() < deadline && done.size < sigs.length) {
    try {
      const st = await rpcMethod("getSignatureStatuses", [[...sigs], { searchTransactionHistory: true }], 45000);
      st.value.forEach((s, i) => {
        if (!s) return;
        if (s.err) done.set(sigs[i], { ok: false, err: s.err });
        else if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") done.set(sigs[i], { ok: true });
      });
    } catch (e) {
      console.log(`confirm ${label}: status read failed (${String(e.message).slice(0, 80)}), retrying`);
    }
    if (done.size < sigs.length) await sleep(1500);
  }
  const results = new Map();
  for (const sig of sigs) results.set(sig, done.get(sig) || { ok: false, err: "not landed in budget", status: null });
  console.log(`confirm ${label}: ${[...results.values()].filter((r) => r.ok).length}/${sigs.length} ok`);
  return results;
}

async function sendAndConfirm(tx, label, opts) {
  const sig = await sendSigned(tx, opts);
  const r = await confirmSigs([sig], label);
  const res = r.get(sig);
  if (!res.ok) throw new Error(`${label} failed sig=${sig} err=${JSON.stringify(res.err)}`);
  console.log(`${label} landed ${sig}`);
  return sig;
}

function buildTx(blockhash, feePayer, ixs, signers) {
  const tx = new Transaction({ recentBlockhash: blockhash, feePayer });
  ixs.forEach((ix) => tx.add(ix));
  tx.sign(...signers);
  return tx;
}

async function programInfo() {
  const guardId = L.guardId();
  const prog = await rpcMethod("getAccountInfo", [guardId.toBase58(), { encoding: "base64", commitment: "confirmed" }], 90000);
  if (!prog.value) throw new Error("program account missing");
  const data = Buffer.from(prog.value.data[0], "base64");
  const programdata = new PublicKey(data.subarray(4, 36));
  const pd = await rpcMethod("getAccountInfo", [programdata.toBase58(), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 64 } }], 90000);
  const pdData = Buffer.from(pd.value.data[0], "base64");
  const slot = Number(pdData.readBigUInt64LE(4));
  const authority = pdData[12] === 1 ? new PublicKey(pdData.subarray(13, 45)).toBase58() : null;
  return { guardId, programdata, slot, authority, executable: prog.value.executable };
}

async function listBuffers(spikePubkey) {
  const enumBytes = bs58.encode(Buffer.from([1, 0, 0, 0]));
  const accts = await rpcMethod("getProgramAccounts", [LOADER.toBase58(), {
    encoding: "base64", commitment: "confirmed",
    dataSlice: { offset: 0, length: 64 },
    filters: [
      { memcmp: { offset: 0, bytes: enumBytes } },
      { memcmp: { offset: 5, bytes: spikePubkey } },
    ],
  }], 120000);
  return accts.map((a) => {
    const d = Buffer.from(a.account.data[0], "base64");
    return { pubkey: a.pubkey, lamports: a.account.lamports, enumVal: d.readUInt32LE(0), authorityTag: d[4], authority: new PublicKey(d.subarray(5, 37)).toBase58() };
  });
}

async function spikeBalance(spike) {
  const bal = await rpcMethod("getBalance", [spike.publicKey.toBase58(), { commitment: "confirmed" }], 90000);
  return bal.value;
}

async function phaseState() {
  const spike = L.loadKeypair("spike-keypair.json");
  console.log("spike", spike.publicKey.toBase58(), ((await spikeBalance(spike)) / LAMPORTS_PER_SOL).toFixed(6), "SOL");
  const info = await programInfo();
  console.log("program", info.guardId.toBase58(), "programdata", info.programdata.toBase58(), "slot", info.slot, "authority", info.authority, "executable", info.executable);
  console.log("spike matches authority:", info.authority === spike.publicKey.toBase58());
  const buffers = await listBuffers(spike.publicKey.toBase58());
  console.log("buffers:", JSON.stringify(buffers, null, 2));
  const state = loadState();
  console.log("deploy-state:", JSON.stringify({ bufferPubkey: state.bufferPubkey, writtenCount: state.written ? Object.keys(state.written).length : 0, chunksTotal: state.chunksTotal, upgradeSig: state.upgradeSig }, null, 2));
}

async function closeBuffer(spike, pubkeyStr) {
  const ix = new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: new PublicKey(pubkeyStr), isSigner: false, isWritable: true },
      { pubkey: spike.publicKey, isSigner: false, isWritable: true },
      { pubkey: spike.publicKey, isSigner: true, isWritable: false },
    ],
    data: u32le(5),
  });
  const bh = await latestBlockhash();
  const tx = buildTx(bh, spike.publicKey, [ix], [spike]);
  await sendAndConfirm(tx, `close buffer ${pubkeyStr.slice(0, 8)}`);
}

async function phaseBuffers() {
  const spike = L.loadKeypair("spike-keypair.json");
  const state = loadState();
  const buffers = await listBuffers(spike.publicKey.toBase58());
  for (const b of buffers) {
    if (state.bufferPubkey && b.pubkey === state.bufferPubkey && !state.upgradeSig) {
      console.log("keeping deploy buffer", b.pubkey);
      continue;
    }
    console.log("closing buffer", b.pubkey, (b.lamports / LAMPORTS_PER_SOL).toFixed(4), "SOL");
    try { await closeBuffer(spike, b.pubkey); }
    catch (e) { console.log(`close buffer ${b.pubkey.slice(0, 8)} failed (${String(e.message).slice(0, 120)}), continuing`); }
  }
  console.log("spike SOL after buffer reclaim:", ((await spikeBalance(spike)) / LAMPORTS_PER_SOL).toFixed(6));
}

async function simulate(tx, label) {
  const raw = tx.serialize({ requireAllSignatures: false });
  const r = await rpcMethod("simulateTransaction", [raw.toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], 90000);
  console.log(`simulate ${label}: err=${JSON.stringify(r.value.err)} units=${r.value.unitsConsumed}`);
  if (r.value.err) console.log("logs:", JSON.stringify(r.value.logs || []).slice(0, 2000));
  return r.value;
}

function writeChunkIx(bufferKp, spike, so, idx) {
  const offset = idx * CHUNK;
  const bytes = so.subarray(offset, Math.min(offset + CHUNK, so.length));
  const lenBuf = Buffer.alloc(8); lenBuf.writeBigUInt64LE(BigInt(bytes.length));
  return new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
      { pubkey: spike.publicKey, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([u32le(1), u32le(offset), lenBuf, bytes]),
  });
}

/** Read buffer bytes back in slices; return list of chunk idxs that mismatch. */
async function mismatchedChunks(bufferPubkey, so) {
  const SLICE = 32768;
  const bad = new Set();
  for (let off = 0; off < so.length; off += SLICE) {
    const len = Math.min(SLICE, so.length - off);
    const r = await rpcMethod("getAccountInfo", [bufferPubkey, {
      encoding: "base64", commitment: "confirmed",
      dataSlice: { offset: BUFFER_METADATA + off, length: len },
    }], 120000);
    if (!r.value) throw new Error("buffer account missing during verify");
    const got = Buffer.from(r.value.data[0], "base64");
    const want = so.subarray(off, off + len);
    if (got.length !== want.length || !got.equals(want)) {
      for (let i = off; i < off + len; i += CHUNK) bad.add(Math.floor(i / CHUNK));
    }
  }
  return [...bad].sort((a, b) => a - b);
}

async function phaseDeploy() {
  const spike = L.loadKeypair("spike-keypair.json");
  const guardId = L.guardId();
  const state = loadState();
  if (fs.existsSync(path.join(L.APP, "guard-v2-live.json"))) { console.log("guard-v2-live.json exists; deploy already done"); return; }

  const soB64 = fs.readFileSync(path.join(L.ROOT, "artifacts", "sbpfv3", "capmarkets.so.b64"), "utf8");
  const so = Buffer.from(soB64, "base64");
  const expectedSha = fs.readFileSync(path.join(L.ROOT, "artifacts", "sbpfv3", "sha256.txt"), "utf8").trim().split(/\s+/)[0];
  const actualSha = crypto.createHash("sha256").update(so).digest("hex");
  console.log("artifact sha", actualSha, "match:", actualSha === expectedSha, "len", so.length);
  if (actualSha !== expectedSha) throw new Error("ARTIFACT_SHA_MISMATCH");
  const eFlags = so.readUInt32LE(48);
  console.log("e_flags", "0x" + eFlags.toString(16));
  if (eFlags === 0) throw new Error("ARTIFACT_STILL_SBPFV0");

  if (!(await waitForEgress("deploy start"))) { saveState(state); process.exit(1); }

  const info = await programInfo();
  console.log("programdata slot before:", info.slot, "authority:", info.authority);
  if (info.authority !== spike.publicKey.toBase58()) throw new Error("AUTHORITY_MISMATCH");
  state.prevSlot = info.slot;
  state.programdata = info.programdata.toBase58();

  const space = BUFFER_METADATA + so.length;
  const rent = await rpcMethod("getMinimumBalanceForRentExemption", [space, { commitment: "confirmed" }], 90000);
  const bal = await spikeBalance(spike);
  console.log(`buffer space=${space} rent=${(rent / LAMPORTS_PER_SOL).toFixed(4)} SOL spike=${(bal / LAMPORTS_PER_SOL).toFixed(6)} SOL`);

  const bufferKp = L.loadOrCreateKeypair("buffer-keypair.json");
  state.bufferPubkey = bufferKp.publicKey.toBase58();
  const existing = await rpcMethod("getAccountInfo", [state.bufferPubkey, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 64 } }], 90000);
  if (!existing.value) {
    if (bal < rent + 50_000_000) {
      console.log(`INSUFFICIENT_SOL spike=${bal / LAMPORTS_PER_SOL} need=${(rent + 50_000_000) / LAMPORTS_PER_SOL}`);
      saveState(state);
      process.exit(5);
    }
    const createIx = SystemProgram.createAccount({
      fromPubkey: spike.publicKey, newAccountPubkey: bufferKp.publicKey,
      lamports: rent, space, programId: LOADER,
    });
    const initIx = new TransactionInstruction({
      programId: LOADER,
      keys: [
        { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
        { pubkey: spike.publicKey, isSigner: true, isWritable: false },
      ],
      data: u32le(0),
    });
    const bh = await latestBlockhash();
    const tx = buildTx(bh, spike.publicKey, [createIx, initIx], [spike, bufferKp]);
    const sim = await simulate(tx, "create+init buffer");
    if (sim.err) throw new Error("buffer create simulation failed");
    state.createdSig = await sendAndConfirm(tx, "create+init buffer");
    state.written = {};
  } else {
    console.log("buffer account exists, lamports", existing.value.lamports);
    state.written = state.written || {};
  }
  saveState(state);

  const chunksTotal = Math.ceil(so.length / CHUNK);
  state.chunksTotal = chunksTotal;
  console.log(`chunks total=${chunksTotal} already written=${Object.keys(state.written).length}`);

  // Chunk write loop: small batches, fresh blockhash each batch, any
  // failure saves state and loops (next egress flicker resumes).
  let firstWriteSimulated = Object.keys(state.written).length > 0;
  while (Object.keys(state.written).length < chunksTotal) {
    if (Date.now() >= DEADLINE) { saveState(state); console.log("BUDGET_EXHAUSTED during chunk writes; state saved for next run"); process.exit(1); }
    try {
      const missing = [];
      for (let i = 0; i < chunksTotal; i++) if (!state.written[i]) missing.push(i);
      const batch = missing.slice(0, 4);
      const bh = await latestBlockhash();
      const sigs = [];
      const sigToIdx = new Map();
      for (const idx of batch) {
        const tx = buildTx(bh, spike.publicKey, [writeChunkIx(bufferKp, spike, so, idx)], [spike]);
        if (!firstWriteSimulated) {
          const sim = await simulate(tx, "first buffer write");
          if (sim.err) throw new Error("first write simulation failed");
          firstWriteSimulated = true;
        }
        const sig = await sendSigned(tx, { skipPreflight: true });
        sigs.push(sig);
        sigToIdx.set(sig, idx);
        console.log(`write chunk ${idx} sent ${sig.slice(0, 12)}`);
      }
      const results = await confirmSigs(sigs, `writes ${batch.join(",")}`);
      for (const [sig, idx] of sigToIdx) {
        const r = results.get(sig);
        if (r && r.ok) state.written[idx] = sig;
        else console.log(`chunk ${idx} not confirmed (${JSON.stringify(r && r.err)}), will resend`);
      }
      saveState(state);
      console.log(`written ${Object.keys(state.written).length}/${chunksTotal} ${ts()}`);
    } catch (e) {
      saveState(state);
      console.log(`chunk batch failed (${String(e.message).slice(0, 160)}); waiting for egress and resuming`);
      if (!(await waitForEgress("chunk resume"))) { saveState(state); process.exit(1); }
    }
  }

  // Verify buffer bytes on-chain; rewrite any mismatched chunks.
  for (let round = 1; round <= 5; round++) {
    const bad = await mismatchedChunks(state.bufferPubkey, so);
    console.log(`buffer verify round ${round}: ${bad.length} mismatched chunks`);
    if (bad.length === 0) break;
    if (round === 5) throw new Error("BUFFER_VERIFY_FAILED after rewrites");
    for (const idx of bad) delete state.written[idx];
    saveState(state);
    // Rewrite mismatches in small batches
    while (bad.some((i) => !state.written[i])) {
      if (Date.now() >= DEADLINE) { saveState(state); console.log("BUDGET_EXHAUSTED during verify rewrites"); process.exit(1); }
      try {
        const batch = bad.filter((i) => !state.written[i]).slice(0, 4);
        const bh = await latestBlockhash();
        const sigs = []; const sigToIdx = new Map();
        for (const idx of batch) {
          const tx = buildTx(bh, spike.publicKey, [writeChunkIx(bufferKp, spike, so, idx)], [spike]);
          const sig = await sendSigned(tx, { skipPreflight: true });
          sigs.push(sig); sigToIdx.set(sig, idx);
        }
        const results = await confirmSigs(sigs, `rewrite ${batch.join(",")}`);
        for (const [sig, idx] of sigToIdx) { const r = results.get(sig); if (r && r.ok) state.written[idx] = sig; }
        saveState(state);
      } catch (e) {
        saveState(state);
        console.log(`rewrite batch failed (${String(e.message).slice(0, 160)}); resuming`);
        if (!(await waitForEgress("rewrite resume"))) { saveState(state); process.exit(1); }
      }
    }
  }
  console.log("buffer verified byte-identical to artifact");

  // Upgrade (retry with fresh blockhash through flickers)
  const upgradeIx = new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: info.programdata, isSigner: false, isWritable: true },
      { pubkey: guardId, isSigner: false, isWritable: true },
      { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
      { pubkey: spike.publicKey, isSigner: false, isWritable: true },
      { pubkey: RENT_SYSVAR, isSigner: false, isWritable: false },
      { pubkey: CLOCK_SYSVAR, isSigner: false, isWritable: false },
      { pubkey: spike.publicKey, isSigner: true, isWritable: false },
    ],
    data: u32le(3),
  });
  let upgraded = false;
  while (!upgraded) {
    if (Date.now() >= DEADLINE) { saveState(state); console.log("BUDGET_EXHAUSTED before upgrade tx; buffer fully written and verified, next run upgrades"); process.exit(1); }
    try {
      const bh = await latestBlockhash();
      const upTx = buildTx(bh, spike.publicKey, [upgradeIx], [spike]);
      const sim = await simulate(upTx, "upgrade");
      if (sim.err) throw new Error("upgrade simulation failed");
      state.upgradeSig = await sendAndConfirm(upTx, "upgrade");
      upgraded = true;
    } catch (e) {
      if (String(e.message).includes("simulation failed")) throw e;
      console.log(`upgrade attempt failed (${String(e.message).slice(0, 160)}); checking if it landed anyway`);
      try {
        const after = await programInfo();
        if (after.slot > info.slot) { console.log("upgrade landed (slot advanced) despite error path"); upgraded = true; break; }
      } catch (_) { /* still down */ }
      if (!(await waitForEgress("upgrade resume"))) { saveState(state); process.exit(1); }
    }
  }
  saveState(state);

  const after = await programInfo();
  console.log("programdata slot after:", after.slot, "prev:", info.slot);
  if (after.slot <= info.slot) throw new Error("SLOT_NOT_ADVANCED");
  state.newSlot = after.slot;
  saveState(state);
  fs.writeFileSync(path.join(L.APP, "guard-v2-live.json"), JSON.stringify({
    live: true, programId: guardId.toBase58(), when: new Date().toISOString(),
    artifactSha256: actualSha, eFlags: "0x" + eFlags.toString(16),
    upgradeSig: state.upgradeSig || null, programdataSlot: after.slot, via: "direct-rpc-resumable",
  }) + "\n");
  console.log("GUARD V2 LIVE");
}

async function phaseVerify() {
  const info = await programInfo();
  console.log(JSON.stringify({ guardId: info.guardId.toBase58(), programdata: info.programdata.toBase58(), slot: info.slot, authority: info.authority, executable: info.executable }, null, 2));
  const marker = path.join(L.APP, "guard-v2-live.json");
  console.log("marker:", fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "absent");
}

const phase = process.argv[2];
({ state: phaseState, buffers: phaseBuffers, deploy: phaseDeploy, verify: phaseVerify })[phase]()
  .catch((e) => { console.error("DIRECT-DEPLOY FAILED:", e.message || e); process.exit(1); });
