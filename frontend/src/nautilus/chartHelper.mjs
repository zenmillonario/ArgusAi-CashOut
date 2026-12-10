import { startVisiblePolling } from './roomPolling.mjs';

const finite = value => typeof value === 'number' && Number.isFinite(value);
const recent = (value, now, age = 12) => finite(value) && value > 0 && now - value >= -2 && now - value <= age;

// Chart freshness is independent of the much shorter practice quote deadline.
export function botChartIsCurrent(feed, now = Date.now() / 1000) {
  const native = feed?.snapshot;
  const received = Date.parse(feed?.receivedAt) / 1000;
  return feed?.state !== 'offline' && native?.mode === 'PAPER_ONLY' && native.readonly === true
    && native.run?.fresh === true && native.run.stopped === false && native.run.review === false
    && native.market?.fresh === true && recent(native.server_now, now)
    && recent(native.market.time, now) && recent(received, now)
    && Array.isArray(native.candles) && native.candles.length > 0;
}

export function isChartHelper(packet, asset) {
  const native = packet?.snapshot;
  return packet?.role === 'MARKET_HELPER' && native?.mode === 'MARKET_HELPER_READONLY'
    && native.readonly === true && native.asset?.symbol === asset
    && native.run?.role === 'CHART_HELPER' && typeof native.run.run_id === 'string'
    && native.chart_helper?.adviser_only === true && native.chart_helper.execution_authority === false
    && typeof packet.history_version === 'string';
}

// Delta history is reusable only within the same helper generation, asset and
// history version. Bot packets, positions and balances never enter this store.
export function mergeChartHelper(previous, incoming, asset) {
  if (!isChartHelper(incoming, asset)) return previous || null;
  if (isChartHelper(previous, asset)
    && previous.snapshot.run.run_id === incoming.snapshot.run.run_id
    && finite(previous.snapshot.server_now) && finite(incoming.snapshot.server_now)
    && incoming.snapshot.server_now < previous.snapshot.server_now) return previous;
  const sameHistory = isChartHelper(previous, asset)
    && previous.snapshot.run.run_id === incoming.snapshot.run.run_id
    && previous.history_version === incoming.history_version;
  if (incoming.history_unchanged === true && !sameHistory) return previous || null;
  const snapshot = { ...incoming.snapshot, positions: [], trades: [], accounting: {} };
  for (const key of ['candles', 'emas', 'targets']) {
    if (!Array.isArray(snapshot[key])) snapshot[key] = sameHistory && incoming.history_unchanged === true
      ? previous.snapshot[key] || [] : [];
  }
  return { ...incoming, snapshot };
}

// One loop for visible chart tiles. Hidden practice-position rooms are never
// passed here. Upstream work happens only on POST; release has no polling loop.
export function startChartHelperPolling({ assets, viewerId, request, getBotFeed,
  getHelper, acceptHelper, visibility = document, now = () => Date.now() / 1000,
  setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {} }) {
  const leased = new Set();
  let disposed = false;
  const release = asset => {
    if (!leased.delete(asset)) return;
    request(`/chart-helper/${encodeURIComponent(asset)}/${encodeURIComponent(viewerId)}`, { method: 'DELETE' }).catch(() => {});
  };
  const releaseAll = () => { for (const asset of [...leased]) release(asset); };
  const onVisibility = () => { if (visibility.visibilityState === 'hidden') releaseAll(); };
  visibility.addEventListener('visibilitychange', onVisibility);
  const stop = startVisiblePolling(async signal => {
    await Promise.allSettled(assets.map(async asset => {
      if (botChartIsCurrent(getBotFeed(asset), now())) { release(asset); return; }
      leased.add(asset);
      try {
        const prior = getHelper(asset);
        const packet = await request(`/chart-helper/${encodeURIComponent(asset)}`, {
          method: 'POST', signal, timeoutMs: 12000,
          body: JSON.stringify({ viewer_id: viewerId, history_version: prior?.history_version || null }),
        });
        if (!disposed && !signal.aborted && visibility.visibilityState !== 'hidden') acceptHelper(asset, packet);
      } catch (error) {
        if (!disposed && !signal.aborted) onError(asset, error);
      } finally {
        if (disposed || signal.aborted || visibility.visibilityState === 'hidden') release(asset);
      }
    }));
  }, 6000, { visibility, setTimer, clearTimer });
  return () => {
    disposed = true; stop(); releaseAll();
    visibility.removeEventListener('visibilitychange', onVisibility);
  };
}
