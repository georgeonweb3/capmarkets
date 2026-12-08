/**
 * direct-rpc.cjs — JSON-RPC to devnet with per-call retry riding egress
 * flickers. Same rpcMethod/sleep surface as mailbox.cjs so the resumable
 * deploy logic can run over direct RPC while the relay Worker card is
 * pending. Devnet only. No keypair material here.
 */
"use strict";

const RPC_URL = "https://api.devnet.solana.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcOnce(bodyObj, fetchTimeoutMs = 90000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), fetchTimeoutMs);
  try {
    const res = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(bodyObj),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Retry network/HTTP failures until budgetMs; RPC errors throw at once. */
async function rpcMethod(method, params, budgetMs = 120000) {
  const deadline = Date.now() + budgetMs;
  let lastErr = null;
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt++;
    try {
      const res = await rpcOnce({ jsonrpc: "2.0", id: 1, method, params });
      if (res.error) {
        const e = new Error(`${method} RPC error: ${JSON.stringify(res.error).slice(0, 300)}`);
        e.rpcError = res.error;
        e.isRpcError = true;
        throw e;
      }
      return res.result;
    } catch (e) {
      if (e.isRpcError) throw e;
      lastErr = e;
      if (attempt === 1 || attempt % 10 === 0) {
        console.log(`rpc ${method} attempt ${attempt} failed (${String(e.message || e).slice(0, 80)}), retrying`);
      }
      await sleep(3000);
    }
  }
  throw new Error(`${method} network budget exhausted: ${lastErr && lastErr.message}`);
}

/** Single health probe, no retry. */
async function probeOnce() {
  try {
    const r = await rpcOnce({ jsonrpc: "2.0", id: 1, method: "getHealth" }, 90000);
    return r.result === "ok";
  } catch (_) {
    return false;
  }
}

module.exports = { rpcMethod, probeOnce, sleep, RPC_URL };
