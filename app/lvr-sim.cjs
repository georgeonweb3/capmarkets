// lvr-sim.cjs — Quantified "Why the pm-AMM" evidence for CapMarkets.
//
// Offline Monte Carlo (no chain, no network). Compares LP terminal wealth
// under arbitrageur-only flow for four pricing mechanisms seeded with the
// same initial pool value, on the pm-AMM paper's own price process:
//
//   * Score S_t: Gaussian random walk, S_0 = 0, vol sigma = 1 / sqrt(day).
//   * Fair YES price P_t = Phi( S_t / sqrt(T - t) ), so P_0 = 0.50.
//   * Terminal outcome: YES iff S_T > 0 (winning token redeems 1 USDC).
//   * Each step, an arbitrageur trades every mechanism to the fair price
//     (standard LVR setup, Milionis et al. / Moallemi & Robinson 2024).
//
// Mechanisms (all seeded at pool value V0 = 200 USDC at P = 0.5, matching
// CapMarkets' 200 mUSDC market seeds):
//   (a) dynamic pm-AMM: L_eff(t) = L0 * sqrt((T-t)/T); released liquidity is
//       withdrawn to the LP wallet each step and held to settlement.
//   (b) static pm-AMM:  L_eff = L0 constant; reserves (x,y) with
//       y - x = L*u, V(P) = L*phi(u), u = Phi^-1(P).
//   (c) constant-product AMM on YES/NO reserves: x*y = k, k = V0^2,
//       P = y/(x+y), V(P) = 2*V0*sqrt(P(1-P)).
//   (d) LMSR: subsidy S0 = b*ln(2) = V0 (b = V0/ln2); arbitrageur trades
//       net YES shares to the fair price each step (complete-set equivalent
//       to trading NO; terminal MM wealth depends only on qY-qN, so this
//       matches buy-only accounting while keeping traded volume net, like
//       the AMMs). LP = subsidising market maker, terminal wealth =
//       subsidy + net cash collected - payout.
//
// Fee treatment (explicit): headline numbers are ZERO-FEE (pure LVR, the
// arbitrageur's extraction with no offsetting fee income). A fee variant
// credits the LP with 1% of arbitrageur trade notional — half of PREDICT's
// 2% swap fee, matching its 50% protocol / 50% creator split for a
// creator who is also the LP. The arbitrageur still trades to fair price
// (fee ignored in the trade decision), so the fee variant is an upper bound
// on fee offset at this arb frequency. Retail (uninformed) flow, the real
// fee source, is not modelled: arb-only is the LP's worst case.
//
// Discrete-time note: arbitrage every dt (headline: hourly). Static
// mechanisms' retained wealth is an upper bound that falls toward 0 as dt
// shrinks (continuous-arb limit); the dynamic pm-AMM's ~50% is
// frequency-invariant. A dt sensitivity table proves both statements.
//
// Uses @pm-amm/sdk/math (phi, capitalPhi, phiInv, priceFromReserves,
// poolValue, expectedDailyLvr, expectedTerminalWealth). Deterministic:
// seeded RNG, common random numbers across mechanisms and configs.
//
// Run:  node app/lvr-sim.cjs     (writes evidence/lvr-sim-2026-12-03.json)

"use strict";
const fs = require("fs");
const path = require("path");
const M = require("./node_modules/@pm-amm/sdk/dist/math.cjs");

// ---------------------------------------------------------------- params
const SEED = 20261203;
const N_PATHS = 2000;
const V0 = 200; // initial pool value (USDC) at P=0.5, all mechanisms
const SIGMA = 1; // score vol per sqrt(day)
const BASE_DT = 1 / 144; // 10-minute base grid for paired paths
const MAX_DAYS = 7;
const LP_FEE_RATE = 0.01; // LP share: half of PREDICT's 2% fee

const L0 = V0 / M.phi(0); // pm-AMM L with poolValue(0.5, L0) = V0
const CP_K = V0 * V0; // CPMM k with V(0.5) = sqrt(k) = V0
const LMSR_B = V0 / Math.LN2; // LMSR b with max loss b*ln2 = V0

