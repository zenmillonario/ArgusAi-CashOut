# Independent Nautilus chart helper

The member chart can continue when a Windows PAPER bot or publisher is stopped.
This service supplies observed public market data and historical comparisons;
bot status, entries, positions, P&L and member practice remain separate.

## Request and lifecycle

The existing member/session access check protects both routes:

- `POST /api/nautilus/chart-helper/{asset}` accepts a viewer ID and optional
  history version. Supported rooms are `BTC` (hourly), `BTC15M`, `ETH`, `SOL`,
  and `XRP`. A successful response has role `MARKET_HELPER` and snapshot mode
  `MARKET_HELPER_READONLY`, never `PAPER_ONLY`.
- `DELETE /api/nautilus/chart-helper/{asset}/{viewer_id}` releases that member's
  view. It does no provider work.

There is no background task. A visible member's request is the only trigger for
a refresh. The browser starts the helper only for the displayed room when its
native bot chart is unavailable/stale. It stops requests and releases the view
when hidden, unmounted or replaced by a current bot chart. Fleet view requests
only its focused chart. An already dispatched public request can finish; the
server checks active viewers again before subsequent market/book work.

Viewer leases expire after 30 seconds and are bounded per process (2,048 total,
12 per member). Resource locks coalesce concurrent readers. BTC and BTC15M use
one shared BTC-USD price/history cache. These are process-local limits, not a
claim of a global multi-worker request budget.

The visible refresh cadence is six seconds. Underlying quotes and contract
books cache for six seconds, completed history refreshes once at a newly
observed minute (with 60-second failure backoff), and contract discovery caches
for 30 seconds. Current contract quote validity remains
three seconds. Between polls, the chart retains the original historical paths
with stale/inspection labels; it does not extend timestamps or turn a cached
book into an executable quote.

## Data and identity

The provider uses fixed public GET endpoints, no venue credentials or account
access, no redirects, a three-second total timeout per request, a one-MiB
response cap, and at most four simultaneous requests per process.

Coinbase Exchange supplies the actual source timestamp and spot price plus
completed one-minute OHLC buckets. Gaps remain gaps. Unfinished buckets are not
historical references; EMA9/30 readiness restarts at each gap. Repeated history
responses preserve the first-observation time of unchanged rows, while a
revision receives its actual later receipt time. Comparison anchors, EMA
slopes, readiness and reference windows all use only completed rows known by
the source tick being compared.

A separate `observed_candle` contains only actual ticker samples in the current
minute. Its open/high/low/close describe those samples, with `complete: false`
and `quality: sampled`; the native tooltip identifies that extremes may be
missing. This partial row advances the live chart edge to the actual tick. It
never enters completed history or model references, is discarded at minute
rollover, and does not invalidate the cached history version. Conflicting or
out-of-order source ticks cannot change it.

Kalshi public listings supply the actual ticker, close time and strike. The
current close horizon is bounded; discovery follows up to three 200-row pages
and rejects incomplete/repeating cursor chains. It reports
`INCOMPLETE_MARKET_LIST` rather than choosing from an incomplete ladder. The
hourly room displays the nearest actual strike at the next current close.
Missing listings do not prevent the real spot chart, and do not invent a
contract, target, clock or Looking Glass issue. Actual opposite-side bids form
display asks under the binary-book convention; missing levels remain unknown.

History has a 300-candle cap, quote history 180 points, targets 32, and each
response a 256-KiB cap. If history is unchanged the response omits duplicate
candles/EMAs/targets, identified by its history version. The frontend accepts
that delta only for the same helper generation/version and never merges it
into bot records.

## Looking Glass model

`backend/nautilus_historical_paths.py` is the unchanged pure display-comparison
function used by the inspected Nautilus package, with SHA-256:

`da901f9ae0d13034cf8bc0c22271654ea1ba52cfd18772d29abb8819ffb04f83`

It reuses completed contiguous historical price-change windows at the actual
source anchor. Paths are conditional comparisons, not calibrated probabilities
or trade instructions. XRP/ETH/SOL use the native normalization convention and
are converted back to their actual displayed units. The existing hourly BTC
room does not receive the 15-minute comparison. No new strategy, bot signal or
position is manufactured for the helper.

The backend does not write helper packets into the bot snapshot collection.
The existing ingest/quote verifier rejects helper mode. The frontend uses a
separate chart view model and keeps practice actions, marks and bot cards on
native PAPER records. It explicitly requires `PAPER_ONLY` plus `readonly` for
native practice eligibility.

## Other corrections in the same change

The wrapper no longer hides Looking Glass simply because a practice quote
expired. The shipped renderer still checks path anchors, contracts, horizons
and source state. Explicit archived review suppresses current forecasts.

The explicit snapshot projection preserves full-budget PAPER assumptions, and
the position/trade UI labels observed-quote, zero-slippage models as models.
That metadata does not grant market depth verification or practice authority.

## Verification and deployment boundary

Tests use synthetic provider responses and the real service, router, adapter
and shipped renderer. They cover no-viewer idleness, release/expiry, concurrent
readers, BTC cache sharing, history revisions, quote expiry, gaps, all five
rooms, rollover, pagination, access checks, unchanged bot storage and rejected
practice. The generated `CHART_HELPER_V1_SYNTHETIC_BTC15M.json` fixture is
explicitly synthetic. Renderer integration confirms ten unchanged paths stay
visible through the six-second refresh interval with appropriate stale labels.

The dedicated CI workflow runs backend regressions, frontend model/renderer
tests, and the existing locked production build. It has no deployment step.
Branch/PR preparation does not establish a deployed provider connection or a
live member-session result. Existing hosting/deployment instructions remain in
`docs/member-launch-plan.md` and `docs/bot-operations.md`.

## Provider schema references

- [Coinbase Exchange product ticker](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker)
- [Coinbase Exchange product candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles)
- [Kalshi market discovery](https://docs.kalshi.com/api-reference/market/get-markets)
- [Kalshi public order book](https://docs.kalshi.com/api-reference/market/get-market-orderbook)

The documented close-time filters cannot be combined with `status=open`;
returned lifecycle values are therefore validated locally. The order-book
schema contains YES/NO bids, and the helper preserves missing levels instead
of manufacturing a spread.
