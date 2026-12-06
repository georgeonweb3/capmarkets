# Wave-1 resolutions — 2026-12-05 (cron capmarkets-resolve-dec5)

Run started 2026-12-05 21:02 UTC. Devnet only, mock USDC, $0 real money.
Official hackathon close: Dec 8 4:00pm ET (wave-2 markets resolve under capmarkets-final-dec8).

## Resolution decisions (price evidence)

### 1. Will BTC close above $100,000 on Dec 4? — GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC
- Window: Dec 4 23:59 UTC, CoinGecko BTC/USD daily close.
- Evidence: BTC ended Dec 4 UTC at **$45,503** (−14.2% 24h), day range $45,341–$53,521.
  Source: AltVerdict Dec 4 wrap, "Numbers from the CoinGecko public feed" — https://altverdict.com/wrap/2026-12-04/ (read 2026-12-05 21:06 UTC).
  Corroboration: Finnhub BTC daily candle 2026-12-04 close 45,500 USDT; multiple Dec 4 close prints $45,316–$45,500.
- $45,503 < $100,000 → **NO**.

### 2. Will SOL close above $200 on Dec 5? — HzbWNWr3388Ji3HPgMfB5HrhtbDHQvSvzZC6NCv5vpVx
- Window: Dec 5 20:00 UTC, CoinGecko SOL/USD.
- Evidence: Dec 5 recorded range $53.45–$57.92; $56.59 at 21:05 UTC (AltVerdict SOL Dec 5 levels, read 21:06 UTC — https://altverdict.com/levels/sol/2026-12-05/).
  Bracketing prints: $56.14 at 19:00 UTC (TLT, sourced CoinGecko/Binance), $55.86 at 19:16 UTC, $56.63 at 20:58 UTC (Finnhub). Day high ~$57.92 (24h high $69.62 going in, not reached).
- ~$56–57 at 20:00 UTC < $200 → **NO**. (Exact CoinGecko 20:00 print requested via browser; outcome not in doubt — entire day traded $53–$58.)

### 3. Will ETH close above $4,000 on Dec 5? — 5x43G2qcnh7AW5Lg1LdgQKqRwK9uYCPExvMm4uDz47uu
- Window: Dec 5 20:00 UTC, CoinGecko ETH/USD.
- Evidence: Dec 5 recorded range $1,263–$1,421; $1,320 at 21:05 UTC (AltVerdict ETH Dec 5 levels — https://altverdict.com/levels/eth/2026-12-05/).
  Bracketing prints: $1,306 at 19:45 UTC, $1,317.30 at 20:45 UTC (TLT), $1,321.03 at 20:58 UTC (Finnhub).
- ~$1,310–1,320 at 20:00 UTC < $4,000 → **NO**.

### 4. Will CapMarkets submit before the Dec 5 deadline? — FEhh7F4KbAaZ5neXLh45NR1vfA1HbV5rig6hBYD3peJ1
- Window: Dec 5 21:00 UTC, hackathons.solana.com submission timestamp.
- Evidence: no filing has landed. SUBMISSION.md plan: first filing Dec 6 16:18 WAT (cron capmarkets-submit-dec5), final edit Dec 8 18:00 WAT, under the corrected official deadline Dec 8 4:00pm ET (verified Dec 3; supersedes the Dec 5 date in early mirrors). No submission confirmation exists in evidence/ as of this run.
- First filing is Dec 6, after the Dec 5 21:00 UTC window → **NO** (honest resolution; deadline correction noted here and in the report).

## On-chain execution

Commands (per SUBMISSION.md runbook):
- `node app/resolve-claim.cjs GYT5R3LDkAW9YxQwsvVGpUbGXEXybHMj6FTxvutuCCYC no`
- `node app/resolve-claim.cjs HzbWNWr3388Ji3HPgMfB5HrhtbDHQvSvzZC6NCv5vpVx no`
- `node app/resolve-claim.cjs 5x43G2qcnh7AW5Lg1LdgQKqRwK9uYCPExvMm4uDz47uu no`
- `node app/resolve-claim.cjs FEhh7F4KbAaZ5neXLh45NR1vfA1HbV5rig6hBYD3peJ1 no`
- Then `node app/claim-wave1.cjs` (all 7 CapMarkets wallets: trader claims + creator LP exit), `node app/traction.cjs`, README/SUBMISSION refresh, push.

Status: BLOCKED on VM shell egress at run start. Probe log: evidence/egress-probe-2026-12-05.log (30 attempts, ~1/min from 21:05 UTC). All shell routes time out at the egress proxy (devnet RPC, CoinGecko, example.com, Binance mirrors all http=000; CoinGecko connector helper times out the same way). Browser network is up and supplied the price evidence above.
Resolution txs: PENDING egress recovery (updated below when landed).

## Txs
- BTC Dec 4 resolve: pending
- SOL Dec 5 resolve: pending
- ETH Dec 5 resolve: pending
- Meta resolve: pending
- Claims: pending (see evidence/claims-wave1-2026-12-05.json when run)
- Traction: pending (evidence/traction-2026-12-05.json when run; last chain read Dec 3: 4 traders, 18 guarded trades, 70.5 USDC volume, 1.41 USDC fees)
