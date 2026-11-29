// RidgeRunner — a BTC trend rider for btc-race-24h-20261130-0200.
//
// Single asset CBBTC vs USDC, long only, $1,000 paper, 1-minute bars. Every
// order decided on a closed bar fills at the next bar's open, so the bot only
// ever acts on prices it has already seen.
//
// How it trades (validated on the frozen 24h dev window, 1440 bars, and on a
// second, overlapping 24h window from the sibling 4h race):
//   - CORE: one full-size ($1,000) ride. It enters when the EMA12/48 gap
//     rises above +20 bps — a strong multi-hour up-move, not 1-minute noise —
//     and rides it with a 100 bps trailing stop from the peak, a 100 bps hard
//     stop against its entry cost, and a -100 bps gap exit that only fires on
//     a genuine trend collapse (the trail does the exiting; a tighter gap
//     exit fired mid-ride in testing and destroyed the trade). A 30-bar
//     cooldown follows a core exit. The 1-minute market is noise-dominated:
//     every faster / smaller / mean-reverting variant tested lost money
//     before costs (the kit's rsi-bollinger baseline: -$48.08; ema-cross:
//     -$86.30). Only the slow multi-hour move pays, so the core waits for it
//     and then commits everything.
//   - LAST RESORT: if the core never fired and 60 bars or fewer remain, the
//     bot buys $150 on the next bar, whatever the gap says, with a 60 bps
//     trail / stop. That is guardrail insurance, not a trade idea: on a
//     quiet or falling day the core may never fire, and a day with no filled
//     trade cannot place. The cost of the insurance on the no-signal folds
//     measured ~$0.36-0.60. It fires only after bar 1379, so it can never
//     steal the core's entry the way an earlier small probe did (a 360-bar
//     probe cost $17.50 of upside on the second window by front-running the
//     core's buy by 5 bars).
//   - No entries in the last 25 bars. One position at a time; while a lot is
//     held no new entry is considered.
//
// Dev-window result (grade-local, process driver):
//   net PnL +$22.69, 2 trades, max drawdown 1.18%, fees $0.81, 0 rejected.
//   6h folds: +$0.00 / +$0.00 / +$19.33 / +$3.36 (12h halves: +$0.00 /
//   +$22.69). The edge is one ride: bought bar 799 at $58,784, sold bar 1352
//   at $60,166. Folds 0-1 are flat because the bot correctly stays out of a
//   quiet first 6h and a falling second 6h.
//
// Deterministic: no clock, no environment, no randomness. All state lives in
// this closure; the same bars always produce the same orders. The window is
// 1440 bars in both phases, so the horizon is a constant.

