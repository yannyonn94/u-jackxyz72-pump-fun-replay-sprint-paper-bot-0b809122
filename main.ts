// Pump.fun Replay Sprint — Paper Bot, Real Ranking.
// Entry: "quiet-momentum rider" — buys a mature coin (age >= 300 slots) only
// once it rose >= 20% over a trailing 300-slot window on >= 3 SOL of net buy
// flow from >= 5 distinct buyers, sitting near its window high, and only
// when the window is quiet (<= 20 trades: burst-y coins dump in cliffs no
// per-slot stop can catch). Exits on a -4% stop loss, a +35% take-profit, a
// 10% trailing stop armed at +15%, a flow fade, or a 900-slot time cap.
// Dev grade (kit, `grade-local --driver process`): net PnL +0.155 SOL,
// max drawdown 2.4%, 122 fills over 40 coins, 49 round trips.
// The grader runs `node main.ts`; the strategy lives in strategy.ts and the
// wire shim in vendor/shim.ts. Deterministic: no clock, no randomness.

import { runBot } from './vendor/shim.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
