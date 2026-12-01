// BTC scalp race bot (bars-replay/v1, long-only, 1-minute cbBTC/USDC bars).
//
// Idea, measured on the published 1,440-bar dev window before writing this:
//  - One-minute noise is ~7.5 bps SD while a full-size round trip costs ~26 bps,
//    so no 1-minute signal has a gross edge above its cost. The only reliable
//    source of PnL is capturing the slow drift by staying long most of the time
//    (buy-and-hold made +25.3 USDC on dev; every frequent-trading baseline lost).
//  - The race guardrail still needs >= 20 trades in 240 bars, so the bot
//    trades a minimum-size ($100) swing sleeve on top of a mostly-long core:
//    each swing round trip costs only ~$0.15, so ~25 race trades cost ~$2.
//  - Core: target 100% of equity when the close is above its EMA(120), else
//    85% (a floor, not an exit: cutting to 0% on every EMA cross lost far more
//    to whipsaw costs than it saved). The core moves toward its target in
//    $100 tranches, one order per bar, so a flip never pays full-size costs.
//  - Swing: a $100 slice sold when the trailing 5-bar return drops below
//    -10 bps (short-term momentum down) and bought back when it rises above
//    +10 bps or after 12 bars out, whichever comes first. The forced rebuy
//    keeps the trade count up and the slice from sitting out a rally.
//  - Everything is a deterministic function of the bars seen (float64 EMA /
//    returns, no clock, no randomness, no environment): two runs agree exactly.
//
// Prices are handled as floats only for ratios (returns, EMA); every amount
// sent to the harness is an integer number of micro-USDC / base units.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SLOW_SPAN = 120; // EMA span for the core trend filter
const FLOOR_BPS = 8500; // core target in a downtrend: 85% of equity
const TRANCHE = 100_000_000n; // $100 in micro-USDC: min notional, one order/bar
const SWING = 100_000_000n; // $100 swing slice
const SWING_DOWN = -0.001; // sell the slice when 5-bar return < -10 bps
const SWING_UP = 0.001; // buy it back when 5-bar return > +10 bps
const SWING_MAX_OUT = 12; // forced rebuy after 12 bars out
const MAX_SLIPPAGE_BPS = 300; // 3%: 1-minute moves are far smaller; rejects gaps only
const MIN_NOTIONAL = 100_000_000n; // $100, from hello.fees at runtime

// Closes as plain prices (close raw / 10^price_scale), oldest first.
const closes: number[] = [];
let emaSlow: number | null = null;
// Whether the $100 swing slice is currently sold (out of the market).
let swingOut = false;
let barsOut = 0;

function ret5(): number | null {
  const n = closes.length;
  if (n < 6) return null;
  return closes[n - 1] / closes[n - 6] - 1;
}

function updateIndicators(close: number): void {
  closes.push(close);
  if (emaSlow === null) emaSlow = close;
  else {
    const k = 2 / (SLOW_SPAN + 1);
    emaSlow = close * k + emaSlow * (1 - k);
  }
}

// Quote value (micro-USDC) of `qty` base units at raw price `priceRaw`.
function qtyToQuote(state: BarsState, qty: bigint, priceRaw: bigint): bigint {
  const sym = state.symbols.get(SYMBOL)!;
  const qs = BigInt(state.hello.capital.quote_scale);
  return (qty * priceRaw * 10n ** qs) / 10n ** BigInt(sym.qty_scale + sym.price_scale);
}

// Base units worth `amountQuote` micro-USDC at raw price `priceRaw` (truncated).
function quoteToQty(state: BarsState, amountQuote: bigint, priceRaw: bigint): bigint {
  const sym = state.symbols.get(SYMBOL)!;
  const qs = BigInt(state.hello.capital.quote_scale);
  return (amountQuote * 10n ** BigInt(sym.qty_scale + sym.price_scale)) / (priceRaw * 10n ** qs);
}

// Base units to sell for about `amountQuote` micro-USDC of value, with a 2%
// safety margin: integer truncation otherwise leaves a $100 sell worth a few
// cents under the $100 minimum notional and the harness rejects it
// (below_min_notional) on every bar. Capped at the whole position (emptying
// the position is exempt from the minimum).
function sellQty(state: BarsState, amountQuote: bigint, priceRaw: bigint, heldQty: bigint): bigint {
  const padded = quoteToQty(state, (amountQuote * 102n) / 100n, priceRaw);
  return padded > heldQty ? heldQty : padded;
}

await runBars({
  onBatch(state: BarsState, _batch: Batch): OrderInput[] {
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const closeRaw = BigInt(bar.c);
    const sym = state.symbols.get(SYMBOL)!;
    const close = Number(closeRaw) / 10 ** sym.price_scale;
    updateIndicators(close);
    // Warm-up bars build history but never trade (orders would be rejected).
    if (state.warmingUp) return [];

    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const cash = state.cash;
    const equity = state.equity;
    const held = state.positions.get(SYMBOL);
    const heldQty = held?.qty ?? 0n;
    const posValue = heldQty === 0n ? 0n : qtyToQuote(state, heldQty, closeRaw);

    // --- swing slice state: a pure function of the bar history ---
    const r5 = ret5();
    let flip: 'buy' | 'sell' | null = null;
    if (swingOut) barsOut += 1;
    if (!swingOut && r5 !== null && r5 < SWING_DOWN) {
      swingOut = true;
      barsOut = 0;
      flip = 'sell';
    } else if (swingOut && (r5 !== null && r5 > SWING_UP || barsOut >= SWING_MAX_OUT)) {
      swingOut = false;
      barsOut = 0;
      flip = 'buy';
    }

    // A swing flip is executed at exactly $100, ahead of any core adjustment.
    if (flip === 'sell' && posValue > 0n) {
      const sellValue = posValue < SWING ? posValue : SWING;
      if (sellValue >= minNotional || sellValue === posValue) {
        return [{ side: 'sell', symbol: SYMBOL, qty: sellQty(state, sellValue, closeRaw, heldQty), max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    if (flip === 'buy' && cash >= MIN_NOTIONAL) {
      const spend = cash < SWING ? cash : SWING;
      if (spend >= minNotional) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // --- core: move toward the trend target in $100 tranches ---
    const uptrend = emaSlow !== null && close > emaSlow;
    const coreTarget = uptrend ? equity : (equity * BigInt(FLOOR_BPS)) / 10000n;
    let target = coreTarget - (swingOut ? SWING : 0n);
    if (target < 0n) target = 0n;
    const diff = target - posValue;
    if (diff >= MIN_NOTIONAL) {
      let spend = diff < TRANCHE ? diff : TRANCHE;
      if (spend > cash) spend = cash;
      if (spend >= minNotional) {
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    if (diff <= -MIN_NOTIONAL) {
      let sellValue = -diff < TRANCHE ? -diff : TRANCHE;
      if (sellValue > posValue) sellValue = posValue;
      if (sellValue >= minNotional || sellValue === posValue) {
        return [{ side: 'sell', symbol: SYMBOL, qty: sellQty(state, sellValue, closeRaw, heldQty), max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    return [];
  },
});