// ---------------------------------------------------------------- RNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeNormal(rng) {
  let spare = null;
  return function () {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0, v = 0, s = 0;
    do { u = rng() * 2 - 1; v = rng() * 2 - 1; s = u * u + v * v; } while (s >= 1 || s === 0);
    const mul = Math.sqrt((-2 * Math.log(s)) / s);
    spare = v * mul;
    return u * mul;
  };
}

// ------------------------------------------------- mechanism primitives
// pm-AMM reserves at score-z u = Phi^-1(P): y = L(u*Phi(u)+phi(u)), x = y - L*u
function pmReserves(u, L) {
  const Phi = M.capitalPhi(u), ph = M.phi(u);
  const y = L * (u * Phi + ph);
  const x = y - L * u;
  return { x, y };
}
function cpReserves(P) {
  const p = Math.min(1 - 1e-9, Math.max(1e-9, P));
  return { x: Math.sqrt(CP_K * (1 - p) / p), y: Math.sqrt(CP_K * p / (1 - p)) };
}
function lmsrCost(qY, qN) {
  const a = qY / LMSR_B, b = qN / LMSR_B, mx = Math.max(a, b);
  return LMSR_B * (mx + Math.log(Math.exp(a - mx) + Math.exp(b - mx)));
}
function binEntropy(P) {
  const p = Math.min(1 - 1e-12, Math.max(1e-12, P));
  return -p * Math.log(p) - (1 - p) * Math.log(1 - p);
}

// ------------------------------------------------------------- buckets
const BUCKETS = [
  { key: "<0.1", lo: 0, hi: 0.1 },
  { key: "0.1-0.3", lo: 0.1, hi: 0.3 },
  { key: "0.3-0.5", lo: 0.3, hi: 0.5 },
  { key: "0.5-0.7", lo: 0.5, hi: 0.7 },
  { key: "0.7-0.9", lo: 0.7, hi: 0.9 },
  { key: ">0.9", lo: 0.9, hi: 1.0001 },
];
function bucketOf(p) {
  for (const b of BUCKETS) if (p >= b.lo && p < b.hi) return b.key;
  return ">0.9";
}
function newBucketAcc() {
  const o = {};
  for (const b of BUCKETS) o[b.key] = { n: 0, loss: 0, vDt: 0, exposure: 0 };
  return o;
}
function addBucket(acc, pMid, loss, vBefore, dtDays, tauDays) {
  const a = acc[bucketOf(pMid)];
  a.n += 1;
  a.loss += loss;
  a.vDt += vBefore * dtDays;
  a.exposure += vBefore * dtDays / (2 * tauDays); // pm-AMM theory: loss = exposure
}

