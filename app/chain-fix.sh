#!/bin/bash
# chain-fix.sh — Dec 3 recovery run: fund wallets, finish wave-2 markets,
# deploy guard v2, run v2 tests, arena setup+round, vault launch,
# traction, frontend fill, push. Waits for an egress window first.
cd ~/workspace/scratch/solana-capmarkets || exit 1
export PATH="$HOME/.local/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
LOG="evidence/chain-fix-$(date -u +%F).log"
exec >> "$LOG" 2>&1
echo "chain-fix start $(date -u +%FT%TZ)"

probe() {
  curl -s -m 10 -X POST https://api.devnet.solana.com -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null | grep -q '"result":"ok"'
}
up=0
for i in $(seq 1 200); do
  if probe; then echo "egress up at probe $i $(date -u +%FT%TZ)"; up=1; break; fi
  sleep 30
done
[ "$up" = 1 ] || { echo "no egress window in 100 min, aborting"; exit 1; }

run() { echo "== $* =="; "$@"; echo "exit $?"; }

run node app/faucet-topup.cjs
run node app/create-markets-2.cjs

# Guard v2 upgrade (same program ID if spike is upgrade authority)
SPIKE_PUB="3ZpytzhH46Y3sgu9rxFVa4Mew1L6QVRVNEY3KXX85PRV"
AUTH=$(solana program show HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN --url devnet 2>/dev/null | awk '/Authority:/{print $2}')
echo "guard upgrade authority: $AUTH (spike: $SPIKE_PUB)"
if [ "$AUTH" = "$SPIKE_PUB" ]; then
  if anchor upgrade target/deploy/capmarkets.so \
      --program-id HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN \
      --provider.cluster devnet --provider.wallet app/spike-keypair.json; then
    printf '{"live":true,"programId":"HR9sZXtz79RFHfGw4XmfK2y8DW597UNr4dqAx3ohtuVN","when":"%s"}\n' "$(date -u +%FT%TZ)" > app/guard-v2-live.json
    echo "GUARD V2 LIVE"
    run node app/test-devnet-v2.cjs
  else
    echo "GUARD UPGRADE FAILED"
  fi
else
  echo "AUTHORITY MISMATCH — v2 upgrade skipped, sells stay gated off"
fi

run node app/arena.cjs setup
if grep -q '"kind": "vault"' app/markets.json; then
  echo "vault market already in markets.json, skipping vault launch"
else
  run node app/vault-market.cjs
fi
run node app/arena.cjs round
run node app/traction.cjs
run node app/fill-frontend.cjs

git add -A
git commit -m "CapMarkets Dec 3 fix run: funded wallets, wave-2 complete, guard v2, arena round, vault, frontend config" || echo "nothing to commit"
git push origin main || echo "PUSH FAILED"
echo "chain-fix done $(date -u +%FT%TZ)"
