/**
 * CapMarkets tests run against live devnet (the real thing, not a mock):
 *   node app/test-devnet.cjs
 * 7 cases: init cap, under-cap buy lands + spend recorded, slippage refusal
 * leaves spend untouched, at-cap buy lands, over-cap refused with zero funds
 * moved, lying-client AmountMismatch, unsupported-direction refusal.
 * Every refusal is a real failed transaction on devnet. Evidence lands in
 * evidence/test-devnet-<date>.json. Day-rollover reset needs a clock warp
 * devnet cannot do; it is the same UTC-day check proven in CapPack.
 */
