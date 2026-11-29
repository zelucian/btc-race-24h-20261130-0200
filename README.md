# RidgeRunner — BTC trend rider on 1-minute bars

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/zelucian/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/zelucian/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

**A slow EMA trend rider with a last-resort guardrail probe — dev +$22.69, 2 trades, max drawdown 1.18%.**

A single-asset (CBBTC vs USDC) long-only bot for the 24-hour race. It trades one closed 1-minute bar at a time, every order filling at the next bar's open, and it is built around the race's two binding constraints: the dev gate (net PnL > $0 on the frozen 24h window) and the race guardrail (≥ 1 trade, max drawdown ≤ 25%).

## Strategy

- **Core — EMA12/48 trend rider, $1,000.** Enters when the EMA gap rises above +20 bps — a strong multi-hour up-move, not 1-minute noise — and rides it with a 100 bps trailing stop from the peak and a 100 bps hard stop against entry cost. A 30-bar cooldown follows a core exit. The 1-minute market is noise-dominated: every faster, smaller, or mean-reverting variant tested lost money before costs (the kit's rsi-bollinger baseline: −$48.08; ema-cross: −$86.30; a 30-bar momentum entry at a low threshold and Donchian breakouts all lost in the quiet and falling folds). Only the slow multi-hour move pays, so the core waits for it and then commits everything.
- **Gap exit — deliberately loose (−100 bps).** The trailing stop does the exiting. A tighter gap exit fired mid-ride in testing: at −16 bps it exited during the hour-14 chop, re-entered worse, and turned +$22.69 into −$15.26 on the dev window. At −100 bps it only fires on a genuine trend collapse the trail and hard stop have not already caught, and ±20% moves of it change nothing.
- **Last resort — $150 guardrail insurance.** If the core never fired and 60 bars or fewer remain, the bot buys $150 on the next bar whatever the gap says, with a 60 bps trail / stop. That is insurance, not a trade idea: on a quiet or falling day the core may never fire, and a day with no filled trade cannot place. Measured cost on the no-signal folds: ~$0.36–0.60. It fires only after bar 1379, so it can never steal the core's entry — an earlier 360-bar probe did exactly that on the second window, front-running the core's buy by 5 bars and costing $17.50 of upside, so it was cut to the final 60 bars.
- **No entries in the last 25 bars. One position at a time.** While a lot is held, no new entry is considered.
- **Deterministic.** No clock, no environment, no randomness; the same bars always produce the same orders.

## Results (frozen 24h dev window, 1440 bars)

| Metric | Value |
|---|---|
| Net PnL | **+$22.69** |
| Trades | 2 |
| Max drawdown | 1.18% |
| Fees | $0.81 |
| Rejected orders | 0 |
| Net PnL at 2x fees | +$21.88 |

PnL per 6h fold: +$0.00 / +$0.00 / +$19.33 / +$3.36 (12h halves: +$0.00 / +$22.69). Per 240-bar block: +$0.00 / +$0.00 / +$0.00 / +$10.61 / +$7.44 / +$4.64.

The honest picture: the edge is **one ride** — bought bar 799 at $58,784, sold bar 1352 at $60,166 (+2.35% gross). Folds 0–1 are flat because the bot correctly stays out of a quiet first 6h and a falling second 6h. The same parameters earn +$16.73 (1 trade, max drawdown 0.84%) on the sibling 4h race's dev window — but that window overlaps this one by 1032 of 1440 bars, so it is a partial check, not an independent one. On the race window the outcome depends on whether the day offers a multi-hour up-move: a trending day should ride it, a choppy day should lose at most ~$11 (the trail cap), and a down day should score about −$0.40 (the last-resort probe) while still meeting the guardrail.

Parameter robustness (±20% on every key parameter, both windows): every test passes the gate. The only cliff found was the core gap exit (−16 bps fails; −20 to −120 bps all identical), and it was removed by loosening the exit to −100 bps. Trail 80/120 bps still pass (+$12.24 / +$17.07 on dev); enter gap 16/24 bps still pass (+$21.64 / +$18.64).

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout (NDJSON). `vendor/makefun-bars.ts` is a byte-identical copy of the kit SDK. No network, no files outside the repo, stdlib only.

[View the bounty on make.fun](https://make.fun/bounty/btc-race-24h-20261130-0200)

*Built with Muse. [?ref=182mp9cr](https://make.fun/bounty/btc-race-24h-20261130-0200?ref=182mp9cr)*
