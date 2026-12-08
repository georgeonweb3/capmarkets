/**
 * relay-deploy.cjs — guard v2 upgrade over the mailbox RPC relay.
 * Manual BPFLoaderUpgradeable flow (create buffer, write chunks,
 * upgrade) with locally signed transactions; only signed txs and
 * public account reads cross the relay. Devnet only. Idempotent via
 * app/.relay/deploy-state.json + on-chain checks.
 *
 * Phases: state | consolidate | buffers | deploy | verify
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const {
  Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, LAMPORTS_PER_SOL,
} = require("@solana/web3.js");
const bs58 = require("bs58");
const { rpcMethod, sleep } = require("./mailbox.cjs");
const L = require("../lib.cjs");

const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const RENT_SYSVAR = new PublicKey("SysvarRent111111111111111111111111111111111");
const CLOCK_SYSVAR = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const BUFFER_METADATA = 37;
const CHUNK = 1000;
const STATE_PATH = path.join(__dirname, "..", ".relay", "deploy-state.json");

function loadState() { try { return JSON.parse(fs.readFileSync(STATE_PATH, "utf8")); } catch (_) { return {}; } }
function saveState(s) { fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }
function u32le(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }

async function latestBlockhash() {
  const r = await rpcMethod("getLatestBlockhash", [{ commitment: "confirmed" }]);
  return r.value.blockhash;
}

async function sendSigned(tx, { skipPreflight = false } = {}) {
  const raw = tx.serialize();
  if (raw.length > 1232) throw new Error(`tx too large ${raw.length}`);
  return rpcMethod("sendTransaction", [raw.toString("base64"), { encoding: "base64", skipPreflight, preflightCommitment: "confirmed" }]);
}

async function confirmSigs(sigs, label) {
  const pending = new Map(sigs.map((s) => [s, null]));
  for (let round = 0; round < 40 && pending.size; round++) {
    const st = await rpcMethod("getSignatureStatuses", [[...pending.keys()], { searchTransactionHistory: true }]);
    st.value.forEach((s, i) => {
      const sig = [...pending.keys()][i];
      if (!s) return;
      if (s.err) pending.set(sig, { ok: false, err: s.err });
      else if (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized") pending.set(sig, { ok: true });
    });
    for (const [sig, v] of [...pending]) if (v) pending.delete(sig);
    if (pending.size) await sleep(1000);
  }
  const results = new Map();
  const st = await rpcMethod("getSignatureStatuses", [sigs, { searchTransactionHistory: true }]);
  st.value.forEach((s, i) => {
    results.set(sigs[i], s ? { ok: !s.err && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"), err: s.err || null, status: s.confirmationStatus } : { ok: false, err: "not landed", status: null });
  });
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
  const prog = await rpcMethod("getAccountInfo", [guardId.toBase58(), { encoding: "base64", commitment: "confirmed" }]);
  if (!prog.value) throw new Error("program account missing");
  const data = Buffer.from(prog.value.data[0], "base64");
  const programdata = new PublicKey(data.subarray(4, 36));
  const pd = await rpcMethod("getAccountInfo", [programdata.toBase58(), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 64 } }]);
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
  }]);
  return accts.map((a) => {
    const d = Buffer.from(a.account.data[0], "base64");
    return { pubkey: a.pubkey, lamports: a.account.lamports, enumVal: d.readUInt32LE(0), authorityTag: d[4], authority: new PublicKey(d.subarray(5, 37)).toBase58() };
  });
}

async function phaseState() {
  const spike = L.loadKeypair("spike-keypair.json");
  const wallets = ["spike-keypair.json", "agent-keypair.json", "tilt-keypair.json",
    "arena-momentum-keypair.json", "arena-contrarian-keypair.json", "arena-value-keypair.json", "arena-tilt2-keypair.json",
    "test-trader-keypair.json", "test-trader2-keypair.json"];
  const pubs = [];
  for (const f of wallets) {
    if (!fs.existsSync(path.join(L.APP, f))) { console.log(f, "absent"); continue; }
    const kp = L.loadKeypair(f);
    pubs.push({ f, pubkey: kp.publicKey.toBase58() });
  }
  const infos = await rpcMethod("getMultipleAccounts", [pubs.map((p) => p.pubkey), { commitment: "confirmed" }]);
  pubs.forEach((p, i) => {
    const v = infos.value[i];
    console.log(p.f, p.pubkey, v ? (v.lamports / LAMPORTS_PER_SOL).toFixed(4) + " SOL" : "no account");
  });
  const info = await programInfo();
  console.log("program", info.guardId.toBase58(), "programdata", info.programdata.toBase58(), "slot", info.slot, "authority", info.authority, "executable", info.executable);
  console.log("spike matches authority:", info.authority === spike.publicKey.toBase58());
  const buffers = await listBuffers(spike.publicKey.toBase58());
  console.log("buffers:", JSON.stringify(buffers, null, 2));
  const state = loadState();
  state.prevSlot = info.slot;
  state.programdata = info.programdata.toBase58();
  saveState(state);
  return { spike, info, buffers };
}

async function phaseConsolidate() {
  const spike = L.loadKeypair("spike-keypair.json");
  const sources = [
    ["agent-keypair.json", 0.02], ["tilt-keypair.json", 0.02],
    ["arena-momentum-keypair.json", 0.05], ["arena-contrarian-keypair.json", 0.05],
    ["arena-value-keypair.json", 0.05], ["arena-tilt2-keypair.json", 0.05],
    ["test-trader-keypair.json", 0.002], ["test-trader2-keypair.json", 0.002],
  ];
  for (const [f, keepSol] of sources) {
    if (!fs.existsSync(path.join(L.APP, f))) continue;
    const kp = L.loadKeypair(f);
    const bal = await rpcMethod("getBalance", [kp.publicKey.toBase58(), { commitment: "confirmed" }]);
    const lamports = bal.value;
    const keep = Math.round(keepSol * LAMPORTS_PER_SOL);
    console.log(f, (lamports / LAMPORTS_PER_SOL).toFixed(4), "SOL");
    if (lamports > keep + 5000) {
      const bh = await latestBlockhash();
      const tx = buildTx(bh, kp.publicKey, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: spike.publicKey, lamports: lamports - keep })], [kp]);
      await sendAndConfirm(tx, `consolidate ${f}`);
    }
  }
  const bal = await rpcMethod("getBalance", [spike.publicKey.toBase58(), { commitment: "confirmed" }]);
  console.log("spike SOL:", (bal.value / LAMPORTS_PER_SOL).toFixed(4));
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
    const ix = new TransactionInstruction({
      programId: LOADER,
      keys: [
        { pubkey: new PublicKey(b.pubkey), isSigner: false, isWritable: true },
        { pubkey: spike.publicKey, isSigner: false, isWritable: true },
        { pubkey: spike.publicKey, isSigner: true, isWritable: false },
      ],
      data: u32le(5),
    });
    const bh = await latestBlockhash();
    const tx = buildTx(bh, spike.publicKey, [ix], [spike]);
    await sendAndConfirm(tx, `close buffer ${b.pubkey.slice(0, 8)}`);
  }
  const bal = await rpcMethod("getBalance", [spike.publicKey.toBase58(), { commitment: "confirmed" }]);
  console.log("spike SOL after buffer reclaim:", (bal.value / LAMPORTS_PER_SOL).toFixed(4));
}

async function simulate(tx, label) {
  const raw = tx.serialize({ requireAllSignatures: false });
  const r = await rpcMethod("simulateTransaction", [raw.toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }]);
  console.log(`simulate ${label}: err=${JSON.stringify(r.value.err)} units=${r.value.unitsConsumed}`);
  if (r.value.err) console.log("logs:", JSON.stringify(r.value.logs || []).slice(0, 2000));
  return r.value;
}

async function phaseDeploy() {
  const spike = L.loadKeypair("spike-keypair.json");
  const guardId = L.guardId();
  const state = loadState();
  if (fs.existsSync(path.join(L.APP, "guard-v2-live.json"))) { console.log("guard-v2-live.json exists; deploy already done"); return; }

  // Stage + verify artifact (same checks as chain-fix4-from-artifact.sh)
  const soB64 = fs.readFileSync(path.join(L.ROOT, "artifacts", "sbpfv3", "capmarkets.so.b64"), "utf8");
  const so = Buffer.from(soB64, "base64");
  const expectedSha = fs.readFileSync(path.join(L.ROOT, "artifacts", "sbpfv3", "sha256.txt"), "utf8").trim().split(/\s+/)[0];
  const actualSha = crypto.createHash("sha256").update(so).digest("hex");
  console.log("artifact sha", actualSha, "match:", actualSha === expectedSha, "len", so.length);
  if (actualSha !== expectedSha) throw new Error("ARTIFACT_SHA_MISMATCH");
  const eFlags = so.readUInt32LE(48);
  console.log("e_flags", "0x" + eFlags.toString(16));
  if (eFlags === 0) throw new Error("ARTIFACT_STILL_SBPFV0");

  const info = await programInfo();
  console.log("programdata slot before:", info.slot, "authority:", info.authority);
  if (info.authority !== spike.publicKey.toBase58()) throw new Error("AUTHORITY_MISMATCH");
  state.prevSlot = info.slot;
  state.programdata = info.programdata.toBase58();

  const space = BUFFER_METADATA + so.length;
  const rent = await rpcMethod("getMinimumBalanceForRentExemption", [space, { commitment: "confirmed" }]);
  const bal = (await rpcMethod("getBalance", [spike.publicKey.toBase58(), { commitment: "confirmed" }])).value;
  console.log(`buffer space=${space} rent=${(rent / LAMPORTS_PER_SOL).toFixed(4)} SOL spike=${(bal / LAMPORTS_PER_SOL).toFixed(4)} SOL`);

  // Buffer keypair (persisted; gitignored *-keypair.json)
  const bufferKp = L.loadOrCreateKeypair("buffer-keypair.json");
  state.bufferPubkey = bufferKp.publicKey.toBase58();
  const existing = await rpcMethod("getAccountInfo", [state.bufferPubkey, { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 64 } }]);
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

  // Write chunks
  const chunksTotal = Math.ceil(so.length / CHUNK);
  state.chunksTotal = chunksTotal;
  console.log(`chunks total=${chunksTotal} already written=${Object.keys(state.written).length}`);
  let firstWriteSimulated = false;
  while (Object.keys(state.written).length < chunksTotal) {
    const missing = [];
    for (let i = 0; i < chunksTotal; i++) if (!state.written[i]) missing.push(i);
    const batch = missing.slice(0, 6);
    const bh = await latestBlockhash();
    const sigs = [];
    const sigToIdx = new Map();
    for (const idx of batch) {
      const offset = idx * CHUNK;
      const bytes = so.subarray(offset, Math.min(offset + CHUNK, so.length));
      const lenBuf = Buffer.alloc(8); lenBuf.writeBigUInt64LE(BigInt(bytes.length));
      const ix = new TransactionInstruction({
        programId: LOADER,
        keys: [
          { pubkey: bufferKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: spike.publicKey, isSigner: true, isWritable: false },
        ],
        data: Buffer.concat([u32le(1), u32le(offset), lenBuf, bytes]),
      });
      const tx = buildTx(bh, spike.publicKey, [ix], [spike]);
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
    console.log(`written ${Object.keys(state.written).length}/${chunksTotal}`);
  }

  // Upgrade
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
  const bh = await latestBlockhash();
  const upTx = buildTx(bh, spike.publicKey, [upgradeIx], [spike]);
  const sim = await simulate(upTx, "upgrade");
  if (sim.err) throw new Error("upgrade simulation failed");
  state.upgradeSig = await sendAndConfirm(upTx, "upgrade");
  saveState(state);

  const after = await programInfo();
  console.log("programdata slot after:", after.slot, "prev:", info.slot);
  if (after.slot <= info.slot) throw new Error("SLOT_NOT_ADVANCED");
  state.newSlot = after.slot;
  saveState(state);
  fs.writeFileSync(path.join(L.APP, "guard-v2-live.json"), JSON.stringify({
    live: true, programId: guardId.toBase58(), when: new Date().toISOString(),
    artifactSha256: actualSha, eFlags: "0x" + eFlags.toString(16),
    upgradeSig: state.upgradeSig, programdataSlot: after.slot, via: "mailbox-relay",
  }) + "\n");
  console.log("GUARD V2 LIVE");
}

async function phaseVerify() {
  const info = await programInfo();
  console.log(JSON.stringify(info, null, 2));
  const marker = path.join(L.APP, "guard-v2-live.json");
  console.log("marker:", fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "absent");
}

const phase = process.argv[2];
({ state: phaseState, consolidate: phaseConsolidate, buffers: phaseBuffers, deploy: phaseDeploy, verify: phaseVerify })[phase]()
  .catch((e) => { console.error("RELAY-DEPLOY FAILED:", e.message || e); process.exit(1); });
