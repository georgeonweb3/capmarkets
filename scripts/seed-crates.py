#!/usr/bin/env python3
"""
seed-crates.py — pre-download every .crate in the CapMarkets lockfile
into cargo's registry cache, so `anchor build` never has to fetch them
through the stalling egress proxy.

Why: cargo's own .crate downloads stall at 0 bytes through the proxy
(cargo metadata sat 7+ min with 0 of 165 crates), while curl completes
the same files (~5 KB/s, bursty but it finishes). Cargo reuses a cached
.crate when its SHA-256 matches the lockfile checksum — no re-download.

Usage:
    python3 seed-crates.py [lockfile] [cache-dir] [workers]
Defaults: programs/capmarkets/Cargo.lock,
          ~/.cargo/registry/cache/127.0.0.1-8c7ae9a6e428fc61 (the local
          sparse index's hash dir), 8 workers.
Re-runnable: skips files already present with a matching checksum.
"""
import hashlib
import os
import subprocess
import sys
import tomllib
from concurrent.futures import ThreadPoolExecutor, as_completed

LOCK = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser(
    "~/workspace/scratch/x-posts-2026-11-26/batch-1006/solana-perps-prediction-hackathon/capmarkets/programs/capmarkets/Cargo.lock"
)
CACHE = sys.argv[2] if len(sys.argv) > 2 else os.path.expanduser(
    "~/.cargo/registry/cache/127.0.0.1-8c7ae9a6e428fc61"
)
WORKERS = int(sys.argv[3]) if len(sys.argv) > 3 else 8


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def fetch_one(pkg):
    name, version, checksum = pkg
    dest = os.path.join(CACHE, f"{name}-{version}.crate")
    if os.path.exists(dest):
        try:
            if sha256(dest) == checksum:
                return (name, version, "cached-ok")
        except OSError:
            pass
    url = f"https://static.crates.io/crates/{name}/{name}-{version}.crate"
    for attempt in range(1, 4):
        r = subprocess.run(
            ["curl", "-s", "-L", "--max-time", "600", "-o", dest, url],
            capture_output=True,
        )
        if r.returncode == 0 and os.path.exists(dest):
            try:
                if sha256(dest) == checksum:
                    return (name, version, f"downloaded (try {attempt})")
            except OSError:
                pass
            try:
                os.unlink(dest)
            except OSError:
                pass
    return (name, version, "FAILED")


def main():
    with open(LOCK, "rb") as f:
        lock = tomllib.load(f)
    pkgs = []
    for p in lock["package"]:
        if "checksum" in p:  # path deps (capmarkets itself) have none
            pkgs.append((p["name"], p["version"], p["checksum"]))
    os.makedirs(CACHE, exist_ok=True)
    print(f"{len(pkgs)} crates to seed into {CACHE} ({WORKERS} workers)")
    ok = cached = failed = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = {ex.submit(fetch_one, p): p for p in pkgs}
        for fut in as_completed(futs):
            name, version, status = fut.result()
            if status == "cached-ok":
                cached += 1
            elif status.startswith("downloaded"):
                ok += 1
                print(f"  ok {name}-{version}")
            else:
                failed += 1
                print(f"  FAILED {name}-{version}")
    print(f"done: {ok} downloaded, {cached} already cached, {failed} failed")
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
