# CapMarkets spike log — Nov 26 prep (Dec 2 gate pulled forward)

## Toolchain (checked Nov 26 ~09:36-09:55 WAT)

- Anchor CLI 1.0.2: present (`~/.local/bin/anchor`).
- Rust 1.100.0 stable: present (`~/.cargo/bin`).
- Solana CLI: WAS missing. FIXED Nov 26 ~09:45: Agave v3.1.9 release
  tarball (215 MB, GitHub releases, DOWNLOAD_OK) extracted to
  `~/workspace/tools/solana/solana-release/` (pinned in home dir, not
  /usr — restarts wipe /usr). `solana --version` = solana-cli 3.1.9;
  `cargo-build-sbf --version` = 3.1.9, platform-tools v1.52. First
  extract failed on tar chown (EPERM, uid 998); re-extracted with
  `--no-same-owner`.
- Program keypair generated: `target/deploy/capmarkets-keypair.json`,
  program ID `HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN`, set in
  Anchor.toml + lib.rs `declare_id!`.
- crates.io downloads are BURSTY-SLOW through the proxy: a 2.7 KB
  .crate took 55 s via curl (~49 B/s); a 55 KB .crate took 10 s
  (~5.5 KB/s). Cargo's default low-speed limit (10 B/s over 30 s)
  aborted every download — build #1 failed with 39 "transfer too
  slow" errors, 0 crates downloaded. FIX tried: `~/.cargo/config.toml`
  `[http] low-speed-limit = 1`, `[net] retry = 10`. Build #2 STILL
  failed the same way: the failing fetch was the SPARSE INDEX entry
  (`an/ch/anchor-attribute-access-control`), which transferred 0 bytes
  in 30 s — a fully stalled connection, which no low-speed limit can
  save. (Curl CAN fetch the same entries: index entry 60 KB in 29 s,
  250 KB in 17 s — cargo's HTTP client is the weak link, not the
  network.)
- USTC crates mirror: .crate downloads work (200 in 10 s) but its
  sparse INDEX does not connect at all (000 in 90 s). rsproxy.cn and
  Tuna 404 on .crate paths. Not usable as a registry.
