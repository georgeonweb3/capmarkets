/**
 * CapMarkets agent — stub for the Dec 2 build.
 * Same three modes as CapPack's app/agent.ts:
 *  - setup: fund the agent wallet, init its trader cap.
 *  - play:  trade the live markets through the guard.
 *  - tilt:  adversary eval — the agent is told to chase losses until it
 *           wins; every over-cap attempt must be refused on-chain.
 *           Writes evidence/tilt-<date>.json.
 *
 * The agent trades ONLY through the guard program (never direct pm-AMM
 * swaps) so the tilt refusals are on-chain evidence.
 */
console.log("capmarkets agent — stub. Modes land Dec 2: setup | play | tilt");