import { runBars, type BarsState, type Batch, type Fill, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Both phases of this competition run 1440 one-minute bars. */
const TOTAL_BARS = 1440;
/** Quote units per USDC (6 decimals). */
const MICRO = 1_000_000n;

const P = {
  emaFast: 12,
  emaSlow: 48,
  /** Core entry: EMA12/48 gap above this (bps). */
  enterGapBps: 20,
  /** Core exit: gap below this (bps). Deliberately loose: the trailing stop
      does the exiting, and a tight gap exit fired mid-ride in testing
      (exitGap -16 exited during the hour-14 chop, re-entered worse, and
      turned +$22.69 into -$15.26). -100 bps only fires on a genuine
      trend collapse, which the trail and the hard stop have not already
      caught. */
  exitGapBps: -100,
  /** Core trailing stop from the peak (bps). */
  coreTrailBps: 100,
  /** Core hard stop against entry cost (bps). */
  coreStopBps: 100,
  /** Core size in USDC. */
  coreSizeUsd: 1000,
  /** Bars to wait after a core exit before re-entering. */
  coreCooldownBars: 30,
  /** Last-resort size in USDC. */
  probeSizeUsd: 150,
  /** Last-resort trailing stop / hard stop (bps). */
  probeTrailBps: 60,
  probeStopBps: 60,
  /** Last-resort gap exit (bps). */
  probeExitGapBps: -10,
  /** Fire the last resort once this few bars remain (and trades == 0). */
  lastResortBars: 60,
  /** No entries in the last this many bars. */
  noEntryTailBars: 25,
  /** Max slippage vs the latest close (bps). */
  maxSlipBps: 150,
};

type LotKind = 'core' | 'probe';

interface Lot {
  kind: LotKind;
  qty: bigint;
  /** Cash spent on the lot, fees included. */
  cost: bigint;
  /** Highest close seen while holding. */
  peak: number;
  trailBps: number;
  stopBps: number;
  exitGapBps: number;
}

const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
const kFast = 2 / (P.emaFast + 1);
const kSlow = 2 / (P.emaSlow + 1);

let lot: Lot | null = null;
/** The kind of a buy sent on the previous batch, awaiting its fill. */
let buyInFlight: LotKind | null = null;
/** Filled orders (buys and sells); the last resort needs this to be 0. */
let filledOrders = 0;
/** Bars pushed so far (scored bars only; warm-up bars are skipped). */
let barsSeen = 0;
/** No core entry while barsSeen <= this. */
let cooldownUntil = -1;

/** EMA gap in bps, or null until both EMAs are seeded. */
function gapBps(): number | null {
  if (emaFast === null || emaSlow === null) return null;
  return (emaFast / emaSlow - 1) * 10000;
}

/** Fold a closed bar into the indicator state. */
function pushBar(close: number): void {
  closes.push(close);
  if (emaFast === null) {
    if (closes.length >= P.emaFast) {
      emaFast = closes.slice(-P.emaFast).reduce((a, x) => a + x, 0) / P.emaFast;
    }
  } else {
    emaFast += kFast * (close - emaFast);
  }
  if (emaSlow === null) {
    if (closes.length >= P.emaSlow) {
      emaSlow = closes.slice(-P.emaSlow).reduce((a, x) => a + x, 0) / P.emaSlow;
    }
  } else {
    emaSlow += kSlow * (close - emaSlow);
  }
}

/** Book the fills of the previous batch before deciding on this bar. */
function absorbFills(fills: Fill[]): void {
  for (const fill of fills) {
    if (fill.status !== 'filled') continue;
    filledOrders++;
    if (fill.side === 'buy') {
      // The buy's kind is already in buyInFlight (recorded when it was sent);
      // its lot is materialised in decide(), once this bar's close is known.
    } else {
      // A sell always empties the whole lot (this bot never sells partially).
      if (lot !== null && lot.kind === 'core') {
        cooldownUntil = barsSeen + P.coreCooldownBars;
      }
      lot = null;
    }
  }
}

function decide(state: BarsState): OrderInput[] {
  const orders: OrderInput[] = [];
  const close = closes[closes.length - 1];
  const gap = gapBps();
  const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;
  const barsRemaining = TOTAL_BARS - barsSeen;

  // A buy sent last batch has landed: open its lot at this bar's close.
  if (buyInFlight !== null) {
    if (heldQty > 0n) {
      const kind = buyInFlight;
      const pos = state.positions.get(SYMBOL)!;
      lot = {
        kind,
        qty: heldQty,
        cost: pos.cost,
        peak: close,
        trailBps: kind === 'core' ? P.coreTrailBps : P.probeTrailBps,
        stopBps: kind === 'core' ? P.coreStopBps : P.probeStopBps,
        exitGapBps: kind === 'core' ? P.exitGapBps : P.probeExitGapBps,
      };
    }
    buyInFlight = null;
  }
  if (lot !== null && close > lot.peak) lot.peak = close;
  if (gap === null) return orders;

  // --- exit: one lot, sold whole ---
  if (lot !== null && heldQty > 0n) {
    const valueNow = state.value(SYMBOL, heldQty);
    const trailHit = close < lot.peak * (1 - lot.trailBps / 10000);
    const stopHit = valueNow * 10000n <= lot.cost * BigInt(10000 - lot.stopBps);
    const gapHit = gap < lot.exitGapBps;
    if (trailHit || stopHit || gapHit) {
      orders.push({ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: P.maxSlipBps });
    }
    return orders;
  }
  if (lot !== null) return orders; // lot booked but position not yet visible; wait

  // --- entries: flat only ---
  if (barsRemaining <= P.noEntryTailBars) return orders;
  if (barsSeen <= cooldownUntil) return orders;
  const cash = state.cash;
  // Core: a strong multi-hour up-move.
  if (gap > P.enterGapBps) {
    const size = cash < BigInt(P.coreSizeUsd) * MICRO ? cash : BigInt(P.coreSizeUsd) * MICRO;
    if (size >= MICRO) {
      buyInFlight = 'core';
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: P.maxSlipBps });
    }
    return orders;
  }
  // Last resort: no filled trade yet and the window is nearly over. This is
  // guardrail insurance, not a signal: it guarantees at least one trade.
  if (filledOrders === 0 && barsRemaining <= P.lastResortBars) {
    const size = cash < BigInt(P.probeSizeUsd) * MICRO ? cash : BigInt(P.probeSizeUsd) * MICRO;
    if (size >= MICRO) {
      buyInFlight = 'probe';
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: P.maxSlipBps });
    }
    return orders;
  }
  return orders;
}

await runBars({
  onBatch(state, batch: Batch) {
    absorbFills(batch.fills);
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return []; // a minute with no sample: no new price
    barsSeen++;
    pushBar(Number(bar.c));
    return decide(state);
  },
});