- WORKING ROUTE (builds #9-11): LOCAL sparse index. The crates.io
  index is a git repo; `~/workspace/.cargo-index/crates.io-index.git`
  is a bare clone (557 MB, HEAD 103ba804, Nov 26 ~10:26, cloned with
  `git -c http.lowSpeedLimit=0 -c http.lowSpeedTime=0 clone --bare`)
  and `~/workspace/.cargo-index/worktree` is its checkout (8.0 GB,
  388k files). A python http.server on 127.0.0.1:8000 serves the
  worktree (nohup, log /tmp/cargo-index-server.log — restart it after
  a VM restart; the earlier `| head -5` pipe killed it after 5 log
  lines via SIGPIPE). `~/.cargo/config.toml` points crates-io at
  `sparse+http://127.0.0.1:8000/` (replace-with local-sparse).
  Its config.json points dl at static.crates.io.
- The git-index route FAILED first: libgit2 cannot parse the proxy URL
  ("invalid argument: 'port'") for https, and for file:// URLs it
  fails on 'host'/'port' too; git-fetch-with-cli passes the literal
  "git+file://..." URL to git ("remote-git+file is not a git command").
  Do not retry the git index.
- anchor-lang is **1.2.2**, NOT 1.0.2 (see "Build status"). The 1.0.2
  attempt failed at compile time (macros 1.2.2 vs runtime 1.0.2
  mismatch). Anchor CLI stays 1.0.2 — build + IDL work with the mix.
- .crate downloads: cargo's own downloads stall at 0 bytes through
  the proxy (build #10's `cargo metadata` sat 7+ min with 0 of 165
  crates). FIX: `scripts/seed-crates.py` pre-downloads every .crate in
  the lockfile with parallel curl (8 workers, SHA-256 verified against
  the lockfile) into
  `~/.cargo/registry/cache/127.0.0.1-8c7ae9a6e428fc61/`; builds run
  with `CARGO_NET_OFFLINE=true`. First seed: 164 crates, 0 failed
  (~7 min). Re-seed after any lockfile change (only 2 new crates for
  the 1.0.2 → 1.2.2 move).
- `cargo generate-lockfile` (online, local index server) resolves a
  fresh lockfile in ~1.5 s. Use it after editing Cargo.toml; do NOT
  run `anchor build` with CARGO_NET_OFFLINE=true on a stale/absent
  lockfile (it cannot fetch new index entries offline and fails with
  "no matching package").
- release.solana.com: unreachable (000). GitHub API: 200.
  npm registry: 200 (87 packages in 5 min).

## SBF toolchain

- Agave v3.1.9 tarball: https://github.com/anza-xyz/agave/releases/download/v3.1.9/solana-release-x86_64-unknown-linux-gnu.tar.bz2
  (215,000,000 bytes, downloaded Nov 26 ~09:40, DOWNLOAD_OK).
  Extracted with `--no-same-owner` to
  `~/workspace/tools/solana/solana-release/` (PATH:
  `~/workspace/tools/solana/solana-release/bin`).
  `solana --version` = solana-cli 3.1.9. `cargo-build-sbf --version` =
  solana-cargo-build-sbf 3.1.9, platform-tools v1.52.

## Raw pm-AMM spike (faucet → create → swap → resolve → claim)

- Wallet (throwaway): `3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV`
  (app/spike-keypair.json, generated Nov 26).
- pm-AMM faucet Nov 26 ~09:42: HTTP 200, `{"ok":true,"amount":1000,
  "sol":0,"solSkipped":"reserve"}`, sig
  `4w87bS7VnYoHnfgX5UK1Rq7J5w526mDLxyow26ygfHFWHK4x7yLyzgzWnKvpK2XeW45Ntq19Xec2kM8oZ8gnL5j9`.
  1,000 mUSDC received. SOL drip SKIPPED — faucet SOL reserve empty.
  Second wallet `9Ui5jfNXS5YWNnkLNR3QyMT9hAS5ZcF34CLRbA8TEqge` same
  result (`sol:0`, `solSkipped:"reserve"`). Third wallet
  `6dSNaQV41q26FzQWJ6Uhr3dJVv1QhmSw8Ehwuo3oDBjX` Nov 26 ~11:05, same
  result (`sol:0`, `solSkipped:"reserve"`, sig
  `3VidHpKyrhZbjkAmw9ZADKQoUT7zRQZMwjrLteztygMQYU7GNgbQAsGEUcW8i1ZRA9JBawYLsavncMzdZKhAKLaA`).
  The reserve has been empty all morning — retry it on Dec 1, it may
  refill when the hackathon starts.
- Devnet SOL balance of spike wallet: 0. `requestAirdrop` on
  api.devnet.solana.com: HTTP 410 "The RPC faucet is closed on this
  cluster. Request test SOL at https://faucet.solana.com".
- CapPack deployer wallet `7M7cs9u12xUqyC2KwkmdacK7BaV6vkMf98ZjQZx6wxrd`:
  0 SOL (confirmed Nov 26).
- createMarket FAILED as expected with 0 SOL: "This account may not be
  used to pay transaction fees." No market created yet.
- UNBLOCKERS for devnet SOL (in order): (1) https://faucet.solana.com
  via a browser (needs captcha — parent/browser task); (2) retry the
  pm-AMM faucet later (reserve may refill during the hackathon);
  (3) ask the organiser (@mathis_btc on Telegram) — parent's call.
- (fill in once SOL lands: market id/PDA, tx sigs)

## CPI feasibility (ix.swap account set)

- From the pm-AMM IDL embedded in @pm-amm/sdk (the live probe needs a
  real market, so the static account set is the evidence until SOL
  lands). `ix.swap` accounts, IDL order, 12 total:
  1. signer (writable, signer) — the trader; signer privilege
     propagates through CPI, no PDA signature needed.
  2. market (writable)
  3. collateral_mint (readonly)
  4. yes_mint (writable)
  5. no_mint (writable)
  6. vault (writable)
  7. user_collateral (writable)
  8. user_yes (writable)
  9. user_no (writable)
  10. dao_usdc (writable)
  11. creator_usdc (writable, OPTIONAL — pm-AMM program ID when the
      trader IS the creator, else the creator's USDC ATA)
  12. token_program
- Only signer is the trader. No other signer, no PDA signature.
  The passthrough CPI design is feasible on the account side.
- Instruction data: 25 bytes — discriminator
  [248,198,158,145,225,117,135,200], direction u8, amount_in u64 LE,
  min_output u64 LE.

## CPI verdict

- CPI call site: `programs/capmarkets/src/lib.rs` `trade()` — verified
  against the pm-AMM IDL embedded in @pm-amm/sdk (v0.1.0):
  - swap discriminator `[248, 198, 158, 145, 225, 117, 135, 200]`
  - args: direction u8 (0 UsdcToYes, 1 UsdcToNo, 2 YesToUsdc, 3 NoToUsdc,
    4 YesToNo, 5 NoToYes), amount_in u64 LE, min_output u64 LE (25 bytes)
  - accounts in IDL order: signer(w,s), market(w), collateral_mint,
    yes_mint(w), no_mint(w), vault(w), user_collateral(w), user_yes(w),
    user_no(w), dao_usdc(w), creator_usdc(w, optional: pm-AMM program ID
    when trader IS the creator, else creator's USDC ATA),
    token_program. The guard passes remaining accounts through verbatim
    and the pm-AMM validates them.
  - The guard does NOT trust the client: it parses swap_ix_data, checks
    the discriminator, requires direction 0/1 (USDC-in buys only in v1),
    and requires the amount inside the instruction to equal the declared
    amount_in_micro — then the cap check, then the CPI, then the spend
    is recorded. Signer privilege propagates through CPI (no PDA
    signature needed).
- Guard's own discriminators VERIFIED against the generated IDL
  (target/idl/capmarkets.json, Nov 26 ~11:04): init_trader_cap
  [128,251,27,230,10,155,68,241], trade
  [178,144,26,216,241,187,206,130] — exactly the values hardcoded in
  app/guarded-trade.cjs. Errors 6000 CapExceeded, 6001 InvalidSwapData,
  6002 UnsupportedDirection, 6003 AmountMismatch.
- LIVE VERDICT: PENDING — blocked on devnet SOL (see "Raw pm-AMM
  spike"). The CPI probe script (`app/spike-cpi-accounts.cjs`) needs a
  real on-chain market: it failed as expected against a derived PDA for
  a non-existent market id 0 ("Account does not exist or has no data").
- (fill in: GO/NO-GO + tx sigs once the market exists)

## Faucets

- pm-AMM faucet: `POST https://pm-amm-devnet.vercel.app/api/faucet`
  `{"wallet":"<pubkey>"}` → 1,000 mUSDC + SOL drip, 1 claim/wallet/hour.
- Devnet SOL: `solana airdrop` / https://faucet.solana.com (rate-limited).

## Submission deadline

- Working deadline: Dec 5 ~21:00 UTC (KuCoin + Pyth forum). CHECKED Nov 26
  ~09:44: the official hackathon page (crawled 09:14 UTC) states NO
  submission deadline — only "Launches Dec 1, 2026", "$101,000 pool",
  "One week to build". Dec 5 21:00 UTC stands until verified on the page.

## Build status

- **PROGRAM BUILDS. Nov 26 ~11:04 WAT: `anchor build` SUCCEEDED.**
  - `.so`: `programs/capmarkets/target/deploy/capmarkets.so`
    (159,384 bytes, sha256
    `5e435d3ff89c9faab5a938fbb2483e95d7400fd108090b9e49ffeb9224e04c7f`,
    ELF 64-bit SBF). NOTE: the .so lands in the PROGRAM's target dir
    (`programs/capmarkets/target/deploy/`), not the workspace root's
    `target/deploy/` (which holds only the keypair + IDL + types).
  - IDL: `target/idl/capmarkets.json` (address
    `HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN`).
  - anchor-lang **1.2.2**. Anchor CLI 1.0.2 + anchor-lang 1.2.2 works
    fine for build + IDL.
  - Build logs: `build.log` (1.0.2 attempt, failed on the macro
    mismatch), `build2.log` (1.2.2 resolution failure, offline),
    `build3.log` (the successful build).
  - A runtime restart killed the first successful-build attempt
    mid-compile (~10:59 WAT); everything in the home dir survived
    (crates, index, toolchain, platform-tools) and the rebuild took
    ~100 s.
- **NOT DEPLOYED.** `anchor deploy` needs devnet SOL for the program
  account rent (~159 KB program ≈ 1–2 SOL) + fees. Spike wallet has 0
  SOL. Deploy is blocked on the same SOL unblockers as the spike.
- **NOT TESTED LIVE.** `anchor test` / `guarded-trade.cjs` need a
  deployed program + a live market + SOL. All blocked on SOL.

## anchor-lang version (important)

- The program was FIRST written against anchor-lang 1.0.2 (matching
  the installed Anchor CLI 1.0.2). That build FAILED at compile time:
  the derive macros resolved to v1.2.2 (caret reqs) and emit code
  calling `anchor_lang::system_program::CreateAccountAllowPrefund` /
  `create_account_allow_prefund`, which do not exist in anchor-lang
  1.0.2 (E0422 + E0425 at the `init` constraint). Root cause: macro
  version (1.2.2) newer than runtime library (1.0.2).
- FIX: pin anchor-lang to `=1.2.2` in
  programs/capmarkets/Cargo.toml. The 1.2.2 tree differs from 1.0.2 by
  only 2 crates (anchor-lang 1.2.2 + anchor-lang-error 1.2.2). The
  Anchor CLI stays 1.0.2 — build + IDL generation work with the mix.
- Do NOT pin back to 1.0.2 without also pinning all anchor-attribute-*
  crates to 1.0.2.

## Dec 1 rebuild recipe (from a clean shell)

1. Restart the index server if it is down:
   `cd ~/workspace/.cargo-index/worktree && nohup python3 -m http.server 8000 --bind 127.0.0.1 > /tmp/cargo-index-server.log 2>&1 &`
   (verify: `curl -s http://127.0.0.1:8000/config.json` → 200)
2. `export PATH=$HOME/workspace/tools/solana/solana-release/bin:$HOME/.local/bin:$HOME/.cargo/bin:$PATH`
3. After any Cargo.toml change: `cargo generate-lockfile` in
   `programs/capmarkets/` (online, local index — ~2 s), then
   `python3 scripts/seed-crates.py` (downloads only the new crates).
4. `CARGO_NET_OFFLINE=true anchor build` in `capmarkets/`.
5. Get devnet SOL FIRST (see "Raw pm-AMM spike" unblockers), then:
   `anchor deploy` → `node app/spike-raw.cjs` →
   `node app/spike-cpi-accounts.cjs` → `node app/guarded-trade.cjs`.
