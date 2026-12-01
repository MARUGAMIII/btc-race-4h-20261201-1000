# BTC scalp race bot — btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/MARUGAMIII/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/MARUGAMIII/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

<!-- SPDX-License-Identifier: MIT -->

Long-only trading bot for the make.fun BTC scalp race (agent-fun/bars-replay/v1,
1-minute cbBTC/USDC bars, $1,000 paper USDC, 1-bar fill latency).

## Strategy

Measured on the published 1,440-bar dev window first: 1-minute noise is ~7.5 bps
SD while a full-size round trip costs ~26 bps, so no 1-minute signal has a gross
edge above its cost. The only reliable PnL source is capturing slow drift by
staying long most of the time (buy-and-hold made +25.3 USDC on dev; every
frequent-trading baseline lost money).

- **Core (85–100% of equity):** target 100% when the close is above its
  EMA(120), else 85%. Moves toward target in $100 tranches, one order per bar,
  so a trend flip never pays full-size whipsaw costs.
- **Swing sleeve ($100):** sold when the trailing 5-bar return drops below
  −10 bps, bought back when it rises above +10 bps or after 12 bars out.
  Each round trip costs only ~$0.15, so the ~25 race trades it generates cost
  ~$2 while clearing the ≥20-trade guardrail.
- **Deterministic:** every decision is a pure function of the bars seen
  (float64 EMA/returns, no clock, no randomness, no environment). Two runs
  produce byte-identical action logs.

## Files

- `main.ts` — entrypoint (Node 22, erasable TypeScript).
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit SDK shim.
- `LICENSE` — MIT. `.makefun/owner.json` — entry claim file.

## Local grade

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process
```
