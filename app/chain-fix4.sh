#!/bin/bash
# chain-fix4.sh — SBPFv3 rebuild + guard v2 deploy + arena bring-up.
# Devnet SIMD-0500 rejects SBPFv0 upgrades, so v2 must be built with
# platform-tools v1.57 (SBPFv3) before `anchor upgrade`.
cd ~/workspace/scratch/solana-capmarkets || exit 1
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
LOG="evidence/chain-fix4-$(date -u +%F).log"
exec >> "$LOG" 2>&1
echo "chain-fix4 start $(date -u +%FT%TZ)"

probe() {
  curl -s -m 10 -X POST https://api.devnet.solana.com -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null | grep -q '"result":"ok"'
}
up=0
for i in $(seq 1 180); do
  if probe; then echo "egress up at probe $i $(date -u +%FT%TZ)"; up=1; break; fi
  sleep 20
done
[ "$up" = 1 ] || { echo "no egress window, aborting"; exit 1; }

run() { echo "== $* =="; "$@"; local rc=$?; echo "exit $rc"; return $rc; }

# --- SBPFv3 build ---
if [ ! -d "$HOME/.cache/solana/v1.57/platform-tools" ]; then
  if [ ! -f /tmp/platform-tools-linux-x86_64.tar.bz2 ]; then
    (cd /tmp && timeout 600 gh release download v1.57 -R anza-xyz/platform-tools -p 'platform-tools-linux-x86_64.tar.bz2' --clobber) || true
  fi
  if [ -f /tmp/platform-tools-linux-x86_64.tar.bz2 ]; then
    mkdir -p "$HOME/.cache/solana/v1.57/platform-tools"
    tar -xjf /tmp/platform-tools-linux-x86_64.tar.bz2 -C "$HOME/.cache/solana/v1.57/platform-tools" --strip-components=1 || tar -xjf /tmp/platform-tools-linux-x86_64.tar.bz2 -C "$HOME/.cache/solana/v1.57/platform-tools"
  else
    timeout 600 cargo-build-sbf --install-only --tools-version v1.57 || true
  fi
fi
run cargo-build-sbf --manifest-path programs/capmarkets/Cargo.toml --arch v3 --tools-version v1.57 --sbf-out-dir target/deploy
BUILD_OK=$?
# cargo-build-sbf names output after the crate; normalize to capmarkets.so
ls -lh target/deploy/
run anchor idl build -o target/idl/capmarkets.json

run node app/sol-consolidate.cjs

# Reclaim rent from any buffer left by a failed upgrade attempt.
solana program close --buffers --url devnet -k app/spike-keypair.json --recipient app/spike-keypair.json || true
echo "spike balance after buffer reclaim: $(solana balance 3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV --url devnet 2>/dev/null)"

# Re-probe: the tools download + build may have outlived the egress
# window that opened this run. Only start the multi-tx upgrade into
# a live window; a half-written buffer is reclaimable but wasted time.
up2=0
for i in $(seq 1 15); do
  if probe; then echo "egress up at pre-upgrade probe $i $(date -u +%FT%TZ)"; up2=1; break; fi
  sleep 20
done
[ "$up2" = 1 ] || echo "egress down at pre-upgrade probe; upgrade deferred to next window"

if [ ! -f app/guard-v2-live.json ] && [ "$BUILD_OK" = 0 ] && [ "$up2" = 1 ]; then
  if anchor upgrade target/deploy/capmarkets.so \
      --program-id HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN \
      --provider.cluster devnet --provider.wallet app/spike-keypair.json; then
    printf '{"live":true,"programId":"HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN","when":"%s"}\n' "$(date -u +%FT%TZ)" > app/guard-v2-live.json
    echo "GUARD V2 LIVE"
  else
    echo "GUARD UPGRADE FAILED (fix4)"
  fi
fi
[ -f app/guard-v2-live.json ] && run node app/test-devnet-v2.cjs

run node app/arena.cjs setup
run node app/arena.cjs round
run node app/traction.cjs
run node app/fill-frontend.cjs

git add -A
git commit -m "CapMarkets Dec 3: chain run (guard v2 deploy attempt, arena, traction)" || echo "nothing to commit"
git push origin main || echo "PUSH FAILED"
echo "chain-fix4 done $(date -u +%FT%TZ)"
