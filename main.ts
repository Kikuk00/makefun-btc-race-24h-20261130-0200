// Rally Rider + Pace Scalps (24h) — btc-race-24h-20261130-0200.
//
// Long-only cbBTC bot on 1-minute bars, $1,000 paper USDC, one open
// position at a time. Re-tuned from scratch on THIS competition's 24h
// dev window (1,440 bars): the 4h race's parameters were tested here
// first and lost money (-$8.67, 132 trades), so nothing was carried
// over untested — every number below was picked on this window with a
// harness-faithful Python simulator (exact fill model: next-bar open,
// 4 bps fee, 2 bps slippage, constant-product impact on the bar's
// open depth; validated by reproducing the 4h entry's grade-local
// result of -$8,674,178 / 132 trades to the micro-USDC).
//
// What the dev window looks like: nearly flat overall (+15 bps start
// to finish) but with a -127 bps slide (hours 06-12), a +244 bps rally
// (hours 12-18, legs of +107 / +95 / +87 bps an hour apart), a +124
// bps spike (hour 20) and a -147 bps crash (hour 23). 1-minute moves
// average ~3 bps against a ~15 bps round-trip cost at $100 size, so
// 1-minute momentum has no edge here (forward returns after every
// short signal tested are ~0); the only edge is 60-bar momentum:
// after a 60-bar return over +50 bps the next 120 bars average
// +24 bps (median +41, P(>+42 bps) = 0.49), while after a 60-bar
// return under -80 bps the next 120 bars average -36 bps. So:
//
//   1. MAIN (trend rider). When the 45-bar return tops +50 bps and
//      the 120-bar return is above -30 bps (not a deep downtrend),
//      buy the whole cash balance (~$1,000) and hold with a wide
//      120 bps trailing stop (max hold 480 bars). The wide trail
//      matters: the rally's legs are separated by -30..-40 bps
//      pullbacks, and a 60 bps trail exits mid-rally (-$1.85 in
//      testing vs +$24.03 at 120 bps). While the main position is
//      open, $102 slices are trimmed each +60 bps above the last buy
//      and re-added on a -10 bps pullback from the trim price (max
//      5 trims). A trim cycle captures 60+10-15 = ~+55 bps gross on
//      the slice, so trims add fills nearly for free (main+trims:
//      +$27.58, 11 trades, vs main alone +$27.88, 2 trades).
//
//   2. SCALP (pace-controlled, when flat). $100 entries when the bar
//      closes in the upper 20% of its own high-low range and the
//      3-bar return tops +2 bps, at most one entry per 40 bars
//      (cooldown), or on the range signal alone when fewer than 12
//      fills happened in the last 120 bars (pace gate). Exit at
//      +25 bps take-profit, -25 bps stop-loss, or after 10 bars.
//      Scalps are a trade-count engine, not a profit engine: they
//      cost ~$0.19 per round trip on average on this window, and
//      the cooldown keeps that bleed to ~$3.50 over 24h while
//      holding the trade count at ~55. If the race window has no
//      rally the bot still trades (guardrail met) and loses only
//      ~$2.30 of scalp bleed over the whole day (measured with the
//      main entry disabled).
//
// Dev-window result (simulator, then confirmed with the kit CLI
// grade-local --driver process): net PnL +$26.37, 55 trades, max
// drawdown 0.80%. Sensitivity: the same trade fires for entry
// thresholds 50-80 bps and trails 90-240 bps; a 60 bps trail or a
// 360-bar max hold would have exited just before the hour-20 spike
// and lost the rally's second leg.
//
// Deterministic: decisions use only closed-bar data and the bot's own
// state. No clock, no environment, no randomness. Every run on the
// same window produces the same action log.
//
// Original design, written for this competition. It adapts ideas from
// my own earlier 4h entry (same author, never submitted), re-tuned
// and re-validated on this kit's 24h dev window; it is not a copy of
// any kit baseline.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 500;

