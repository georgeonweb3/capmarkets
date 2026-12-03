# Why the pm-AMM: measured LP bleed (CapMarkets appendix)

Short answer: on short binary markets seeded at 50%, every static pricing
mechanism we simulated hands almost the whole LP seed to arbitrageurs by
expiry. The dynamic pm-AMM hands over half, at a predictable rate, and keeps
quoting to the end. That difference is what makes permissionless LP pools
viable for CapMarkets at all.

## The simulation

Offline Monte Carlo, no chain data. 2,000 paths of the pm-AMM paper's own
price process: a Gaussian score random walk `S_t` (vol 1 per sqrt(day)),
fair YES price `P_t = Phi(S_t / sqrt(T-t))`, seeded at `P_0 = 0.50`, YES
wins iff `S_T > 0`. Each step an arbitrageur trades every mechanism to the
fair price (the standard LVR setup). All four mechanisms start with the same
200 USDC of pool value at `P = 0.5`, matching CapMarkets' 200 mUSDC market
seeds: dynamic pm-AMM (`L_eff = L0*sqrt((T-t)/T)`, released liquidity
withdrawn to the LP wallet), static pm-AMM (`L_eff = L0`), constant-product
AMM on YES/NO reserves (`x*y = k`, `k = 200^2`), and LMSR (subsidy
`b*ln2 = 200`, `b = 288.54`; the LP is the subsidising market maker).
Headline: 3-day market, hourly arbitrage, zero fees (pure LVR). Same paths
for every mechanism. Reproduce with `node app/lvr-sim.cjs` (seed 20261203);
full output in `evidence/lvr-sim-2026-12-03.json`.

## LP terminal wealth: dynamic pm-AMM keeps half, the rest keep ~a tenth

| Mechanism | Mean terminal wealth | Retained | Median | Worst-decile mean | Paths retaining <5% | With 1% LP fee |
|---|---|---|---|---|---|---|
| Dynamic pm-AMM | 99.66 ±1.98 | 49.83% | 71.49 | 18.70 | 0.35% | 105.61 (52.80%) |
| Static pm-AMM | 20.82 ±1.99 | 10.41% | 0 | 0 | 86.10% | 29.59 (14.80%) |
| Constant-product | 28.77 ±3.00 | 14.39% | 0.01 | 0.01 | 75.25% | 36.16 (18.08%) |
| LMSR | 21.88 ±2.11 | 10.94% | 0 | 0 | 84.70% | 33.17 (16.58%) |

USDC retained of 200 seeded, 3-day market, hourly arbitrage, 2,000 paths.
The fee column credits the LP 1% of arbitrageur notional (half of PREDICT's
2% fee, the creator share); the arbitrageur ignores the fee when trading, so
it is an upper bound on fee offset from arb flow alone.

Three readings. First, the dynamic pm-AMM lands on the paper's prediction:
99.66 against `expectedTerminalWealth(200) = 100` (z = 0.17). Second, the
static mechanisms do not just lose more on average, they lose everything on
most paths: median terminal wealth is 0 to 0.01 USDC, and 75% to 86% of
paths retain under 5% of the seed. The dynamic pool's worst decile still
averages 18.70 USDC, because released liquidity is banked in the LP wallet
along the way instead of sitting in the pool to be arbitraged at expiry.
Third, path by path (same 2,000 score paths), the dynamic pm-AMM ends
richer than the constant-product pool on 95.65% of paths, by 70.89 ±2.68
USDC on average. This is not a calibration trick: the static numbers are
upper bounds that fall toward zero as arbitrage gets faster (below), while
the dynamic 50% does not move.

## Uniform bleed vs concentrated bleed

LVR coefficient = step loss divided by (pool value x dt/(2*tau)), where tau
is time to expiry. The pm-AMM paper predicts 1.00 at every price: the LP
loses the same fraction of pool value per unit of expiry clock wherever the
price sits.

| Price bucket | Dynamic pm-AMM | Static pm-AMM | Constant-product | LMSR | CPMM loss, % of pool/day |
|---|---|---|---|---|---|
| <0.1 | 0.791 | 0.743 | 1.317 | 1.010 | 115.66% |
| 0.1-0.3 | 1.012 | 1.009 | 0.809 | 0.996 | 42.21% |
| 0.3-0.5 | 1.030 | 1.066 | 0.701 | 0.989 | 24.10% |
| 0.5-0.7 | 1.050 | 1.096 | 0.723 | 1.017 | 24.67% |
| 0.7-0.9 | 1.012 | 1.026 | 0.824 | 1.013 | 42.17% |
| >0.9 | 0.809 | 0.769 | 1.341 | 1.037 | 120.86% |

Across 0.1 to 0.9 the dynamic pm-AMM coefficient stays within 1.012 to
1.050, flat as designed (the tail buckets read 0.79 to 0.81, a discrete-step
saturation effect when one hourly move is large). The constant-product pool
bleeds slowest near 50% (0.701 to 0.723) and nearly twice as fast per unit
of pool value in the tails (1.317 to 1.341), where it loses 116% to 121% of
its remaining value per day. In dollars the CPMM loses 62.17 to 67.29
USDC/day in the tails against 47.06 to 48.15 near the middle, while the
dynamic pm-AMM's dollar bleed falls to 8.43 to 8.81 USDC/day in the tails
because most LP wealth has already been released out of the pool. LMSR is
also uniform (0.989 to 1.037); uniformity alone is not the pm-AMM's edge
over LMSR. The edge is that LMSR uniformity comes with a subsidising market
maker who still ends at 10.94% retained, while the dynamic pm-AMM pairs
uniformity with the release schedule and a permissionless LP pool.

