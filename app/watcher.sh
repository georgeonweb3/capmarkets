#!/bin/bash
# watcher.sh — chained deploy watcher: resumable direct-deploy, then
# post-deploy evidence if guard v2 lands. Lock: app/.relay/watcher.lock
# (later runs: if lock pid alive, do NOT start a duplicate deploy).
cd ~/workspace/scratch/solana-capmarkets || exit 1
echo $$ > app/.relay/watcher.lock
LOG="evidence/chain-fix4-$(date -u +%F).log"
echo "chained watcher start $(date -u +%FT%TZ) pid $$" >> "$LOG"
CAP_DEPLOY_BUDGET_MIN=120 node app/relay/direct-deploy.cjs deploy >> "$LOG" 2>&1
echo "DIRECT_DEPLOY_EXIT:$? $(date -u +%FT%TZ)" >> "$LOG"
if [ -f app/guard-v2-live.json ]; then
  CAP_EVIDENCE_BUDGET_MIN=75 bash app/post-deploy-evidence.sh
  echo "POST_DEPLOY_EXIT:$? $(date -u +%FT%TZ)" >> "$LOG"
else
  echo "guard-v2-live absent after deploy budget; evidence not run" >> "$LOG"
fi
rm -f app/.relay/watcher.lock
echo "chained watcher done $(date -u +%FT%TZ)" >> "$LOG"