// Money in quote units (1 USDC = 1_000_000 units).
const MAIN_SIZE = 1_000_000_000n; // $1,000 — the whole cash balance.
const SCALP_SIZE = 100_000_000n; // $100 — the minimum notional.
const TRIM_TARGET = 102_000_000n; // $102 slice (buffer over the $100 minimum).
const TRIM_MIN_POSITION = 152_000_000n; // only trim while > $152 is held.

// Main-trade parameters (returns in bps).
const MAIN_K = 45;
const MAIN_T = 50;
const TREND_K = 120;
const TREND_MIN = -30;
const MAIN_TRAIL_BPS = 120;
const MAIN_MAX_HOLD = 480;

// Trim / re-add parameters (bps).
const TRIM_GAIN_BPS = 60;
const TRIM_READ_BPS = 10;
const MAX_TRIMS = 5;

// Scalp parameters.
const SCALP_HOLD = 10;
const SCALP_SL_BPS = 25;
const SCALP_TP_BPS = 25;
const SCALP_COOLDOWN = 40;
const SCALP_PR = 0.8;
const SCALP_R3_BPS = 2;
const PACE_WINDOW_MS = 120 * 60_000;
const PACE_TARGET = 12;
const SCALP_START_BAR = 5;

type Mode = 'flat' | 'main' | 'scalp';

// --- history (closes as floats for signal math; raw ints for amounts) ---
const closes: number[] = [];
let curHigh = 0;
let curLow = 0;
let curCloseRaw = 0n;

// --- strategy state ---
let mode: Mode = 'flat';
let peak = 0;
let entryBar = -1;
let lastBuyPx = 0;
let trims = 0;
let lastTrimPx: number | null = null;
let scalpEntry = 0;
let scalpBar = -1;
let lastScalpBar = -1_000_000;
// fill_bar timestamps (ms) of our filled orders, for the pace gate.
const fillBars: number[] = [];

// Bookkeeping for a trim sell / re-add buy whose fill is not yet known:
// if it is rejected we must undo the price bookkeeping.
let pendingSlice: { id: string; kind: 'trim' | 'readd'; prevLastBuyPx: number } | null = null;

function retBps(k: number): number {
  const i = closes.length - 1;
  if (i < k) return 0;
  return (closes[i] / closes[i - k] - 1) * 10_000;
}

function posInRange(): number {
  const c = closes[closes.length - 1];
  if (curHigh <= curLow) return 0.5;
  return (c - curLow) / (curHigh - curLow);
}

function buyOrder(amount: bigint, state: BarsState): OrderInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: state.clientId() };
}

function sellAllOrder(state: BarsState): OrderInput | null {
  const pos = state.positions.get(SYMBOL);
  if (pos === undefined || pos.qty === 0n) return null;
  return { side: 'sell', symbol: SYMBOL, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: state.clientId() };
}

