# Guard v2 notes — sells net against the daily cap

v2 closes the v1 weakness named in the README ("the cap counts USDC
spent, not mark-to-market loss; v2 should net realized sells"). Same
program, same `TraderCap` account layout (no new fields, same space
`8+32+8+8+8+8`), same error codes 6000-6003. Existing cap PDAs keep
working across the upgrade; a trader mid-day keeps their `spent_today`.

## Semantics

All six pm-AMM directions now pass through the guard. The guard still
parses the swap data itself (discriminator, direction byte, `amount_in`
at [9..17] must equal the declared amount, `min_output` at [17..25])
before any accounting. Day rollover (UTC day change resets
`spent_today` to 0) runs before direction handling, as in v1.

| Direction | Cap check (pre-CPI) | After successful CPI |
|---|---|---|
| 0 UsdcToYes, 1 UsdcToNo (buys) | `spent + amount <= cap`, else `CapExceeded` (6000), zero funds move | `spent += amount` |
| 2 YesToUsdc, 3 NoToUsdc (sells) | none — sells only reduce USDC at risk, pass even at the cap | `spent = spent.saturating_sub(min_output)` |
| 4 YesToNo, 5 NoToYes (flips) | none — no USDC leg | no spend change |
| >5 | `UnsupportedDirection` (6002) | — |

Every successful trade increments `trades`. A failed CPI (e.g. pm-AMM
slippage refusal) records nothing, same as v1. A declared amount that
disagrees with the swap data is `AmountMismatch` (6003) on every
direction — the lying-client check now covers sells and flips too.

The `trade` arg formerly `amount_in_micro` is now documented as the
**declared amount**: USDC micro for buys, raw YES/NO amount for sells
and flips. Wire format is unchanged (one u64, same position), so
existing clients (raw-encoded in `app/*.cjs` and the frontend) need no
change to keep buying; they only need new code to *use* sells/flips.

## Why the sell credit is `min_output`, not actual proceeds

The pm-AMM enforces `min_output` as a floor: a sell fails unless the
trader receives at least that much USDC. So after a successful CPI,
actual proceeds are >= the credit. Crediting only the floor is
conservative: `spent_today` after a sell is >= the trader's true net
spend, so the cap binds **earlier** than true realized loss, never
later. The guard can never undercount risk this way.

Trade-offs, stated plainly:

- A client that sets `min_output = 0` on a sell earns zero credit.
  Setting an honest floor (SDK estimator with a small buffer, as the
  frontend already does for buys) earns nearly the full proceeds.
- The credit is capped by `saturating_sub`: selling tokens bought on a
  previous day (spend already reset to 0) cannot push `spent_today`
  negative or bank credit against today's buys. Same-day round trips
  net; cross-day sells do not create headroom. That matches a *daily*
  loss cap: yesterday's position closing is not today's loss budget.
- v3 refinement: read the trader's collateral balance before/after
  the CPI and credit the exact delta. That credits proceeds to the
  micro, at the cost of trusting a balance read across the CPI
  (sound, but more accounts to validate). v2 keeps the proof simple:
  the credit is a number the pm-AMM itself guaranteed.

Net effect vs v1: a trader who buys 10, sells back for 9 (floor 8.8),
now has `spent_today = 1.2` and can buy 8.8 more — v1 would have kept
them locked at the cap despite realizing only ~1 of loss. A tilt
agent churning buys and sells still cannot exceed the cap in *net*
terms: every buy is checked against net spend, and credits never
exceed guaranteed proceeds.

## Upgrade path (keeps program ID `HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN`)

`anchor upgrade` replaces the program binary in place under the same
program ID, **if** the program's upgrade authority is the deploy
wallet `app/spike-keypair.json` (the Anchor.toml provider wallet).
Verify before upgrading:

```bash
solana program show HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN --url devnet
```

Check the `Authority:` line against the spike wallet's public key
(`solana-keygen pubkey app/spike-keypair.json`, currently
`3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV`). If they match:

```bash
# Build (see toolchain note below for why this is two steps)
anchor build --no-idl -- --arch v0
anchor idl build -o target/idl/capmarkets.json
anchor upgrade target/deploy/capmarkets.so \
  --program-id HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN
node app/test-devnet-v2.cjs   # 9/9 against the upgraded guard
```

Toolchain note (Dec 3, this VM): Solana CLI 4.4.1's `cargo-build-sbf`
defaults to SBPFv3 but the installed platform tools are v1.52, so a
plain `anchor build` stops with "Platform tools v1.52 is incompatible
with SBPFv3". `--arch v0` (the architecture the v1 binary runs as)
builds cleanly; the flag must not leak into Anchor's IDL step, hence
`--no-idl` plus a separate `anchor idl build`. Installing a newer
`cargo-build-sbf` would restore plain `anchor build`, but that needs
crates.io egress. `anchor` and the Solana tools live off the default
PATH here: `~/.local/bin/anchor`,
`~/.local/share/solana/install/active_release/bin/`.

Because the account layout is unchanged, no PDA migration is needed:
existing `TraderCap` accounts deserialize identically, and v1 buy
clients keep working (buys are byte-for-byte the same semantics).
Optionally re-run `node app/test-devnet.cjs`: tests 1-6 should still
pass; test 7 (YesToUsdc refused) will now *fail by design* — sells are
legal in v2. Use the v2 suite as the gate.

## Fallback (fresh program ID)

If the upgrade authority is not the spike wallet (or the upgrade
fails), deploy fresh and repoint clients:

```bash
anchor build --no-idl -- --arch v0
anchor idl build -o target/idl/capmarkets.json
anchor deploy   # new program ID from target/deploy/capmarkets-keypair.json
```

Then update the ID in `Anchor.toml` (`[programs.devnet]`), `declare_id!`
in `lib.rs`, and the frontend/docs references. Cost of the fallback:
existing cap PDAs live under the old program ID and do not carry over —
every trader re-runs `init_trader_cap` under the new ID (one signed
tx each), and on-chain history (refusals, traction counts) splits
across two programs. Prefer the upgrade; use the fallback only if the
authority check fails.

## Status (Dec 3, 2026)

- v2 builds green offline with the two-step command above (Anchor CLI
  1.0.2, anchor-lang 1.2.2): `capmarkets.so` compiled, IDL regenerated
  (`declared_amount` arg; errors still 6000-6003; `TraderCap` fields
  unchanged). Plain `anchor build` is blocked only by the
  platform-tools/SBPFv3 toolchain mismatch noted above.
- `app/test-devnet-v2.cjs` covers: init, buy 8, sell credit exact to
  `min_output`, buy back to cap, over-cap refusal with zero funds
  move, lying sell `AmountMismatch`, YesToNo flip with spend
  unchanged, saturating sell at `spent=0`, direction >5 refused.
  Syntax-checked (`node --check` clean); not yet run — it needs the
  v2 upgrade deployed first, and devnet egress was down when written.
- Not deployed by this change. Deployment is the upgrade step above;
  run the `solana program show` authority check first (it could not
  run while egress was down).
