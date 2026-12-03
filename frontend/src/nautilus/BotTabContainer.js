import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BotWorkspace from './BotWorkspace';
import { adaptNativeSnapshot, accountMarks, BOT_ASSETS } from './snapshotAdapter';
import { mergeSnapshotResponse } from './snapshotTransport.mjs';
import { mergeObserver } from './observerStudy.mjs';
import { calculateAccountSummary, practiceTradeHistory, quotePurchase } from './practiceEngine';
import { preferNewerPracticeLedger, roomAssetsToPoll, startVisiblePolling } from './roomPolling.mjs';

let chartScriptPromise;
export function loadNautilusChart() {
  if (window.NautilusChart) return Promise.resolve();
  if (!chartScriptPromise) chartScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${process.env.PUBLIC_URL || ''}/nautilus-chart.js?view=cockpit-20261127`;
    script.onload = () => { window.dispatchEvent(new Event('nautilus:ready')); resolve(); };
    script.onerror = () => { chartScriptPromise = null; script.remove(); reject(new Error('The Nautilus chart could not load.')); };
    document.head.appendChild(script);
  });
  return chartScriptPromise;
}

export default function BotTabContainer({ asset, currentUser, apiBase }) {
  const [feeds, setFeeds] = useState({});
  const [observerFeed,setObserverFeed] = useState(null);
  const feedTransport = useRef({ session: null, feeds: {} });
  const [clockTick, setClockTick] = useState(Date.now());
  const [ledger, setLedger] = useState(null);
  const [messages, setMessages] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const polledAssetKey = roomAssetsToPoll(asset, ledger?.account?.positions, BOT_ASSETS).join(',');
  const polledAssets = useMemo(() => polledAssetKey.split(',').filter(Boolean), [polledAssetKey]);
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
    const upstream = options.signal;
    if (upstream?.aborted) controller.abort();
    else upstream?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(cancel, 8000);
    try {
      const response = await fetch(`${apiBase}/nautilus${path}`, { ...options, signal: controller.signal, headers: headers(), cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof body?.detail === 'string' ? body.detail : `Request failed (${response.status}).`);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('The server response was incomplete. Refresh and try again.');
      return body;
    } finally {
      clearTimeout(timeout);
      upstream?.removeEventListener('abort', cancel);
    }
  }, [apiBase, headers]);
  const acceptLedger = useCallback(result => setLedger(previous => preferNewerPracticeLedger(previous, result)), []);
  const refreshAccount = useCallback(async () => acceptLedger(await request('/practice')), [request, acceptLedger]);

  useEffect(() => { loadNautilusChart().catch(e => setError(e.message)); }, []);
  useEffect(() => {
    const timer = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const session = JSON.stringify([apiBase, currentUser.id, currentUser.active_session_id]);
    if (feedTransport.current.session !== session) {
      feedTransport.current = { session, feeds: {} };
      setFeeds({});
    }
    const cache = feedTransport.current;
    return startVisiblePolling(async signal => {
      const results = await Promise.allSettled(polledAssets.map(async symbol => {
        const previous = cache.feeds[symbol];
        const base = typeof previous?.revision === 'string' ? '&base=' + encodeURIComponent(previous.revision) : '';
        const result = await request(`/bots/${symbol}?transport=delta1${base}`, { signal });
        let merged;
        try { merged = mergeSnapshotResponse(previous, result); }
        catch (error) {
          if (signal.aborted) throw error;
          merged = mergeSnapshotResponse(null, await request(`/bots/${symbol}?transport=delta1`, { signal }));
        }
        if (!signal.aborted && feedTransport.current === cache) cache.feeds[symbol] = merged;
        return [symbol, merged];
      }));
      if (signal.aborted || feedTransport.current !== cache) return;
      setFeeds(previous => {
        const next = { ...previous, ...Object.fromEntries(results.filter(r => r.status === 'fulfilled').map(r => r.value)) };
        for (let i = 0; i < results.length; i++) if (results[i].status === 'rejected') {
          const symbol = polledAssets[i];
          next[symbol] = { snapshot: previous[symbol]?.snapshot || null, receivedAt: previous[symbol]?.receivedAt, state: 'offline' };
        }
        return next;
      });
    }, 3000);
  }, [request, polledAssets, apiBase, currentUser.id, currentUser.active_session_id]);
  useEffect(() => { refreshAccount().catch(e => setError(e.message)); }, [refreshAccount]);
  useEffect(() => {
    if (!hasPracticePositions) return undefined;
    return startVisiblePolling(async signal => {
      const result = await request('/practice', { signal });
      if (!signal.aborted) acceptLedger(result);
    }, 15000, { onError: error => setError(error.message) });
  }, [hasPracticePositions, request, acceptLedger]);
  useEffect(() => {
    setMessages([]);
    return startVisiblePolling(async signal => {
      try { const result = await request(`/chat/${asset}`, { signal }); if (!signal.aborted) setMessages(result.messages || []); }
      catch (e) { if (!signal.aborted) setError(e.message); }
    }, 5000);
  }, [asset, request]);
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
    } catch (e) { setError(e.message); await refreshAccount().catch(() => {}); return false; }
    finally { setBusy(false); }
  };
  const snapshots = useMemo(() => Object.fromEntries(BOT_ASSETS.map(symbol => {
    const feed = feeds[symbol] || {};
    try { return [symbol, adaptNativeSnapshot(feed.snapshot, symbol, { state: feed.state || 'offline', receivedAt: feed.receivedAt, now: Date.now() / 1000 })]; }
    catch (_) { return [symbol, adaptNativeSnapshot(null, symbol)]; }
  })), [feeds, clockTick]);
  const account = ledger?.account;
  const summary = account ? calculateAccountSummary(account, accountMarks(account, snapshots)) : {};
  const snapshot = snapshots[asset] || adaptNativeSnapshot(null, asset);
  const observe = snapshot.feedIndicator !== 'connected' && snapshot.mode !== 'live' && snapshot.mode !== 'replay';
  useEffect(() => {
    setObserverFeed(null);
    if (!observe) return undefined;
    let previous=null, lastFull=0, nextAllowed=0;
    return startVisiblePolling(async signal=>{
      if (Date.now()<nextAllowed) return;
      try {
        const full=Date.now()-lastFull>=300000 || !Number.isFinite(previous?.history_end);
        const result=await request(`/observer/${asset}?study=client${full?'':'&since='+previous.history_end}`,{signal});
        if(signal.aborted) return;
        previous=mergeObserver(previous,result);
        if(full||result.full_history)lastFull=Date.now();
        setObserverFeed(previous);
      } catch (_) {
        if(!signal.aborted){nextAllowed=Date.now()+60000; if(previous)setObserverFeed({...previous,state:'stale',spot:null});}
      }
    },5000);
  },[asset,observe,request]);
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
    {error && <div className="cashout-room-notice" role="status">{error}<button onClick={() => setError('')} aria-label="Dismiss status">×</button></div>}
    <BotWorkspace currentUser={currentUser} chatMode="community" asset={asset} snapshot={snapshot} observerFeed={observe && observerFeed?.room===asset ? observerFeed : null} account={account} practice={practice} chatMessages={messages} fullscreen={fullscreen || expanded}
      onRequestFullscreen={toggleFullscreen}
      onBuyPractice={values => command('buy', values)}
      onClosePractice={positionId => command('close', { positionId })}
      onResetPractice={() => command('reset', {})}
      onSendChat={async text => {
        const room = asset, user = currentUser.id;
        try {
          const result = await request(`/chat/${room}`, { method: 'POST', body: JSON.stringify({ text }) });
          if (activeRoom.current === room && activeUser.current === user) setMessages(old => old.some(message => message.id === result.message.id) ? old : [...old, result.message]);
          return true;
        } catch (e) { if (activeRoom.current === room && activeUser.current === user) setError(e.message); return false; }
      }} />
  </section>;
}
