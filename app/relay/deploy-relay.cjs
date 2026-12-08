/**
 * deploy-relay.cjs — deploy the capmarkets-rpc-relay Worker through the
 * Cloudflare connector (server-side route, independent of shell egress)
 * and record its URL in app/.relay/url.txt. Token lives only in
 * app/.relay/token (mode 600, gitignored) and inside the Worker.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const DIR = path.join(__dirname, "..", ".relay");
fs.mkdirSync(DIR, { recursive: true });
const tokenPath = path.join(DIR, "token");
if (!fs.existsSync(tokenPath)) {
  fs.writeFileSync(tokenPath, crypto.randomBytes(12).toString("hex"), { mode: 0o600 });
}
const token = fs.readFileSync(tokenPath, "utf8").trim();
const workerCode = fs.readFileSync(path.join(__dirname, "worker.js"), "utf8").replace("__RELAY_TOKEN__", token);

const code = `async () => {
  const workerCode = ${JSON.stringify(workerCode)};
  const metadata = { main_module: "worker.js", compatibility_date: "2026-01-01" };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("worker.js", new Blob([workerCode], { type: "application/javascript+module" }), "worker.js");
  const put = await cloudflare.request({ method: "PUT", path: \`/accounts/\${accountId}/workers/scripts/capmarkets-rpc-relay\`, body: form });
  const sub = await cloudflare.request({ method: "POST", path: \`/accounts/\${accountId}/workers/scripts/capmarkets-rpc-relay/subdomain\`, body: { enabled: true } });
  return { putSuccess: put.success, putId: put.result && put.result.id, subSuccess: sub.success, subResult: sub.result };
}`;

const r = spawnSync("/opt/hatch/bin/cloudflare", ["execute", "--arguments-json", JSON.stringify({ code })], {
  encoding: "utf8", timeout: 1_200_000, maxBuffer: 4 * 1024 * 1024,
});
console.log("exit", r.status);
const out = (r.stdout || "") + (r.stderr || "");
console.log(out.slice(0, 3000));
if (r.status !== 0) process.exit(1);
fs.writeFileSync(path.join(DIR, "url.txt"), "https://capmarkets-rpc-relay.george-fetch.workers.dev");
console.log("url recorded: https://capmarkets-rpc-relay.george-fetch.workers.dev");
