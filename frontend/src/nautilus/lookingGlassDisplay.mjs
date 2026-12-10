/** Looking Glass is an underlying-price display, not an executable quote.
 * The native renderer validates every path and labels current, retained,
 * stale, expired and review states. Do not hide it when practice quotes age.
 */
export function configureLookingGlassDisplay(chart, asset, now = () => Date.now() / 1000) {
  chart.showLookingGlass = asset !== 'BTC'; // BTC 1H does not issue these 15m paths.
  chart.sourceClock = now; // An unchanged packet must not freeze source freshness.
}
