#!/bin/bash
# chain-fix4-from-artifact.sh — deploy guard v2 from the GitHub Actions
# SBPFv3 artifact (artifacts/sbpfv3/capmarkets.so.b64, committed by the
# build-sbpfv3 workflow), then v2 tests + arena + traction.
# Local platform-tools v1.57 is unavailable on this VM (download loop
# dead), so the build happens off-VM; this script is chain-fix4 from
# the deploy step. Idempotent by marker/evidence checks. Devnet only.
cd ~/workspace/scratch/solana-capmarkets || exit 1
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
LOG="evidence/chain-fix4-$(date -u +%F).log"
exec >> "$LOG" 2>&1
echo "chain-fix4-from-artifact start $(date -u +%FT%TZ)"

probe() {
  curl -s -m 10 -X POST https://api.devnet.solana.com -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null | grep -q '"result":"ok"'
}
run() { echo "== $* =="; "$@"; local rc=$?; echo "exit $rc"; return $rc; }

# --- Stage + verify the SBPFv3 artifact (no network needed) ---
if [ ! -f artifacts/sbpfv3/capmarkets.so.b64 ]; then
  echo "ARTIFACT_MISSING artifacts/sbpfv3/capmarkets.so.b64 not present; Actions build not landed yet"
  exit 2
fi
base64 -d artifacts/sbpfv3/capmarkets.so.b64 > /tmp/capmarkets-v3.so
EXPECTED_SHA=$(awk '{print $1}' artifacts/sbpfv3/sha256.txt)
ACTUAL_SHA=$(sha256sum /tmp/capmarkets-v3.so | awk '{print $1}')
echo "artifact sha expected=$EXPECTED_SHA actual=$ACTUAL_SHA"
[ "$EXPECTED_SHA" = "$ACTUAL_SHA" ] || { echo "ARTIFACT_SHA_MISMATCH"; exit 3; }
EFLAGS=$(python3 -c "import struct; d=open('/tmp/capmarkets-v3.so','rb').read(64); print(hex(struct.unpack('<I', d[48:52])[0]))")
echo "artifact e_flags=$EFLAGS"
[ "$EFLAGS" != "0x0" ] || { echo "ARTIFACT_STILL_SBPFV0 refusing to stage"; exit 4; }
cp /tmp/capmarkets-v3.so target/deploy/capmarkets.so
ls -lh target/deploy/capmarkets.so
run anchor idl build -o target/idl/capmarkets.json || echo "idl build failed (non-fatal, existing IDL stands)"

# --- Wait for a devnet egress window (bounded: ~15 min) ---
up=0
for i in $(seq 1 45); do
  if probe; then echo "egress up at probe $i $(date -u +%FT%TZ)"; up=1; break; fi
  sleep 20
done
[ "$up" = 1 ] || { echo "NO_EGRESS_WINDOW artifact staged, deploy deferred"; exit 1; }

run node app/sol-consolidate.cjs
solana program close --buffers --url devnet -k app/spike-keypair.json --recipient app/spike-keypair.json || true
SPIKE_BAL=$(solana balance 3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV --url devnet 2>/dev/null | awk '{print $1}')
echo "spike balance after buffer reclaim: $SPIKE_BAL SOL"
# Buffer rent for a ~126KB program is ~0.9 SOL; require headroom.
# faucet.solana.com refuses AI agents (verified 2026-12-08) and the RPC
# faucet is closed (410), so top up via the proof-of-work faucet (the
# method faucet.solana.com itself directs agents to) using the local
# miner app/pow-topup.cjs + app/pow-mine.c (no cargo install needed;
# crates egress is dead). Payer=spike pays claim fees from its existing
# balance, rewards land on spike. Mine to ~3 SOL so upgrade + arena
# funding both fit.
if ! python3 -c "import sys; sys.exit(0 if float('${SPIKE_BAL:-0}') >= 1.2 else 1)"; then
  echo "SOL_GATE_LOW spike=$SPIKE_BAL attempting PoW faucet top-up"
  timeout 1800 node app/pow-topup.cjs --target-sol 3 --timeout-sec 1700 --workers 4 || echo "PoW top-up ended rc=$?"
  SPIKE_BAL=$(solana balance 3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV --url devnet 2>/dev/null | awk '{print $1}')
  echo "spike balance after PoW top-up: $SPIKE_BAL SOL"
fi
python3 -c "import sys; sys.exit(0 if float('${SPIKE_BAL:-0}') >= 1.2 else 1)" || { echo "INSUFFICIENT_SOL spike=$SPIKE_BAL PoW top-up did not reach gate; human faucet.solana.com claim for 3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV is the remaining route"; exit 5; }

# Re-probe immediately before the multi-tx upgrade.
up2=0
for i in $(seq 1 15); do
  if probe; then echo "egress up at pre-upgrade probe $i $(date -u +%FT%TZ)"; up2=1; break; fi
  sleep 20
done
[ "$up2" = 1 ] || { echo "EGRESS_DOWN_PRE_UPGRADE deferred"; exit 1; }

if [ ! -f app/guard-v2-live.json ]; then
  if anchor upgrade target/deploy/capmarkets.so \
      --program-id HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN \
      --provider.cluster devnet --provider.wallet app/spike-keypair.json; then
    printf '{"live":true,"programId":"HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN","when":"%s","artifactSha256":"%s","eFlags":"%s"}\n' "$(date -u +%FT%TZ)" "$ACTUAL_SHA" "$EFLAGS" > app/guard-v2-live.json
    echo "GUARD V2 LIVE"
  else
    echo "GUARD UPGRADE FAILED (from-artifact)"
    exit 6
  fi
fi

[ -f app/guard-v2-live.json ] && run node app/test-devnet-v2.cjs
run node app/arena.cjs setup
run node app/arena.cjs round
run node app/arena.cjs tilt2 || echo "tilt2 run failed (non-fatal)"
run node app/traction.cjs
run node app/fill-frontend.cjs

echo "EVIDENCE_SUMMARY_BEGIN"
node -e '
const fs=require("fs"); const d=new Date().toISOString().slice(0,10);
for (const f of [`evidence/test-devnet-v2-${d}.json`,`evidence/arena-${d}.json`,`evidence/tilt2-${d}.json`,`evidence/traction-${d}.json`]) {
  try { const j=JSON.parse(fs.readFileSync(f,"utf8")); console.log(f, JSON.stringify(j).slice(0,1500)); }
  catch(e){ console.log(f,"MISSING"); }
}'
echo "EVIDENCE_SUMMARY_END"

git add -A
git commit -m "CapMarkets: guard v2 live on devnet (SBPFv3 Actions artifact), v2 tests + arena + traction evidence" || echo "nothing to commit"
git push origin main || echo "PUSH FAILED (agent: connector push-files fallback for text files)"
echo "chain-fix4-from-artifact done $(date -u +%FT%TZ)"
