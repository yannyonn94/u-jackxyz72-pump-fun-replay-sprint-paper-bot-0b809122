# Pump.fun Replay Sprint — quiet-momentum rider: +0.155 SOL dev PnL, 2.4% max drawdown, 40 coins, 49 round trips

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/yannyonn94/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/yannyonn94/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

A TypeScript paper-trading bot for the [Pump.fun Replay Sprint](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) on make.fun. It trades 10 SOL of paper money on a 24-hour replay of pump.fun bonding-curve activity. The house replay scorer runs the bot on the final window; net PnL decides the rank.

## Dev result (kit, `grade-local --driver process`)

- **Net PnL: +0.1547 SOL** (return +1.55%; 90% interval −0.316 … +0.666 SOL)
- **Max drawdown: 2.41%** (guardrail: ≤ 50%)
- **122 fills over 40 coins, 49 round trips** (guardrail: ≥ 20 coins at ≥ 0.01 SOL round trips)
- Win rate 20.4%; fees 0.164 SOL curve + 0.013 SOL tx; at 2× fees net PnL −0.022 SOL
- Two executions reproduced byte for byte (deterministic)
- Honest caveat: the top 3 coins made 63% of the gains; without them net PnL is −0.25 SOL. The edge is a fat tail, not a broad one — that is the nature of this market, and the bot is sized for it (0.10 SOL per position, max 5 open).

## Strategy: quiet-momentum rider

From my own analysis of the dev window (2–3 Nov 2026, 1,222 coins):

- **Buying a launch spike loses.** By the time early net flow confirms, the price is already +50% and the median coin bleeds back to its creation price. Buying every new coin early loses ~−6% per trade.
- **Momentum on mature coins survives.** A coin aged ≥ 300 slots that rose ≥ 20% over a trailing 300-slot window, on ≥ 3 SOL of net buy flow from ≥ 5 distinct buyers, sitting near its window high and not spiking in the last 60 slots, keeps running often enough to beat the 2.5% round-trip fees.
- **The decisive filter is trade count.** Coins with more than 20 trades in the entry window are burst-y: they dump in cliffs of hundreds of trades inside a few slots, which no per-slot stop loss can catch (fills land 2 slots after the decision). Quiet windows only — that one filter took the dev score from −0.32 SOL to +0.15 SOL.
- **Exits:** −4% stop loss vs cost, +35% take-profit, 10% trailing stop armed at +15%, a flow-fade exit, and a 900-slot time cap. Positions pyramid into strength only, up to a 0.30 SOL stake cap.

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
