import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BotWorkspace, { FleetWorkspace } from './BotWorkspace';
import { adaptNativeSnapshot, adaptChartHelper, accountMarks, BOT_ASSETS } from './snapshotAdapter';
import { calculateAccountSummary, practiceTradeHistory, quotePurchase } from './practiceEngine';
import { FLEET_ASSETS, preferNewerPracticeLedger, roomAssetsToPoll, roomPollingInterval, startVisiblePolling } from './roomPolling.mjs';
import { botChartIsCurrent, mergeChartHelper, startChartHelperPolling } from './chartHelper.mjs';

// Only transient read failures are quiet; explicit user writes are never retried.
function isTransientReadError(error) {
  return ['AbortError', 'TimeoutError', 'TypeError'].includes(error?.name)
    || error?.status === 408 || error?.status === 429
    || (Number.isInteger(error?.status) && error.status >= 500 && error.status <= 599);
}

let chartScriptPromise;
export function loadNautilusChart() {
  if (window.NautilusChart) return Promise.resolve();
  if (!chartScriptPromise) chartScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${process.env.PUBLIC_URL || ''}/nautilus-chart.js?view=entry-strip-20261209`;
    script.onload = () => { window.dispatchEvent(new Event('nautilus:ready')); resolve(); };
    script.onerror = () => { chartScriptPromise = null; script.remove(); reject(new Error('The Nautilus chart could not load.')); };
    document.head.appendChild(script);
  });
  return chartScriptPromise;
}

export default function BotTabContainer({ asset, currentUser, apiBase }) {
  const [feeds, setFeeds] = useState({});
  const [helpers, setHelpers] = useState({});
  const [fleetFocus, setFleetFocus] = useState(null);
  const feedsRef = useRef(feeds);
  const helpersRef = useRef(helpers);
  const viewerId = useRef(null);
  if (!viewerId.current) viewerId.current = crypto.randomUUID();
  feedsRef.current = feeds;
  helpersRef.current = helpers;
  const [clockTick, setClockTick] = useState(Date.now());
  const [ledger, setLedger] = useState(null);
  const [messages, setMessages] = useState([]);
  const [attachmentRoom, setAttachmentRoom] = useState(null);
  const [error, setError] = useState('');
  const [accountError, setAccountError] = useState('');
  const [chatError, setChatError] = useState('');
  const notice = error || accountError || chatError;
  const [busy, setBusy] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const isFleet = asset === 'FLEET';
  const helperAssetKey = (isFleet ? (fleetFocus ? [fleetFocus] : FLEET_ASSETS) : [asset])
    .filter(symbol => BOT_ASSETS.includes(symbol)).join(',');
  const knownHelperAssetKey = helperAssetKey.split(',')
    .filter(symbol => Object.prototype.hasOwnProperty.call(feeds, symbol)).join(',');
  const pollInterval = roomPollingInterval(asset);
  const polledAssetKey = roomAssetsToPoll(asset, ledger?.account?.positions, BOT_ASSETS).join(',');
  const polledAssets = useMemo(() => polledAssetKey.split(',').filter(Boolean), [polledAssetKey]);
  const hasPracticeAccount = Boolean(ledger?.account);
  const hasPracticePositions = Boolean(ledger?.account?.positions?.some(position => position.quantity > 0));
  const root = useRef(null);
  const activeRoom = useRef(asset);
  const activeUser = useRef(currentUser.id);
  activeRoom.current = asset;
  activeUser.current = currentUser.id;
  const headers = useCallback(() => ({ 'Content-Type': 'application/json', 'X-User-ID': currentUser.id, 'X-Session-ID': currentUser.active_session_id || '' }), [currentUser.id, currentUser.active_session_id]);
  const request = useCallback(async (path, options = {}) => {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const { timeoutMs = 8000, ...fetchOptions } = options;
    const upstream = fetchOptions.signal;
    if (upstream?.aborted) controller.abort();
    else upstream?.addEventListener('abort', cancel, { once: true });
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
    try {
      const response = await fetch(`${apiBase}/nautilus${path}`, { ...fetchOptions, signal: controller.signal, headers: headers(), cache: 'no-store' });
      const body = await response.json().catch(error => {
        if (controller.signal.aborted) throw error;
        return null;
      });
      if (!response.ok) {
        const error = new Error(typeof body?.detail === 'string' ? body.detail : `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('The server response was incomplete. Refresh and try again.');
      return body;
    } catch (error) {
      if (!upstream?.aborted && timedOut) {
        const timeoutError = new Error('The server took too long to respond. Check the current status before retrying.');
        timeoutError.name = 'TimeoutError';
        throw timeoutError;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      upstream?.removeEventListener('abort', cancel);
    }
  }, [apiBase, headers]);
  const loadChatImage = useCallback(async (messageId, signal) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 20000);
    try {
      const response = await fetch(`${apiBase}/nautilus/chat/${encodeURIComponent(asset)}/image/${encodeURIComponent(messageId)}`,
        { headers: headers(), signal: controller.signal, cache: 'no-store' });
      if (!response.ok || response.headers.get('content-type') !== 'image/webp') throw new Error('Image unavailable.');
      const blob = await response.blob();
      if (!blob.size || blob.size > 640 * 1024) throw new Error('Image unavailable.');
      return blob;
    } finally {
      clearTimeout(timeout); signal?.removeEventListener('abort', abort);
    }
  }, [apiBase, asset, headers]);
  const acceptLedger = useCallback(result => {
    setLedger(previous => preferNewerPracticeLedger(previous, result));
    setAccountError('');
  }, []);
  const refreshAccount = useCallback(async () => acceptLedger(await request('/practice')), [request, acceptLedger]);

  useEffect(() => { loadNautilusChart().catch(e => setError(e.message)); }, []);
  useEffect(() => {
    const timer = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    return startVisiblePolling(async signal => {
      if (isFleet) {
        // A slow feed must not delay the other three chart updates.
        await Promise.allSettled(polledAssets.map(async symbol => {
          try {
            const result = await request(`/bots/${symbol}`, { signal });
            if (!signal.aborted) setFeeds(previous => ({ ...previous, [symbol]: result }));
          } catch (error) {
            if (!signal.aborted) setFeeds(previous => ({ ...previous, [symbol]: {
              snapshot: previous[symbol]?.snapshot || null, receivedAt: previous[symbol]?.receivedAt, state: 'offline'
            } }));
          }
        }));
        return;
      }
      const results = await Promise.allSettled(polledAssets.map(async symbol => {
        const result = await request(`/bots/${symbol}`, { signal });
        return [symbol, result];
      }));
      if (signal.aborted) return;
      setFeeds(previous => {
        const next = { ...previous, ...Object.fromEntries(results.filter(r => r.status === 'fulfilled').map(r => r.value)) };
        for (let i = 0; i < results.length; i++) if (results[i].status === 'rejected') {
          const symbol = polledAssets[i];
          next[symbol] = { snapshot: previous[symbol]?.snapshot || null, receivedAt: previous[symbol]?.receivedAt, state: 'offline' };
        }
        return next;
      });
    }, pollInterval);
  }, [request, polledAssets, pollInterval, isFleet]);
  useEffect(() => startChartHelperPolling({
    assets: knownHelperAssetKey.split(',').filter(Boolean), viewerId: viewerId.current, request,
    getBotFeed: symbol => feedsRef.current[symbol],
    getHelper: symbol => helpersRef.current[symbol],
    acceptHelper: (symbol, packet) => setHelpers(previous => ({
      ...previous, [symbol]: mergeChartHelper(previous[symbol], packet, symbol),
    })),
  }), [knownHelperAssetKey, request]);
  useEffect(() => {
    // Retry initial loading until an account arrives, then poll only while
    // open practice positions require it. Preserve the last confirmed ledger.
    if (hasPracticeAccount && !hasPracticePositions) return undefined;
    return startVisiblePolling(async signal => {
      const result = await request('/practice', { signal });
      if (!signal.aborted) acceptLedger(result);
    }, 15000, {
      onError: error => { if (!isTransientReadError(error)) setAccountError(error.message); }
    });
  }, [hasPracticeAccount, hasPracticePositions, request, acceptLedger]);
  useEffect(() => {
    setMessages([]); setAttachmentRoom(null); setChatError('');
    if (isFleet) return undefined;
    return startVisiblePolling(async signal => {
      const result = await request(`/chat/${asset}`, { signal });
      if (!signal.aborted) {
        setMessages(result.messages || []);
        setAttachmentRoom(result.imageAttachments === true ? asset : null);
        setChatError('');
      }
    }, 5000, {
      onError: error => { if (!isTransientReadError(error)) setChatError(error.message); }
    });
  }, [asset, request, isFleet]);
  useEffect(() => {
    if (!expanded) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [expanded]);
  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === root.current);
    const key = event => { if (event.key === 'Escape') setExpanded(false); };
    document.addEventListener('fullscreenchange', changed); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('fullscreenchange', changed); document.removeEventListener('keydown', key); };
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (expanded) setExpanded(false);
      else if (root.current?.requestFullscreen) await root.current.requestFullscreen();
      else setExpanded(true);
    } catch (_) { setExpanded(value => !value); }
  };
  const command = async (path, payload) => {
    if (busy || !ledger?.account) return false;
    setBusy(true); setError('');
    try {
      const result = await request(`/practice/${path}`, { method: 'POST', body: JSON.stringify({ ...payload, attemptId: ledger.account.attemptId, revision: ledger.revision, transactionId: crypto.randomUUID() }) });
      acceptLedger(result); return true;
    } catch (e) {
      setError(isTransientReadError(e)
        ? 'The practice request was not confirmed. Check your practice positions and balance before retrying.'
        : e.message);
      await refreshAccount().catch(() => {});
      return false;
    }
    finally { setBusy(false); }
  };
  const snapshots = useMemo(() => Object.fromEntries(BOT_ASSETS.map(symbol => {
    const feed = feeds[symbol] || {};
    try { return [symbol, adaptNativeSnapshot(feed.snapshot, symbol, { state: feed.state || 'offline', receivedAt: feed.receivedAt, now: Date.now() / 1000 })]; }
    catch (_) { return [symbol, adaptNativeSnapshot(null, symbol)]; }
  })), [feeds, clockTick]);
  const chartSnapshots = useMemo(() => Object.fromEntries(BOT_ASSETS.map(symbol => {
    if (botChartIsCurrent(feeds[symbol], clockTick / 1000)) return [symbol, snapshots[symbol]];
    return [symbol, adaptChartHelper(helpers[symbol], symbol, clockTick / 1000) || snapshots[symbol]];
  })), [feeds, helpers, snapshots, clockTick]);
  if (isFleet) return <section id="cashout-bot-room" role="tabpanel" aria-labelledby="tab-bot-FLEET" ref={root} className={`cashout-room-shell ${expanded ? 'cashout-room-expanded' : ''}`}>
    {error && <div className="cashout-room-notice" role="status">{error}<button onClick={() => setError('')} aria-label="Dismiss status">×</button></div>}
    <FleetWorkspace snapshots={snapshots} chartSnapshots={chartSnapshots} now={clockTick} fullscreen={fullscreen || expanded} onRequestFullscreen={toggleFullscreen} onFocusedAssetChange={setFleetFocus} />
  </section>;
  const account = ledger?.account;
  const summary = account ? calculateAccountSummary(account, accountMarks(account, snapshots)) : {};
  const snapshot = snapshots[asset] || adaptNativeSnapshot(null, asset);
  const practice = { ...summary, ready: Boolean(account), busy, exitFee: 0, feesIncluded: false, feeLabel: 'Fees excluded from this practice model', error,
    positions: (summary.positions || []).map(p => ({ ...p, entryPrice: p.entryPrice, currentBid: p.currentBid })),
    attemptId: account?.attemptId,
    results: practiceTradeHistory(account, asset),
    quotePurchase: ({ ask, budget }) => {
      if (!account) return { error: 'Loading your practice balance.' };
      if (!snapshot.canPractice) return { error: 'Practice entries need a current bot quote.' };
      try { const result = quotePurchase({ account, ask, budget, fee: 0 }); return { ...result, fees: result.fee }; }
      catch (e) { return { error: e.message }; }
    },
  };
  return <section id="cashout-bot-room" role="tabpanel" aria-labelledby={`tab-bot-${asset}`} ref={root} className={`cashout-room-shell ${expanded ? 'cashout-room-expanded' : ''}`}>
    {notice && <div className="cashout-room-notice" role="status">{notice}<button onClick={() => { setError(''); setAccountError(''); setChatError(''); }} aria-label="Dismiss status">×</button></div>}
    <BotWorkspace currentUser={currentUser} chatMode="community" asset={asset} snapshot={snapshot} chartSnapshot={chartSnapshots[asset]} account={account} practice={practice} chatMessages={messages} fullscreen={fullscreen || expanded}
      onRequestFullscreen={toggleFullscreen}
      onBuyPractice={values => command('buy', values)}
      onClosePractice={positionId => command('close', { positionId })}
      onResetPractice={() => command('reset', {})}
      onLoadChatImage={attachmentRoom === asset ? loadChatImage : undefined}
      onSendChat={async (text, attachment) => {
        const room = asset, user = currentUser.id;
        try {
          const result = await request(`/chat/${room}${attachment ? '/image' : ''}`, { method: 'POST', body: JSON.stringify(attachment ? { text, image: attachment.data } : { text }), timeoutMs: attachment ? 30000 : 8000 });
          if (activeRoom.current === room && activeUser.current === user) setMessages(old => old.some(message => message.id === result.message.id) ? old : [...old, result.message]);
          return true;
        } catch (e) {
          if (activeRoom.current === room && activeUser.current === user) {
            setError(isTransientReadError(e)
              ? 'The chat message was not confirmed. Check the conversation before sending it again.'
              : e.message);
          }
          return false;
        }
      }} />
  </section>;
}
