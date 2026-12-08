/**
 * mailbox.cjs — JSON-RPC over a filesystem mailbox, pumped by the agent
 * through the capmarkets-rpc-relay Worker (see worker.js). Lets the
 * existing devnet scripts run unchanged while shell egress is down:
 * their Connection fetch writes req-<seq>.json, the agent fetches the
 * relay URL and writes res-<seq>.json, the fetch resolves.
 *
 * One relay script at a time. Devnet only. Signed transactions are
 * public data; no keypair material ever enters the mailbox (signing
 * happens inside web3.js before sendTransaction reaches the shim).
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Connection } = require("@solana/web3.js");

const DIR = path.join(__dirname, "..", ".relay");
fs.mkdirSync(DIR, { recursive: true });
const COUNTER = path.join(DIR, "seq.txt");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function nextSeq() {
  let n = 0;
  try { n = parseInt(fs.readFileSync(COUNTER, "utf8"), 10) || 0; } catch (_) {}
  n += 1;
  fs.writeFileSync(COUNTER, String(n));
  return n;
}

function b64url(s) {
  return Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function relayBase() {
  return fs.readFileSync(path.join(DIR, "url.txt"), "utf8").trim();
}
function relayToken() {
  return fs.readFileSync(path.join(DIR, "token"), "utf8").trim();
}

/** Raw JSON-RPC call through the mailbox. Returns the parsed response. */
async function rpc(bodyObj, timeoutMs = 900_000) {
  const seq = nextSeq();
  const body = JSON.stringify(bodyObj);
  const req = {
    seq,
    when: new Date().toISOString(),
    method: Array.isArray(bodyObj) ? bodyObj.map((r) => r.method) : bodyObj.method,
    url: `${relayBase()}/rpc?t=${relayToken()}&b=${b64url(body)}`,
    body,
  };
  fs.writeFileSync(path.join(DIR, `req-${seq}.json`), JSON.stringify(req));
  const resPath = path.join(DIR, `res-${seq}.json`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(resPath)) {
      const res = JSON.parse(fs.readFileSync(resPath, "utf8"));
      return res.response;
    }
    await sleep(500);
  }
  throw new Error(`mailbox timeout seq=${seq} method=${req.method}`);
}

async function rpcMethod(method, params, timeoutMs) {
  const res = await rpc({ jsonrpc: "2.0", id: 1, method, params }, timeoutMs);
  if (res.error) {
    const e = new Error(`${method} RPC error: ${JSON.stringify(res.error).slice(0, 300)}`);
    e.rpcError = res.error;
    throw e;
  }
  return res.result;
}

/** fetch() shim compatible with @solana/web3.js Connection. */
async function mailboxFetch(_url, opts = {}) {
  const bodyObj = JSON.parse(opts.body);
  const response = await rpc(bodyObj);
  const text = JSON.stringify(response);
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: async () => JSON.parse(text),
    text: async () => text,
  };
}

function makeRelayConnection(commitment = "confirmed") {
  return new Connection("http://127.0.0.1:8899", {
    commitment,
    fetch: mailboxFetch,
    wsEndpoint: "ws://127.0.0.1:8900",
    disableRetryOnRateLimit: true,
  });
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

module.exports = { DIR, rpc, rpcMethod, mailboxFetch, makeRelayConnection, sha256Hex, sleep };