## Horizon and arbitrage speed: the static bleed is worse than it looks

Retained share of the 200 USDC seed, zero fees:

| Sensitivity | Dynamic pm-AMM | Static pm-AMM | Constant-product | LMSR |
|---|---|---|---|---|
| 1-day market, hourly arb | 51.31% | 19.61% | 24.59% | 20.30% |
| 3-day market, hourly arb | 49.83% | 10.41% | 14.39% | 10.94% |
| 7-day market, hourly arb | 49.83% | 8.17% | 10.48% | 8.52% |
| 3-day, arb every 6h | 51.39% | 27.33% | 33.80% | 28.24% |
| 3-day, arb every 10 min | 49.84% | 3.56% | 4.68% | 3.72% |

The dynamic result is invariant to horizon and arb speed, as the theory
says it should be: expected LP wealth declines linearly to half the seed
whatever the market length. The static mechanisms only look survivable when
arbitrage is slow. On Solana, arbitrage is not hourly; at 10-minute arb the
constant-product LP retains 4.68% and the static pm-AMM 3.56%. Any honest
comparison for a live market should read the static rows as generous.

## The other options, briefly

An order book has no LP bleed, but it has no guaranteed bid either. A short,
thin binary market needs someone quoting both sides into expiry, when
volatility is highest; a rational market maker widens or walks away, and a
capped trader trying to sell gets no exit. Parimutuel pools never lose LP
money because there is no LP and no exit: stakes lock until resolution, so
a trader cannot cut a loss or take profit early, and there is no live price
to react to. LMSR gives continuous prices and bounded market-maker loss,
but the loss sits on one subsidising party (10.94% retained here, same
terminal bleed), not on a permissionless pool anyone can fund. The dynamic
pm-AMM is the only option in this set that is simultaneously always-quoted,
permissionlessly fundable, and bounded to a predictable half-seed expected
loss against pure arbitrage.

Honest limit: the dynamic pm-AMM LP still loses half the seed to pure
arbitrage in expectation. It does not repeal LVR; it halves it, flattens
it across prices, and makes it linear in time so fees can be priced against
it. Arb-flow fees alone do not cover it (52.80% retained with the 1% LP fee
share). LP profit has to come from uninformed retail flow paying fees and
spread, which this arb-only simulation deliberately excludes. It is the
LP's worst case, not the expected case.

## Assumptions and where the model bends

The Gaussian score process is the pm-AMM paper's assumption, and it fits
running-score and diffusive-threshold markets: CapMarkets' BTC/SOL/ETH
close-above markets have diffusive underlyings over 1 to 4 days, so the fit
is reasonable. It fits one-off surprise events (binary news, hacks,
announcements) poorly: price jumps discontinuously, and both the uniform
LVR coefficient and the half-seed terminal result are derived under
Gaussian beliefs, so jump risk reprices the bleed. The release schedule
also assumes the expiry time is known and the Gaussian vol is right; a
vol misspecification makes the schedule release too fast or too slow.
Calibration is by initial pool value (and LMSR max loss), so depth profiles
differ across mechanisms; the fee variant is sensitive to that choice and
routes LMSR volume through the cheap outcome to match the AMMs' notional
definition. Static retained shares are discrete-arb upper bounds with a
continuous limit of zero, shown in the sensitivity table rather than hidden.

## What this means for CapMarkets

CapMarkets markets are short (hours to days), seeded at 50%, and built for
capped retail flow. A 50% seed sits at maximum uncertainty, and the market
spends its life wandering toward the tails where a constant-product pool's
bleed concentrates and its remaining value evaporates. A CPMM LP watching
116% to 121% of remaining pool value bleed per day in the tails withdraws,
rationally, and every LP faces that incentive at the same moment: near
expiry, at extreme prices. That is exactly when a capped trader most needs
a bid to sell into, to cut a loss instead of riding a position to zero
against the cap. The dynamic pm-AMM removes the run: liquidity release is
pre-committed by the sqrt(T-t) schedule, LP wealth is progressively banked
outside the pool (worst decile 18.70 USDC retained against the CPMM's
0.01), and the pool keeps quoting to resolution with depth that shrinks by
schedule rather than by panic. The guard stops a trader from spending past
their cap; the pm-AMM is what guarantees there is still a market on the
other side of that decision. Remove the pm-AMM and CapMarkets loses its
pricing, its LP model, and its exit liquidity in one move.

## Reproducibility

`node app/lvr-sim.cjs` (seed 20261203, 2,000 paths, common random numbers,
SDK math from `@pm-amm/sdk/math`). All 12 sanity checks pass, including:
priceFromReserves round-trip max error 0.0000041; dynamic mean vs the
paper's 100 at z = 0.17; accounting identity E[cumulative loss + terminal
wealth] = 200 for all four mechanisms (z = 0.40 to 1.72); CPMM invariant
x*y = k to 3.6e-16; LMSR marked wealth = b*H(P) exactly; simulated
first-step LVR rate 35.82 USDC/day against the SDK's `expectedDailyLvr`
33.33 USDC/day (7.5% discrete-step gap). Raw results:
`evidence/lvr-sim-2026-12-03.json`.

References: Moallemi and Robinson, "Prediction Market Automated Market
Makers" (Paradigm, 2024); Milionis, Moallemi, Roughgarden and Zhang on
loss-versus-rebalancing (2022).