function trimQty(): bigint {
  // Quantity worth TRIM_TARGET at the latest close (integer math, so the
  // decision-time value is never below the $100 minimum notional after
  // truncation). value = qty * closeRaw / 10^7 (quote 6, qty 8, price 5).
  if (curCloseRaw === 0n) return 0n;
  return (TRIM_TARGET * 10_000_000n) / curCloseRaw + 1n;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const i = batch.seq;

    // 1) Fold in the fills of the order decided on the previous bar.
    for (const f of batch.fills) {
      if (f.status === 'filled') fillBars.push(f.fill_bar);
      if (pendingSlice !== null && f.client_id === pendingSlice.id) {
        if (f.status === 'rejected') {
          if (pendingSlice.kind === 'trim') {
            lastTrimPx = null;
            lastBuyPx = pendingSlice.prevLastBuyPx;
            trims -= 1;
          } else {
            lastBuyPx = pendingSlice.prevLastBuyPx;
          }
        }
        pendingSlice = null;
      }
    }

    // 2) Fold in this bar (one CBBTC bar per batch).
    for (const b of batch.bars) {
      if (b.symbol !== SYMBOL) continue;
      closes.push(Number(BigInt(b.c)) / 100_000);
      curHigh = Number(BigInt(b.h)) / 100_000;
      curLow = Number(BigInt(b.l)) / 100_000;
      curCloseRaw = BigInt(b.c);
    }
    const close = closes[closes.length - 1];

    // 3) Reconcile mode with the actual position: an entry that was
    // rejected leaves no position, and a filled full exit empties it.
    const pos = state.positions.get(SYMBOL);
    const hasPos = pos !== undefined && pos.qty > 0n;
    if (!hasPos && mode !== 'flat') {
      mode = 'flat';
      lastTrimPx = null;
    }

    if (i < SCALP_START_BAR) return [];

    // 4) In the main position.
    if (mode === 'main') {
      if (close > peak) peak = close;
      if (((peak / close - 1) * 10_000 >= MAIN_TRAIL_BPS) || i - entryBar >= MAIN_MAX_HOLD) {
        const sell = sellAllOrder(state);
        return sell === null ? [] : [sell];
      }
      const posValue = hasPos ? state.value(SYMBOL, pos!.qty) : 0n;
      if (
        trims < MAX_TRIMS && lastBuyPx > 0 &&
        (close / lastBuyPx - 1) * 10_000 >= TRIM_GAIN_BPS &&
        posValue > TRIM_MIN_POSITION
      ) {
        const qty = trimQty();
        if (qty > 0n && qty < pos!.qty) {
          const id = state.clientId();
          pendingSlice = { id, kind: 'trim', prevLastBuyPx: lastBuyPx };
          trims += 1;
          lastTrimPx = close;
          lastBuyPx = close;
          return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
        }
      }
      if (
        lastTrimPx !== null &&
        (lastTrimPx / close - 1) * 10_000 >= TRIM_READ_BPS &&
        state.cash >= SCALP_SIZE
      ) {
        const id = state.clientId();
        pendingSlice = { id, kind: 'readd', prevLastBuyPx: lastBuyPx };
        lastBuyPx = close;
        lastTrimPx = null;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: SCALP_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id }];
      }
      return [];
    }

    // 5) In a scalp position.
    if (mode === 'scalp') {
      if (
        (scalpEntry / close - 1) * 10_000 >= SCALP_SL_BPS ||
        (close / scalpEntry - 1) * 10_000 >= SCALP_TP_BPS ||
        i - scalpBar >= SCALP_HOLD
      ) {
        const sell = sellAllOrder(state);
        return sell === null ? [] : [sell];
      }
      return [];
    }

    // 6) Flat: try the main entry first.
    if (i >= Math.max(MAIN_K, TREND_K) && retBps(MAIN_K) > MAIN_T && retBps(TREND_K) > TREND_MIN) {
      const amount = state.cash < MAIN_SIZE ? state.cash : MAIN_SIZE;
      if (amount >= SCALP_SIZE) {
        mode = 'main';
        peak = close;
        entryBar = i;
        lastBuyPx = close;
        trims = 0;
        lastTrimPx = null;
        return [buyOrder(amount, state)];
      }
      return [];
    }

    // 7) Flat: pace-controlled scalp.
    if (i - lastScalpBar >= SCALP_COOLDOWN) {
      const strong = posInRange() > SCALP_PR && retBps(3) > SCALP_R3_BPS;
      const recent = fillBars.filter((t) => t > batch.t - PACE_WINDOW_MS).length;
      const weak = posInRange() > SCALP_PR;
      if ((strong || (weak && recent < PACE_TARGET)) && state.cash >= SCALP_SIZE) {
        mode = 'scalp';
        scalpEntry = close;
        scalpBar = i;
        lastScalpBar = i;
        return [buyOrder(SCALP_SIZE, state)];
      }
    }
    return [];
  },
});
