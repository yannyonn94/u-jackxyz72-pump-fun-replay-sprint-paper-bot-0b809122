# Pump.fun Replay Sprint — quiet-momentum rider v2: +0.594 SOL dev PnL, 1.5% max drawdown, 34 coins, 48 round trips

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/yannyonn94/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/yannyonn94/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

A TypeScript paper-trading bot for the [Pump.fun Replay Sprint](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) on make.fun. It trades 10 SOL of paper money on a 24-hour replay of pump.fun bonding-curve activity. The house replay scorer runs the bot on the final window; net PnL decides the rank.

## Dev result (kit, `grade-local --driver process --worktree`)

- **Net PnL: +0.5935 SOL** (return +5.94%)
- **Max drawdown: 1.47%** (guardrail: ≤ 50%)
- **139 fills over 34 coins, 48 round trips** (guardrail: ≥ 20 coins at ≥ 0.01 SOL round trips)
- Win rate 35.4%; Sharpe (hourly) 0.32; fees 0.216 SOL curve + 0.015 SOL tx
- Two executions reproduced byte for byte (deterministic)
- Honest caveat: the top 3 coins made 46% of the gains; without them net PnL is still +0.089 SOL — the edge is broad across 12 winning coins (avg +0.092 SOL) against 22 losers (avg −0.023 SOL), not a single moonshot. The bot is sized for it (0.10 SOL per position, max 5 open, max 0.30 SOL per coin).
- v1 of this bot graded +0.1547 SOL; v2 was tuned over 30+ `grade-local` runs (each parameter tested alone, kept only when it improved the dev score).

## Strategy: quiet-momentum rider v2

From my own analysis of the dev window (2–3 Nov 2026, 1,222 coins):

- **Buying a launch spike loses.** By the time early net flow confirms, the price is already +50% and the median coin bleeds back to its creation price. Buying every new coin early loses ~−6% per trade.
- **Momentum on mature coins survives.** A coin aged ≥ 600 slots that rose ≥ 20% over a trailing 300-slot window, on ≥ 3 SOL of net buy flow from ≥ 5 distinct buyers, sitting near its window high and not spiking in the last 60 slots, keeps running often enough to beat the 2.5% round-trip fees.
- **The decisive filter is trade count.** Coins with more than 20 trades in the entry window are burst-y: they dump in cliffs of hundreds of trades inside a few slots, which no per-slot stop loss can catch (fills land 2 slots after the decision). Quiet windows only.
- **Exits are loose on purpose.** A wide −20% stop, a +35% take-profit (winners peak just above it, then retrace hard — 45% and 60% both lost money), an 18% trailing stop armed at +15%, a flow-fade exit at −2 SOL over 150 slots, a big-sell exit on any single ≥ 2 SOL sell, and a 900-slot time cap. Tight stops and early profit-taking were both tested and both lost money on dev: this market pays for letting winners run and cutting only on real distribution, not on noise. Positions pyramid into strength only (+5% steps), up to a 0.30 SOL stake cap, and a coin may be re-entered up to 8 times over the run.
- **What did NOT work (tested, rejected):** judging exits on fee-deducted value (−0.30 SOL vs gross), partial take-profits (−0.85 SOL swing), bigger stakes (0.50 SOL: −0.47 SOL), younger entries (age 150: −0.06 SOL), longer holds (1800 slots: +0.16 SOL), wider take-profit (60%: −0.65 SOL).

## Layout

- `main.ts` — entrypoint: wires the shim to the strategy (`node main.ts`).
- `strategy.ts` — the strategy (all parameters in `DEFAULT_PARAMS`).
- `vendor/shim.ts` — a minimal agent-fun/replay/v2 wire shim written from scratch for this entry (stdin/stdout JSON lines, one reply per batch).

## Run

```sh
node main.ts
```

No dependencies, no secrets, no network. Deterministic: no clock, no `Math.random`, no environment reads in any trading decision — two runs produce byte-identical action logs.

## License

MIT — see [LICENSE](LICENSE).
