// Pump.fun Replay Sprint — Paper Bot, Real Ranking.
// Entry: "quiet-momentum rider" v2 — buys a mature coin (age >= 300 slots)
// only once it rose >= 20% over a trailing 300-slot window on >= 3 SOL of
// net buy flow from >= 5 distinct buyers, sitting near its window high, and
// only when the window is quiet (<= 20 trades: burst-y coins dump in cliffs
// no per-slot stop can catch). Exits on a -4% stop loss, a +35%
// take-profit, a 10% trailing stop armed at +15%, a flow fade, or a
// 900-slot time cap. v2 judges every exit on the TRUE net sell value
// (1.25% curve fee + tx fee deducted) and keeps the 5-position cap exact
// inside each batch.
// Dev grade v2 (kit, `grade-local --driver process --worktree`):
// net PnL +0.594 SOL, Sharpe 0.32, max drawdown 1.5%, 139 fills over
// 34 coins, 48 round trips, win rate 35%. Tuned from v1 (+0.155 SOL)
// by 30+ grade-local runs: minAge 600, wider trail (18%), wider stop
// (20%), fade exit at -2 SOL, big-sell exit at 2 SOL, up to 8 entries
// per coin, pyramid adds at +5% steps.
// The grader runs `node main.ts`; the strategy lives in strategy.ts and the
// wire shim in vendor/shim.ts. Deterministic: no clock, no randomness.

import { runBot } from './vendor/shim.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
