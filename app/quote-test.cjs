/**
 * quote-test.cjs — validates the CapMarkets v2 frontend quote math
 * against @pm-amm/sdk/math. The same quote functions ship in
 * docs/index.html; keep the two in sync.
 *
 * pm-AMM invariant (Moallemi & Robinson dynamic pm-AMM), reserves
 * parameterized by u = Phi^-1(P):
 *   y(u) = L * (u*Phi(u) + phi(u))        NO reserve
 *   x(u) = L * (u*Phi(u) + phi(u) - u)    YES reserve
 *   P    = Phi((y - x) / L) = Phi(u)
 *
 * Buy YES with USDC A (curve amount N, after fee): y' = y + N,
 * x' = x(u') where y(u') = y', tokens out T = N + x - x'.
 * (This is exactly SDK estimateSwapOutput, which is fee-unaware.)
 *
 * Sell YES T tokens: complete-set burn of U USDC moves reserves to
 * (x + T - U, y - U) on the curve. Subtracting coordinates gives
 * u' = (y - x - T) / L directly, then U = y - y(u'). Sell NO is
 * symmetric: u' = (y - x + T) / L, U = x - x(u').
 *
 * Fee (SDK llms.txt): 2% on the USDC leg — off the input on a buy
 * (curve trades 0.98*N), off the curve output on a sell.
 *
 * Units: reserves/L/amounts all in the same unit (micro in the
 * frontend; the math is scale-invariant, checked below).
 */
"use strict";

const math = require("@pm-amm/sdk/math");
const { capitalPhi, phi, phiInv, priceFromReserves, estimateSwapOutput } = math;

const FEE = 0.02;

// --- quote functions (mirrored in docs/index.html) -------------------

function reservesFromU(u, L) {
  const c = capitalPhi(u), p = phi(u);
  return { x: L * (u * c + p - u), y: L * (u * c + p) };
}

function quoteBuy(x, y, L, amountUsdc, side) {
  const net = amountUsdc * (1 - FEE); // fee off the USDC input
  const est = estimateSwapOutput(x, y, L, net, side);
  return {
    output: est.output, // tokens received
    priceBefore: priceFromReserves(x, y, L),
    priceAfter: est.priceAfter,
    priceImpact: est.priceImpact,
    feeUsdc: amountUsdc * FEE,
  };
}

function quoteSell(x, y, L, tokens, side) {
  const priceBefore = priceFromReserves(x, y, L);
  let gross, u2;
  if (side === "yes") {
    u2 = (y - x - tokens) / L;
    gross = y - reservesFromU(u2, L).y;
  } else {
    u2 = (y - x + tokens) / L;
    gross = x - reservesFromU(u2, L).x;
  }
  gross = Math.max(0, gross);
  const priceAfter = capitalPhi(u2);
  return {
    output: gross * (1 - FEE), // USDC received, fee off curve output
    gross,
    priceBefore,
    priceAfter,
    priceImpact: priceBefore > 0 ? Math.abs(priceAfter - priceBefore) / priceBefore : 0,
    feeUsdc: gross * FEE,
  };
}

// Bisection inversion (independent method, same approach as lib.cjs):
// solve for gross USDC out a with the post-burn reserves on the curve.
function findXFromY(yTarget, L) {
  let lo = -6, hi = 6;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (L * (mid * capitalPhi(mid) + phi(mid)) < yTarget) lo = mid; else hi = mid;
  }
  const u = (lo + hi) / 2;
  return L * (u * capitalPhi(u) + phi(u) - u);
}
function findYFromX(xTarget, L) {
  let lo = -6, hi = 6;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (L * (mid * capitalPhi(mid) + phi(mid) - mid) > xTarget) lo = mid; else hi = mid;
  }
  const u = (lo + hi) / 2;
  return L * (u * capitalPhi(u) + phi(u));
}
function quoteSellGrossBisection(x, y, L, tokens, side) {
  let lo = 0, hi = tokens;
  for (let i = 0; i < 60; i++) {
    const a = (lo + hi) / 2;
    const diff = side === "yes"
      ? findXFromY(y - a, L) - (x + tokens - a)
      : findYFromX(x - a, L) - (y + tokens - a);
    // g(a) is increasing in a (dg/da = 1/Phi > 0), g(0) = -tokens:
    // g(a) > 0 means a overshoots the root.
    if (diff > 0) hi = a; else lo = a;
  }
  return (lo + hi) / 2;
}

// --- test harness -----------------------------------------------------

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!cond) failures++;
}
function relClose(a, b, tol) {
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
}

