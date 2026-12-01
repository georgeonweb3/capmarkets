// Fetch real receipts for the demo video: live market prices + refusal tx logs.
const { Connection, PublicKey } = require('@solana/web3.js');
const { priceFromReserves } = require('@pm-amm/sdk');
const fs = require('fs');

const RPC = 'https://api.devnet.solana.com';
const markets = JSON.parse(fs.readFileSync(__dirname + '/markets.json', 'utf8')).markets;
const REFUSAL = '5fKgWWkdBw7dyQBqcYBfU3Ga38ERBxxKY55uirCsNjiotUjDDP8AzW1kU4JmA88CxyA3cLgLb9v4aBTToe3pPDGD';
const LANDED = 'NwUeXY9qH58bhpvhB8k34eUpaUqsUEc5zNzoxe5aGXggr5zTYVfpvJDaUVbWuybBPxgcdwK5aev8tcSwU5f3C7m';

function u64(d, o) { return Number(d.readBigUInt64LE(o)); }
function i64(d, o) { return Number(d.readBigInt64LE(o)); }
function f64(d, o) { return d.readDoubleLE(o); }

async function main() {
  const c = new Connection(RPC, 'confirmed');
  const out = { capturedAt: new Date().toISOString(), markets: [] };
  for (const m of markets) {
    const info = await c.getAccountInfo(new PublicKey(m.marketPda));
    const d = info.data;
    // Market account layout (from SDK IDL): discriminator 8, id u64, creator 32, collateral_mint 32,
    // yes_mint 32, no_mint 32, vault 32, ... parse reserves via known offsets used by SDK fetchMarket alternative:
    // Use SDK's market fetch if available.
    out.markets.push({ question: m.name, market: m.marketPda, rawLen: d.length });
  }
  // Prefer SDK fetch for reserves
  const sdk = require('@pm-amm/sdk');
  const client = sdk.createClient ? sdk.createClient(c) : null;
  for (const m of out.markets) {
    try {
      const mk = client && client.fetchMarket ? await client.fetchMarket(new PublicKey(m.marketPda)) : null;
      if (mk) {
        const now = Math.floor(Date.now() / 1000);
        const p = priceFromReserves({
          x: Number(mk.xReserve ?? mk.x_reserve), y: Number(mk.yReserve ?? mk.y_reserve),
          lZero: Number(mk.lZero ?? mk.l_zero), endTs: Number(mk.endTs ?? mk.end_ts),
          lastAccrualTs: Number(mk.lastAccrualTs ?? mk.last_accrual_ts), now,
        });
        m.yesPrice = p; m.endTs = Number(mk.endTs ?? mk.end_ts);
      }
    } catch (e) { m.priceError = String(e.message || e).slice(0, 120); }
  }
  const tx = await c.getTransaction(REFUSAL, { maxSupportedTransactionVersion: 0 });
  out.refusal = {
    sig: REFUSAL,
    err: JSON.stringify(tx.meta.err),
    logs: (tx.meta.logMessages || []).filter(l => /CapExceeded|AnchorError|invoke|consumed/.test(l)).slice(0, 6),
  };
  const tx2 = await c.getTransaction(LANDED, { maxSupportedTransactionVersion: 0 });
  out.landed = { sig: LANDED, err: JSON.stringify(tx2.meta.err) };
  fs.writeFileSync(__dirname + '/../video/receipts.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
main().catch(e => { console.error(e); process.exit(1); });
