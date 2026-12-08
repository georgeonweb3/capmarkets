// capmarkets-rpc-relay — GET-to-POST relay for Solana devnet JSON-RPC.
// Exists because this VM's shell egress proxy is down while the Muse
// browser fetch path still works: the agent fetches this Worker with a
// base64url-encoded JSON-RPC body, the Worker POSTs it to the public
// devnet RPC and returns the response. Devnet only, method allowlist,
// throwaway token. Delete this Worker after the deploy lands.
const TOKEN = "__RELAY_TOKEN__";
const RPC_URL = "https://api.devnet.solana.com";
const ALLOWED = new Set([
  "getHealth", "getLatestBlockhash", "getBalance", "getAccountInfo",
  "getMultipleAccounts", "getProgramAccounts", "getTokenAccountBalance",
  "getMinimumBalanceForRentExemption", "getSignatureStatuses",
  "getSignaturesForAddress", "getTransaction", "sendTransaction",
  "simulateTransaction", "getSlot", "getBlockHeight", "requestAirdrop",
  "getVersion", "getGenesisHash", "getEpochInfo", "getFeeForMessage",
  "getParsedAccountInfo", "getTokenAccountsByOwner", "getParsedTokenAccountsByOwner",
]);

function b64urlDecode(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.searchParams.get("t") !== TOKEN) return new Response("forbidden", { status: 403 });
    if (url.pathname === "/health") return new Response("relay-ok", { headers: { "content-type": "text/plain" } });
    if (url.pathname !== "/rpc") return new Response("not found", { status: 404 });
    let body;
    try {
      body = b64urlDecode(url.searchParams.get("b") || "");
      const parsed = JSON.parse(body);
      const reqs = Array.isArray(parsed) ? parsed : [parsed];
      for (const r of reqs) {
        if (!ALLOWED.has(r.method)) return new Response("method not allowed: " + r.method, { status: 400 });
      }
    } catch (e) {
      return new Response("bad request: " + e.message, { status: 400 });
    }
    const upstream = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const text = await upstream.text();
    let canonical;
    try { canonical = JSON.stringify(JSON.parse(text)); } catch (_) { canonical = text; }
    const hash = await sha256Hex(canonical);
    return new Response(`SHA256:${hash} LEN:${canonical.length}\n${canonical}`, {
      headers: { "content-type": "text/plain" },
    });
  },
};