// ------------------------------------------------------- one path runner
// zBase: standard normals on the 10-min base grid (length MAX_DAYS*144).
// Returns per-mechanism { wealth, wealthWithFees, cumLoss, feeIncome }.
function runPath(zBase, Tdays, dtDays, bucketAccs, diag) {
  const stepsPerDay = Math.round(1 / dtDays);
  const nSteps = Tdays * stepsPerDay;
  const basePerStep = Math.round(dtDays / BASE_DT);
  const sqrtBaseDt = Math.sqrt(BASE_DT) * SIGMA;

  // score at step boundaries
  const S = new Float64Array(nSteps + 1);
  for (let k = 1; k <= nSteps; k++) {
    let s = S[k - 1];
    const off = (k - 1) * basePerStep;
    for (let j = 0; j < basePerStep; j++) s += zBase[off + j] * sqrtBaseDt;
    S[k] = s;
  }
  const yesWins = S[nSteps] > 0;

  // fair price / z at each boundary t_k < T (u_k = S_k / sqrt(T - t_k))
  const U = new Float64Array(nSteps);
  const P = new Float64Array(nSteps);
  for (let k = 0; k < nSteps; k++) {
    const tau = Tdays - k * dtDays;
    U[k] = S[k] / Math.sqrt(tau);
    P[k] = M.capitalPhi(U[k]);
  }

  const out = {};

  // ---- (b) static pm-AMM
  {
    let r = pmReserves(U[0], L0);
    let cumLoss = 0, fees = 0;
    for (let k = 0; k < nSteps - 1; k++) {
      const rN = pmReserves(U[k + 1], L0);
      const vBefore = M.poolValue(P[k], L0);
      const rebal = P[k + 1] * r.x + (1 - P[k + 1]) * r.y;
      const loss = rebal - M.poolValue(P[k + 1], L0);
      cumLoss += loss;
      const notional = P[k + 1] * Math.max(r.x - rN.x, 0) + (1 - P[k + 1]) * Math.max(r.y - rN.y, 0);
      fees += LP_FEE_RATE * notional;
      if (bucketAccs) addBucket(bucketAccs.staticPm, (P[k] + P[k + 1]) / 2, loss, vBefore, dtDays, Tdays - k * dtDays);
      r = rN;
    }
    const wealth = yesWins ? r.x : r.y;
    out.staticPm = { wealth, wealthWithFees: wealth + fees, cumLoss, feeIncome: fees };
  }

  // ---- (a) dynamic pm-AMM: arb at current L_eff, then release liquidity
  {
    let L = L0;
    let r = pmReserves(U[0], L);
    let walletX = 0, walletY = 0, cumLoss = 0, fees = 0;
    for (let k = 0; k < nSteps - 1; k++) {
      const rN = pmReserves(U[k + 1], L);
      const vBefore = M.poolValue(P[k], L);
      const rebal = P[k + 1] * r.x + (1 - P[k + 1]) * r.y;
      const loss = rebal - M.poolValue(P[k + 1], L);
      cumLoss += loss;
      const notional = P[k + 1] * Math.max(r.x - rN.x, 0) + (1 - P[k + 1]) * Math.max(r.y - rN.y, 0);
      fees += LP_FEE_RATE * notional;
      if (bucketAccs) addBucket(bucketAccs.dynamicPm, (P[k] + P[k + 1]) / 2, loss, vBefore, dtDays, Tdays - k * dtDays);
      // release to L_eff(t_{k+1})
      const tauNew = Tdays - (k + 1) * dtDays;
      const Lnew = L0 * Math.sqrt(tauNew / Tdays);
      const f = 1 - Lnew / L;
      walletX += f * rN.x; walletY += f * rN.y;
      r = { x: rN.x * (1 - f), y: rN.y * (1 - f) };
      L = Lnew;
    }
    // final interval to expiry: release everything (L_eff(T) = 0)
    walletX += r.x; walletY += r.y;
    const wealth = yesWins ? walletX : walletY;
    out.dynamicPm = { wealth, wealthWithFees: wealth + fees, cumLoss, feeIncome: fees };
  }

  // ---- (c) constant-product AMM
  {
    let r = cpReserves(P[0]);
    let cumLoss = 0, fees = 0;
    for (let k = 0; k < nSteps - 1; k++) {
      const rN = cpReserves(P[k + 1]);
      const vBefore = P[k] * r.x + (1 - P[k]) * r.y;
      const rebal = P[k + 1] * r.x + (1 - P[k + 1]) * r.y;
      const vAfter = P[k + 1] * rN.x + (1 - P[k + 1]) * rN.y;
      const loss = rebal - vAfter;
      cumLoss += loss;
      const notional = P[k + 1] * Math.max(r.x - rN.x, 0) + (1 - P[k + 1]) * Math.max(r.y - rN.y, 0);
      fees += LP_FEE_RATE * notional;
      if (bucketAccs) addBucket(bucketAccs.cpmm, (P[k] + P[k + 1]) / 2, loss, vBefore, dtDays, Tdays - k * dtDays);
      if (diag) diag.cpInvariantErr = Math.max(diag.cpInvariantErr, Math.abs(rN.x * rN.y - CP_K) / CP_K);
      r = rN;
    }
    const wealth = yesWins ? r.x : r.y;
    out.cpmm = { wealth, wealthWithFees: wealth + fees, cumLoss, feeIncome: fees };
  }

  // ---- (d) LMSR (net-trading arbitrageur; LP = subsidising market maker)
  {
    let qY = 0, cash = 0, cumLoss = 0, fees = 0;
    const C0 = lmsrCost(0, 0);
    for (let k = 0; k < nSteps - 1; k++) {
      const pN = Math.min(1 - 1e-9, Math.max(1e-9, P[k + 1]));
      const sTarget = LMSR_B * Math.log(pN / (1 - pN));
      const vBefore = V0 + cash - P[k] * qY;
      if (diag) {
        const err = Math.abs(vBefore - LMSR_B * binEntropy(P[k]));
        diag.lmsrWealthErr = Math.max(diag.lmsrWealthErr, err);
      }
      const rebal = V0 + cash - P[k + 1] * qY;
      const ds = sTarget - qY;
      qY = sTarget;
      const pay = lmsrCost(qY, 0) - C0 - cash; // negative when arb sells back
      cash += pay;
      // Fee base: dollar value of the cheap outcome traded (arb routes via
      // complete sets through min(P,1-P), matching the AMMs' received-value
      // notional; trading the expensive side would inflate LMSR volume ~9x
      // at P=0.9 for the same arb profit).
      fees += LP_FEE_RATE * Math.min(P[k + 1], 1 - P[k + 1]) * Math.abs(ds);
      const vAfter = V0 + cash - P[k + 1] * qY;
      const loss = rebal - vAfter;
      cumLoss += loss;
      if (bucketAccs) addBucket(bucketAccs.lmsr, (P[k] + P[k + 1]) / 2, loss, vBefore, dtDays, Tdays - k * dtDays);
    }
    const wealth = V0 + cash - (yesWins ? qY : 0);
    out.lmsr = { wealth, wealthWithFees: wealth + fees, cumLoss, feeIncome: fees };
  }

  return out;
}

