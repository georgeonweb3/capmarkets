#!/usr/bin/env bash
# chain-run.sh — wait for an egress window, then run the CapMarkets
# Dec 3 chain sequence once: traction, wave-2 markets, arena setup,
# vault market, agent play, arena round, traction, commit+push.
# Idempotent per step via evidence/markers. Devnet only.
set -u
cd ~/workspace/scratch/solana-capmarkets
LOG=evidence/chain-run-$(date -u +%F).log
mkdir -p evidence
echo "chain-run start $(date -u +%FT%TZ)" >> "$LOG"

probe() {
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 -X POST https://api.devnet.solana.com -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}')
  [ "$code" = "200" ]
}

for i in $(seq 1 100); do
  if probe; then echo "egress up at probe $i $(date -u +%FT%TZ)" >> "$LOG"; break; fi
  if [ "$i" = "100" ]; then echo "egress never came up; giving up" >> "$LOG"; exit 1; fi
  sleep 30
done

run() { echo "== $* ==" >> "$LOG"; "$@" >> "$LOG" 2>&1; echo "exit $?" >> "$LOG"; }

run node app/traction.cjs
run node app/create-markets-2.cjs
run node app/arena.cjs setup
if [ ! -f evidence/vault-done.marker ]; then
  if node app/vault-market.cjs >> "$LOG" 2>&1; then touch evidence/vault-done.marker; echo "vault done" >> "$LOG"; else echo "vault FAILED" >> "$LOG"; fi
fi
TODAY=$(date -u +%F)
[ -f "evidence/play-$TODAY.json" ] || run node app/agent.cjs play
[ -f "evidence/arena-$TODAY.json" ] || run node app/arena.cjs round
run node app/traction.cjs

git add -A >> "$LOG" 2>&1
git -c user.name="George Agbe" -c user.email="georgeterlumun3@gmail.com" commit -m "CapMarkets Dec 3: wave-2 markets, arena, vault, traction refresh" >> "$LOG" 2>&1
git push >> "$LOG" 2>&1
echo "chain-run done $(date -u +%FT%TZ)" >> "$LOG"
tail -n 5 evidence/traction-$TODAY.json >> "$LOG" 2>/dev/null || true