const cases = [];
for (const price of [0.2, 0.5, 0.8]) {
  for (const L of [500, 5000, 250000]) {
    const { x, y } = reservesFromU(phiInv(price), L);
    cases.push({ price, L, x, y });
  }
}

for (const c of cases) {
  const tag = `P=${c.price} L=${c.L}`;
  // sanity: reserves reproduce the price
  check(`${tag} priceFromReserves`, relClose(priceFromReserves(c.x, c.y, c.L), c.price, 1e-3),
    `got ${priceFromReserves(c.x, c.y, c.L).toFixed(4)}`);

  for (const side of ["yes", "no"]) {
    const A = c.L * 0.02; // 2%-of-L trade, non-trivial impact
    const buy = quoteBuy(c.x, c.y, c.L, A, side);

    // 1. Buy quote == SDK estimateSwapOutput on the fee-net amount.
    const est = estimateSwapOutput(c.x, c.y, c.L, A * (1 - FEE), side);
    check(`${tag} buy-${side} == estimateSwapOutput(0.98A)`,
      relClose(buy.output, est.output, 1e-12) && relClose(buy.priceAfter, est.priceAfter, 1e-12),
      `out=${buy.output.toFixed(4)}`);

    // 2. Sell inverts the fee-unaware curve buy exactly:
    //    buy curve amount N -> T tokens; sell T -> gross == N.
    const N = A * (1 - FEE);
    const T = buy.output;
    // post-buy reserves on the curve:
    let x1, y1;
    if (side === "yes") { y1 = c.y + N; x1 = findXFromY(y1, c.L); }
    else { x1 = c.x + N; y1 = findYFromX(x1, c.L); }
    const sellBack = quoteSell(x1, y1, c.L, T, side);
    check(`${tag} sell-${side} inverts curve buy (gross == N)`,
      relClose(sellBack.gross, N, 1e-6), `gross=${sellBack.gross.toFixed(6)} N=${N.toFixed(6)}`);

    // 3. Round trip with fees: buy A -> sell all -> A * 0.98^2.
    check(`${tag} round-trip buy->sell == A*0.98^2`,
      relClose(sellBack.output, A * (1 - FEE) * (1 - FEE), 1e-4),
      `back=${sellBack.output.toFixed(6)} expect=${(A * 0.9604).toFixed(6)}`);

    // 4. Closed-form sell == bisection sell.
    const bis = quoteSellGrossBisection(c.x, c.y, c.L, T, side);
    const closed = quoteSell(c.x, c.y, c.L, T, side).gross;
    check(`${tag} sell-${side} closed-form == bisection`,
      relClose(closed, bis, 1e-5), `closed=${closed.toFixed(6)} bis=${bis.toFixed(6)}`);

    // 5. Post-sell reserves lie on the curve at priceAfter.
    const s2 = quoteSell(c.x, c.y, c.L, T, side);
    const post = side === "yes"
      ? { x: c.x + T - s2.gross, y: c.y - s2.gross }
      : { x: c.x - s2.gross, y: c.y + T - s2.gross };
    check(`${tag} sell-${side} post reserves on curve`,
      relClose(priceFromReserves(post.x, post.y, c.L), s2.priceAfter, 1e-6),
      `P_after=${s2.priceAfter.toFixed(4)}`);

    // 6. Direction sanity: buying YES raises YES price; selling YES lowers it.
    if (side === "yes") {
      check(`${tag} buy-yes raises price, sell-yes lowers it`,
        buy.priceAfter > buy.priceBefore && s2.priceAfter < s2.priceBefore,
        `${buy.priceBefore.toFixed(3)} -> buy ${buy.priceAfter.toFixed(3)} / sell ${s2.priceAfter.toFixed(3)}`);
    }
  }

  // 7. Scale invariance (micro units): x1e6 reserves+amounts -> x1e6 outputs.
  const A = c.L * 0.02;
  const b1 = quoteBuy(c.x, c.y, c.L, A, "yes");
  const b2 = quoteBuy(c.x * 1e6, c.y * 1e6, c.L * 1e6, A * 1e6, "yes");
  check(`${tag} micro scale invariance`, relClose(b2.output, b1.output * 1e6, 1e-9));
}

// 8. Edge: selling an absurd amount never quotes negative or > tokens.
{
  const { x, y } = reservesFromU(0, 1000);
  const s = quoteSell(x, y, 1000, 1e9, "yes");
  check("edge: huge sell clamped to [0, tokens]", s.output >= 0 && s.output <= 1e9, `out=${s.output.toFixed(2)}`);
  const z = quoteBuy(x, y, 1000, 0, "yes");
  check("edge: zero buy quotes zero", z.output === 0);
}

console.log(failures === 0 ? "\nALL QUOTE TESTS PASSED" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