// ------------------------------------------------------------ statistics
function stats(arr) {
  const n = arr.length;
  const sorted = [...arr].sort((a, b) => a - b);
  const mean = arr.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
  const decileN = Math.max(1, Math.floor(n / 10));
  const worstDecileMean = sorted.slice(0, decileN).reduce((s, v) => s + v, 0) / decileN;
  return {
    mean, sd, se: sd / Math.sqrt(n),
    median: sorted[Math.floor(n / 2)],
    p10: sorted[Math.floor(n * 0.1)],
    p90: sorted[Math.floor(n * 0.9)],
    worstDecileMean,
    retainedPct: mean / V0 * 100,
    shareBelow5pct: arr.filter((v) => v < 0.05 * V0).length / n * 100,
  };
}
const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;

// ------------------------------------------------------------------ main
function runConfig(Tdays, dtDays, paths, collectBuckets) {
  const keys = ["dynamicPm", "staticPm", "cpmm", "lmsr"];
  const wealth = {}, wealthFees = {}, lossPlusWealth = {}, feeInc = {};
  for (const k of keys) { wealth[k] = []; wealthFees[k] = []; lossPlusWealth[k] = []; feeInc[k] = []; }
  const bucketAccs = collectBuckets
    ? { dynamicPm: newBucketAcc(), staticPm: newBucketAcc(), cpmm: newBucketAcc(), lmsr: newBucketAcc() }
    : null;
  const diag = { cpInvariantErr: 0, lmsrWealthErr: 0 };
  let firstStepLossStatic = 0;
  for (const z of paths) {
    const res = runPath(z, Tdays, dtDays, bucketAccs, diag);
    for (const k of keys) {
      wealth[k].push(res[k].wealth);
      wealthFees[k].push(res[k].wealthWithFees);
      lossPlusWealth[k].push(res[k].cumLoss + res[k].wealth);
      feeInc[k].push(res[k].feeIncome);
    }
  }
  // first-step LVR diagnostic (static pm, P0=0.5): mean loss over step 1 / dt
  {
    let acc = 0;
    const nSteps = Tdays * Math.round(1 / dtDays);
    const basePerStep = Math.round(dtDays / BASE_DT);
    for (const z of paths) {
      let s1 = 0;
      for (let j = 0; j < basePerStep; j++) s1 += z[j] * Math.sqrt(BASE_DT) * SIGMA;
      const tau1 = Tdays - dtDays;
      const u1 = s1 / Math.sqrt(tau1);
      const P1 = M.capitalPhi(u1);
      const r0 = pmReserves(0, L0);
      const rebal = P1 * r0.x + (1 - P1) * r0.y;
      acc += rebal - M.poolValue(P1, L0);
    }
    firstStepLossStatic = acc / paths.length;
  }
  const summary = {};
  for (const k of keys) {
    summary[k] = {
      ...stats(wealth[k]),
      meanWithFees: wealthFees[k].reduce((s, v) => s + v, 0) / wealthFees[k].length,
      retainedWithFeesPct: wealthFees[k].reduce((s, v) => s + v, 0) / wealthFees[k].length / V0 * 100,
      meanFeeIncome: feeInc[k].reduce((s, v) => s + v, 0) / feeInc[k].length,
      lossPlusWealth: stats(lossPlusWealth[k]),
    };
  }
  // paired (same-path) differences vs dynamic pm-AMM: tighter CIs via CRN
  const paired = {};
  for (const k of ["staticPm", "cpmm", "lmsr"]) {
    const diffs = wealth.dynamicPm.map((v, i) => v - wealth[k][i]);
    const ds = stats(diffs);
    paired[k] = {
      meanDiff: ds.mean, se: ds.se,
      dynamicWinSharePct: diffs.filter((d) => d > 0).length / diffs.length * 100,
    };
  }
  let buckets = null;
  if (bucketAccs) {
    buckets = {};
    for (const k of keys) {
      buckets[k] = {};
      for (const b of BUCKETS) {
        const a = bucketAccs[k][b.key];
        buckets[k][b.key] = {
          steps: a.n,
          meanLossPerDay: a.n ? a.loss / (a.n * dtDays) : 0,
          fracLossPctPerDay: a.vDt ? a.loss / a.vDt * 100 : 0,
          lvrCoefficient: a.exposure ? a.loss / a.exposure : 0,
        };
      }
    }
  }
  return { Tdays, dtDays, summary, paired, buckets, diag, firstStepLossStatic };
}

