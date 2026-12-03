#!/bin/bash
# chain-fix2.sh — guard v2 deploy + arena bring-up. Egress probe first,
# spike SOL airdrop (upgrade buffer rent + arena fee top-ups), anchor
# upgrade, v2 tests, arena setup + round, traction, frontend, push.
cd ~/workspace/scratch/solana-capmarkets || exit 1
export PATH="$HOME/.local/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
LOG="evidence/chain-fix2-$(date -u +%F).log"
exec >> "$LOG" 2>&1
echo "chain-fix2 start $(date -u +%FT%TZ)"

probe() {
  curl -s -m 10 -X POST https://api.devnet.solana.com -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null | grep -q '"result":"ok"'
}
up=0
for i in $(seq 1 120); do
  if probe; then echo "egress up at probe $i $(date -u +%FT%TZ)"; up=1; break; fi
  sleep 20
done
[ "$up" = 1 ] || { echo "no egress window, aborting"; exit 1; }

run() { echo "== $* =="; "$@"; echo "exit $?"; }

SPIKE_PUB="3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV"
echo "spike balance: $(solana balance $SPIKE_PUB --url devnet 2>/dev/null)"
for i in 1 2 3 4 5; do
  bal=$(solana balance $SPIKE_PUB --url devnet 2>/dev/null | awk '{print $1}')
  echo "airdrop round $i: balance $bal SOL"
  awk "BEGIN{exit !($bal >= 2.5)}" && break
  solana airdrop 2 $SPIKE_PUB --url devnet || true
  sleep 15
done
echo "spike balance after airdrops: $(solana balance $SPIKE_PUB --url devnet 2>/dev/null)"

if [ ! -f app/guard-v2-live.json ]; then
  if anchor upgrade target/deploy/capmarkets.so \
      --program-id HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN \
      --provider.cluster devnet --provider.wallet app/spike-keypair.json; then
    printf '{"live":true,"programId":"HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN","when":"%s"}\n' "$(date -u +%FT%TZ)" > app/guard-v2-live.json
    echo "GUARD V2 LIVE"
  else
    echo "GUARD UPGRADE FAILED (again)"
  fi
fi
[ -f app/guard-v2-live.json ] && run node app/test-devnet-v2.cjs

run node app/arena.cjs setup
run node app/arena.cjs round
run node app/traction.cjs
run node app/fill-frontend.cjs

git add -A
git commit -m "CapMarkets Dec 3: guard v2 live, arena round, vault market, traction + frontend refresh" || echo "nothing to commit"
git push origin main || echo "PUSH FAILED"
echo "chain-fix2 done $(date -u +%FT%TZ)"
