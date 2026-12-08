#!/bin/bash
# post-deploy-evidence.sh — after guard v2 is live, land v2 test + arena +
# traction evidence, retrying each step through egress flickers until its
# evidence JSON proves success or the deadline passes. Devnet only.
# Success gates (evidence JSON only, never hand-typed):
#   test:     evidence/test-devnet-v2-<today>.json passed==total
#   arena:    evidence/arena-<today>.json with >=1 trade ok==true
#   traction: evidence/traction-<today>.json exists with totals
cd ~/workspace/scratch/solana-capmarkets || exit 1
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
LOG="evidence/chain-fix4-$(date -u +%F).log"
exec >> "$LOG" 2>&1
echo "post-deploy-evidence start $(date -u +%FT%TZ)"
DEADLINE_EPOCH=$(( $(date +%s) + ${CAP_EVIDENCE_BUDGET_MIN:-110} * 60 ))
TODAY=$(date -u +%F)

gate() { # gate <kind>
  node -e '
const fs=require("fs"); const kind=process.argv[1]; const d=new Date().toISOString().slice(0,10);
try {
  if (kind==="test") { const j=JSON.parse(fs.readFileSync(`evidence/test-devnet-v2-${d}.json`,"utf8")); process.exit(j.passed===j.total && j.total>0 ? 0 : 1); }
  if (kind==="arena") { const j=JSON.parse(fs.readFileSync(`evidence/arena-${d}.json`,"utf8")); const ok=(j.results||[]).flatMap(r=>r.trades||[]).filter(t=>t.ok).length; console.log("arena landed trades:",ok); process.exit(ok>=1?0:1); }
  if (kind==="traction") { const j=JSON.parse(fs.readFileSync(`evidence/traction-${d}.json`,"utf8")); process.exit(j.totals?0:1); }
} catch(e) { process.exit(1); }
' "$1"
}

retry_until() { # retry_until <gate-kind> <label> <cmd...>
  local kind="$1" label="$2"; shift 2
  while [ "$(date +%s)" -lt "$DEADLINE_EPOCH" ]; do
    if gate "$kind"; then echo "GATE_OK $label"; return 0; fi
    echo "== $label attempt $(date -u +%FT%TZ) =="
    "$@"; echo "exit $?"
    if gate "$kind"; then echo "GATE_OK $label"; return 0; fi
    sleep 20
  done
  echo "BUDGET_EXHAUSTED $label"
  return 1
}

[ -f app/guard-v2-live.json ] || { echo "guard-v2-live.json absent; post-deploy aborted"; exit 2; }
cat app/guard-v2-live.json

retry_until test "test-devnet-v2" node app/test-devnet-v2.cjs
TEST_RC=$?
# arena setup is incremental/idempotent (funds only shortfalls, rewrites state)
for i in 1 2 3 4 5 6; do
  [ "$(date +%s)" -lt "$DEADLINE_EPOCH" ] || break
  echo "== arena setup attempt $i $(date -u +%FT%TZ) =="
  node app/arena.cjs setup && break
  sleep 20
done
retry_until arena "arena round" node app/arena.cjs round
ARENA_RC=$?
retry_until traction "traction" node app/traction.cjs
TRACTION_RC=$?
node app/fill-frontend.cjs || echo "fill-frontend failed (non-fatal)"

echo "EVIDENCE_SUMMARY_BEGIN"
node -e '
const fs=require("fs"); const d=new Date().toISOString().slice(0,10);
for (const f of [`evidence/test-devnet-v2-${d}.json`,`evidence/arena-${d}.json`,`evidence/traction-${d}.json`]) {
  try { const j=JSON.parse(fs.readFileSync(f,"utf8")); console.log(f, JSON.stringify(j).slice(0,2500)); }
  catch(e){ console.log(f,"MISSING"); }
}'
echo "EVIDENCE_SUMMARY_END"
echo "post-deploy-evidence done test=$TEST_RC arena=$ARENA_RC traction=$TRACTION_RC $(date -u +%FT%TZ)"
[ "$TEST_RC" = 0 ] && [ "$ARENA_RC" = 0 ] && [ "$TRACTION_RC" = 0 ]