function main() {
  const rng = mulberry32(SEED);
  const randn = makeNormal(rng);
  const baseLen = MAX_DAYS * 144;
  const paths = [];
  for (let i = 0; i < N_PATHS; i++) {
    const z = new Float64Array(baseLen);
    for (let j = 0; j < baseLen; j++) z[j] = randn();
    paths.push(z);
  }

  // ---------------- sanity checks (pre-run)
  const checks = [];
  // 1. priceFromReserves round-trip via phiInv
  let maxRtErr = 0;
  for (let p = 0.01; p <= 0.9901; p += 0.01) {
    const u = M.phiInv(p);
    const r = pmReserves(u, L0);
    const back = M.priceFromReserves(r.x, r.y, L0);
    maxRtErr = Math.max(maxRtErr, Math.abs(back - p));
  }
  checks.push({ name: "priceFromReserves round-trip (phiInv -> reserves -> price), P in [0.01,0.99]", value: maxRtErr, tol: 0.005, pass: maxRtErr < 0.005 });
  // 2. pool value calibration
  const pvErr = Math.abs(M.poolValue(0.5, L0) - V0);
  checks.push({ name: "poolValue(0.5, L0) = 200", value: pvErr, tol: 1e-9, pass: pvErr < 1e-9 });
  // 3. CPMM calibration
  const cp0 = cpReserves(0.5);
  const cpErr = Math.abs(0.5 * cp0.x + 0.5 * cp0.y - V0);
  checks.push({ name: "CPMM pool value at P=0.5 = 200 (k=V0^2)", value: cpErr, tol: 1e-9, pass: cpErr < 1e-9 });
  // 4. LMSR calibration
  const lmsrErr = Math.abs(LMSR_B * Math.LN2 - V0);
  checks.push({ name: "LMSR max loss b*ln2 = 200", value: lmsrErr, tol: 1e-9, pass: lmsrErr < 1e-9 });

  // ---------------- headline run: 3-day, hourly arb
  const main3 = runConfig(3, 1 / 24, paths, true);

  // 5. dynamic pm-AMM mean vs paper E[W_T] = W0/2
  const dyn = main3.summary.dynamicPm;
  const dynTheory = M.expectedTerminalWealth(V0);
  const dynZ = Math.abs(dyn.mean - dynTheory) / dyn.se;
  checks.push({ name: `dynamic pm-AMM mean terminal wealth vs expectedTerminalWealth(200)=${dynTheory} (z-score)`, value: r3(dynZ), tol: 3, pass: dynZ <= 3 });
  // 6. accounting identity: E[cumLoss + W_T] = V0 (martingale)
  for (const k of ["dynamicPm", "staticPm", "cpmm", "lmsr"]) {
    const lw = main3.summary[k].lossPlusWealth;
    const z = Math.abs(lw.mean - V0) / lw.se;
    checks.push({ name: `accounting E[cumLoss+W_T]=200 for ${k} (z-score)`, value: r3(z), tol: 3.5, pass: z <= 3.5 });
  }
  // 7. CPMM invariant + LMSR wealth identity during run
  checks.push({ name: "CPMM invariant x*y=k max rel err", value: main3.diag.cpInvariantErr, tol: 1e-9, pass: main3.diag.cpInvariantErr < 1e-9 });
  checks.push({ name: "LMSR marked wealth = b*H(P) max abs err (USDC)", value: r3(main3.diag.lmsrWealthErr), tol: 0.01, pass: main3.diag.lmsrWealthErr < 0.01 });
  // 8. first-step LVR rate vs SDK expectedDailyLvr
  const sdkRate = M.expectedDailyLvr(0.5, L0, 3 * 86400);
  const simRate = main3.firstStepLossStatic / (1 / 24);
  const rateRelErr = Math.abs(simRate - sdkRate) / sdkRate;
  checks.push({ name: `static pm first-step LVR rate vs expectedDailyLvr (sim ${r2(simRate)}/day, SDK ${r2(sdkRate)}/day, rel err)`, value: r3(rateRelErr), tol: 0.15, pass: rateRelErr < 0.15 });

  // ---------------- sensitivities
  const sensT = [1, 3, 7].map((T) => runConfig(T, 1 / 24, paths, false));
  const sensDt = [
    { label: "6h", dt: 6 / 24 },
    { label: "1h", dt: 1 / 24 },
    { label: "10min", dt: 1 / 144 },
  ].map((c) => ({ label: c.label, ...runConfig(3, c.dt, paths, false) }));

  // theoretical static-pm discrete expectation: E[V(P_last)] = L/sqrt(2pi(1+(T-dt)/dt))
  const theoryStatic = (T, dt) => L0 / Math.sqrt(2 * Math.PI * (1 + (T - dt) / dt));

  // ---------------- print
  const NAMES = { dynamicPm: "Dynamic pm-AMM", staticPm: "Static pm-AMM", cpmm: "Constant-product", lmsr: "LMSR" };
  console.log("=== CapMarkets pm-AMM LVR simulation ===");
  console.log(`seed=${SEED} paths=${N_PATHS} V0=${V0} USDC sigma=${SIGMA}/sqrt(day) L0=${r2(L0)} b(LMSR)=${r2(LMSR_B)} k(CPMM)=${CP_K}`);
  console.log(`Headline: 3-day market, P0=0.50, hourly arbitrage, zero fees (fee variant separate).`);
  console.log("");
  console.log("--- Sanity checks ---");
  for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name}: ${c.value} (tol ${c.tol})`);
  console.log("");
  console.log("--- LP terminal wealth, 3-day hourly arb, zero fees (USDC of 200 seeded) ---");
  console.log("| Mechanism | Mean | Retained | Median | p10 | Worst-decile mean | P(retain<5%) | With 1% LP fee: mean (retained) |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const k of ["dynamicPm", "staticPm", "cpmm", "lmsr"]) {
    const s = main3.summary[k];
    console.log(`| ${NAMES[k]} | ${r2(s.mean)} ±${r2(s.se)} | ${r2(s.retainedPct)}% | ${r2(s.median)} | ${r2(s.p10)} | ${r2(s.worstDecileMean)} | ${r2(s.shareBelow5pct)}% | ${r2(s.meanWithFees)} (${r2(s.retainedWithFeesPct)}%, fees +${r2(s.meanFeeIncome)}) |`);
  }
  console.log(`Theory: dynamic E[W_T]=${dynTheory} (paper W0/2); static pm discrete E[V(P_last)]=${r2(theoryStatic(3, 1 / 24))} (continuous limit 0).`);
  for (const k of ["cpmm", "staticPm", "lmsr"]) {
    const p = main3.paired[k];
    console.log(`Paired same-path: dynamic pm-AMM beats ${NAMES[k]} by ${r2(p.meanDiff)} ±${r2(p.se)} USDC on average; dynamic ends richer on ${r2(p.dynamicWinSharePct)}% of paths.`);
  }
  console.log("");
  console.log("--- LVR rate by price bucket (3-day hourly; bucket by step-midpoint fair price) ---");
  console.log("LVR coefficient = loss / (pool value x dt/(2*tau)); pm-AMM theory = 1.00 at every price.");
  console.log("| Bucket | Dyn pm coeff | Static pm coeff | CPMM coeff | LMSR coeff | Dyn pm $/day | CPMM $/day | Dyn pm %/day | CPMM %/day |");
  console.log("|---|---|---|---|---|---|---|---|---|");
  for (const b of BUCKETS) {
    const d = main3.buckets.dynamicPm[b.key], s = main3.buckets.staticPm[b.key], c = main3.buckets.cpmm[b.key], l = main3.buckets.lmsr[b.key];
    console.log(`| ${b.key} | ${r3(d.lvrCoefficient)} | ${r3(s.lvrCoefficient)} | ${r3(c.lvrCoefficient)} | ${r3(l.lvrCoefficient)} | ${r2(d.meanLossPerDay)} | ${r2(c.meanLossPerDay)} | ${r2(d.fracLossPctPerDay)} | ${r2(c.fracLossPctPerDay)} |`);
  }
  console.log("");
  console.log("--- Sensitivity: market length (hourly arb), retained % of 200 ---");
  console.log("| Horizon | Dynamic pm-AMM | Static pm-AMM | CPMM | LMSR |");
  console.log("|---|---|---|---|---|");
  for (const r of sensT) {
    console.log(`| ${r.Tdays}d | ${r2(r.summary.dynamicPm.retainedPct)}% (${r2(r.summary.dynamicPm.mean)}) | ${r2(r.summary.staticPm.retainedPct)}% (${r2(r.summary.staticPm.mean)}) | ${r2(r.summary.cpmm.retainedPct)}% (${r2(r.summary.cpmm.mean)}) | ${r2(r.summary.lmsr.retainedPct)}% (${r2(r.summary.lmsr.mean)}) |`);
  }
  console.log("");
  console.log("--- Sensitivity: arbitrage frequency (3-day), retained % of 200 ---");
  console.log("| Arb interval | Dynamic pm-AMM | Static pm-AMM | CPMM | LMSR |");
  console.log("|---|---|---|---|---|");
  for (const r of sensDt) {
    console.log(`| ${r.label} | ${r2(r.summary.dynamicPm.retainedPct)}% | ${r2(r.summary.staticPm.retainedPct)}% | ${r2(r.summary.cpmm.retainedPct)}% | ${r2(r.summary.lmsr.retainedPct)}% |`);
  }

  // ---------------- evidence JSON
  const evidence = {
    generated: "2026-12-03",
    description: "Offline LVR Monte Carlo for CapMarkets 'Why the pm-AMM' appendix. Gaussian score dynamics, arbitrageur-only flow, common random numbers.",
    seed: SEED,
    params: {
      nPaths: N_PATHS, V0, sigmaPerSqrtDay: SIGMA, L0: r3(L0), cpmmK: CP_K, lmsrB: r3(LMSR_B),
      lpFeeRateVariant: LP_FEE_RATE, baseGridMinutes: 10,
      headline: { Tdays: 3, dtHours: 1 },
      feeTreatment: "Headline zero-fee (pure LVR). Fee variant credits LP 1% of arb notional (half of PREDICT 2% fee); arb ignores fee in trade decision (upper bound on fee offset).",
    },
    checks,
    headline3dHourly: Object.fromEntries(Object.entries(main3.summary).map(([k, s]) => [k, {
      mean: r2(s.mean), se: r2(s.se), sd: r2(s.sd), median: r2(s.median), p10: r2(s.p10), p90: r2(s.p90),
      worstDecileMean: r2(s.worstDecileMean), retainedPct: r2(s.retainedPct), shareBelow5pct: r2(s.shareBelow5pct),
      meanWithFees: r2(s.meanWithFees), retainedWithFeesPct: r2(s.retainedWithFeesPct), meanFeeIncome: r2(s.meanFeeIncome),
    }])),
    theory: {
      dynamicExpectedTerminalWealth: dynTheory,
      staticPmDiscreteExpected: r2(theoryStatic(3, 1 / 24)),
      sdkExpectedDailyLvrAtSeed: r2(sdkRate),
      simFirstStepDailyLvrRate: r2(simRate),
    },
    buckets: Object.fromEntries(Object.entries(main3.buckets).map(([k, v]) => [k,
      Object.fromEntries(Object.entries(v).map(([b, a]) => [b, {
        steps: a.steps, meanLossPerDay: r2(a.meanLossPerDay),
        fracLossPctPerDay: r2(a.fracLossPctPerDay), lvrCoefficient: r3(a.lvrCoefficient),
      }]))])),
    pairedVsDynamic: Object.fromEntries(Object.entries(main3.paired).map(([k, p]) => [k, {
      meanDiff: r2(p.meanDiff), se: r2(p.se), dynamicWinSharePct: r2(p.dynamicWinSharePct),
    }])),
    sensitivityHorizon: sensT.map((r) => ({
      Tdays: r.Tdays,
      dynamicPmRetainedPct: r2(r.summary.dynamicPm.retainedPct), dynamicPmMean: r2(r.summary.dynamicPm.mean), dynamicPmSe: r2(r.summary.dynamicPm.se),
      staticPmRetainedPct: r2(r.summary.staticPm.retainedPct), staticPmMean: r2(r.summary.staticPm.mean),
      cpmmRetainedPct: r2(r.summary.cpmm.retainedPct), cpmmMean: r2(r.summary.cpmm.mean),
      lmsrRetainedPct: r2(r.summary.lmsr.retainedPct), lmsrMean: r2(r.summary.lmsr.mean),
    })),
    sensitivityArbFrequency: sensDt.map((r) => ({
      arbInterval: r.label,
      dynamicPmRetainedPct: r2(r.summary.dynamicPm.retainedPct),
      staticPmRetainedPct: r2(r.summary.staticPm.retainedPct),
      cpmmRetainedPct: r2(r.summary.cpmm.retainedPct),
      lmsrRetainedPct: r2(r.summary.lmsr.retainedPct),
    })),
  };
  const outPath = path.join(__dirname, "..", "evidence", "lvr-sim-2026-12-03.json");
  fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2) + "\n");
  console.log(`\nWrote ${outPath}`);
  const failed = checks.filter((c) => !c.pass);
  if (failed.length) { console.log(`WARNING: ${failed.length} sanity check(s) FAILED`); process.exitCode = 1; }
  else console.log("All sanity checks PASS.");
}

main();
