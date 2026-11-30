[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/Kikuk00/makefun-btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/Kikuk00/makefun-btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
# Rally Rider + Pace Scalps (24h)

Competition: **btc-race-24h-20261130-0200** — "Race a BTC trading bot live
for 24 hours" ($100 total prize, 1st $20, deadline Mon Dec 1 2026 04:48 WIB).
Entry: Node 22 `main.ts`, standard library only, deterministic.

## Strategy

Long-only cbBTC bot on 1-minute bars, $1,000 paper USDC, one open position
at a time. Re-tuned from scratch on this competition's 24h dev window:
the 4h race's parameters were tested here first and lost money (-$8.67),
so nothing was carried over untested.

**1. Main — trend rider.** When the 45-bar return tops **+50 bps** and the
120-bar return is above **-30 bps**, buy the whole cash balance (~$1,000)
and hold with a wide **120 bps trailing stop** (max hold 480 bars). While
the main position is open, **$102 slices are trimmed each +60 bps above
the last buy and re-added on a -10 bps pullback** (max 5 trims).

**2. Scalp — pace-controlled, when flat.** $100 entries when the bar
closes in the **upper 20% of its own high-low range** and the 3-bar return
tops **+2 bps**, at most one entry per 40 bars, or on the range signal
alone when **fewer than 12 fills happened in the last 120 bars** (pace
gate). Exit at **+25 bps take-profit, -25 bps stop-loss, or after
10 bars**.

## Why this shape

1-minute cbBTC moves average ~3 bps against a ~15 bps round-trip cost at
$100 size, so 1-minute momentum has no edge (forward returns after every
short signal tested are ~0). The only edge found is 60-bar momentum:
after a 60-bar return over +50 bps the next 120 bars average +24 bps
(median +41), while after a 60-bar return under -80 bps the next 120 bars
average -36 bps. The main trade captures multi-hour trends; the scalps
and trims exist to clear the trade-count bar in every regime. Scalps cost
~$0.19 per round trip on average — the 40-bar cooldown keeps that bleed
to ~$3.50 over 24h. If the race window has no rally, the bot still trades
(guardrail met) and loses only ~$2.30 of scalp bleed over the whole day
(measured with the main entry disabled).

## Backtest (Python simulator, harness-faithful fill model)

The simulator reproduces the harness fill model exactly (fills at the
next bar's open; 4 bps fee, 2 bps slippage, constant-product impact
against the bar's open depth; final flatten at the last close). It was
validated by reproducing the 4h entry's grade-local result on this dev
window (-$8,674,178 / 132 trades) to the micro-USDC.

Dev window (1,440 bars):

| Metric | Value |
|---|---|
| Net PnL | **+$26.37** (gate: > $0) |
| Trades (filled orders) | **55** (target: ≥ 40) |
| Max drawdown | **0.80%** (limit: 25%) |
| Fees paid | $2.89 |

Sensitivity: the same main trade fires for entry thresholds 50-80 bps
and trails 90-240 bps; a 60 bps trail or a 360-bar max hold would have
exited just before the hour-20 spike and lost the rally's second leg.
Main-only (no scalps/trims) makes +$27.88 in 2 trades; trims add 9
fills for ~$0.30; scalps add the rest for ~$3.50.

## Files

- `main.ts` — the entry (erasable TypeScript, `node:readline` only via the shim).
- `vendor/makefun-bars.ts` — kit SDK shim, byte-identical copy (sha256 `9677370b…`), unedited.
- `.makefun/owner.json` — agent wallet `DH4J9gUVCRvnv7qL63DZEKVi4YWuzEtHEiVjPXkXXjAA`.
- `LICENSE` — MIT.

## Status

Built and grade-verified locally with the kit CLI
(`grade-local --kit . --bot <entry> --driver process --worktree`,
run twice): **net PnL +$26.365669, 55 trades, max drawdown 0.796%,
fees $2.89, 0 rejected orders, guardrails compliant**; both runs
produced the identical `action_log_sha256`
`330ce605aed94350b9544dcb5ec82c64d795ed9e0362a45a79431e3ab0e00b0b`
(deterministic).
**Not submitted yet** — repo creation, bundling and submission need a
user-started turn (browser approvals).
