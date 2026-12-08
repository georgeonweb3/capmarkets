#!/bin/bash
# Resumable platform-tools v1.57 download across egress flicker windows.
cd ~/workspace/scratch/solana-capmarkets/tools || exit 1
URL="https://github.com/anza-xyz/platform-tools/releases/download/v1.57/platform-tools-linux-x86_64.tar.bz2"
EXPECTED_SHA="b0f7af104adf726fff2a6a09ea2eb2f2d2965c92295f4d7388c08d140e0c2b00"
PART="platform-tools-linux-x86_64.tar.bz2.part"
FINAL="platform-tools-linux-x86_64.tar.bz2"
LOG="download-tools.log"
echo "download loop start $(date -u +%FT%TZ)" >> "$LOG"
for i in $(seq 1 240); do
  if [ -f "$FINAL" ]; then echo "final exists" >> "$LOG"; break; fi
  curl -sL -C - --connect-timeout 15 -m 600 -o "$PART" "$URL" 2>>"$LOG"
  SIZE=$(stat -c%s "$PART" 2>/dev/null || echo 0)
  echo "attempt $i $(date -u +%FT%TZ) size=$SIZE" >> "$LOG"
  if [ "$SIZE" -gt 400000000 ]; then
    SHA=$(sha256sum "$PART" | awk '{print $1}')
    echo "sha256=$SHA" >> "$LOG"
    if [ "$SHA" = "$EXPECTED_SHA" ]; then mv "$PART" "$FINAL"; echo "DOWNLOAD COMPLETE $(date -u +%FT%TZ)" >> "$LOG"; break; fi
  fi
  sleep 20
done
echo "download loop end $(date -u +%FT%TZ)" >> "$LOG"
