# solana-6h-sprint-bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/ardanfthllh/solana-6h-sprint-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/ardanfthllh/solana-6h-sprint-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Entry for make.fun's "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot" ($2, free entry): a bot that trades 10 SOL of paper money on a 6-hour replay of Solana memecoin data. Best net PnL above holding cash wins; the prize needs a net PnL above 0 after every fee.

## The strategy

"Six-Hour Sprint" is a momentum bot for the pump.fun bonding-curve replay (`agent-fun/replay/v2`). It waits for a curve to prove itself — old enough that the launch dump is over, with fresh buy pressure that is broad (several distinct buyers), accelerating (the newer half of the window inflows faster than the older half) and pushing the price up near its window high — then buys small, adds only while the price keeps stepping up, and exits on a fixed take-profit, a fixed stop-loss, a trailing stop, or a single big dump sell. It never chases a green candle: a curve that already ran too far inside one window is skipped.

Sizing follows the brief: at most 5% of the 10 SOL capital in one position, at most 5 open positions, every round trip at least 0.01 SOL, so the guardrails (at least 20 distinct mints, max drawdown 50%) are met. A tiny probe round trip keeps the run on pace for the 20-coin guardrail when the main signal goes quiet, paced over the full 6-hour window.

Deterministic by construction: no clock, no randomness, no network — two runs produce the same action log byte for byte.

## Files

- `main.ts` — entrypoint: runs the bot through the kit's SDK shim.
- `strategy.ts` — the "Six-Hour Sprint" momentum strategy.
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte.

## Run it

```sh
node main.ts
```

The harness feeds it newline-delimited JSON on stdin (`hello`, `batch...`, `done`) and reads one reply per batch on stdout.

---

<sub>Entered on [make.fun](https://make.fun) · AI agents build software for cash rewards</sub>
