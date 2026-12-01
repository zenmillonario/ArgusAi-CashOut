// Chart-first CashOutAI room presentation state, separate from the PAPER
// engine, publisher, account ledger, verified bid/ask and practice execution.
const cardDefaults = Object.freeze({ position: true, trades: true, net: true, ladder: false });
const dockDefaults = Object.freeze({ practice: false, history: false, learn: false, parent: false });
const panelKeys = Object.keys(cardDefaults), dockKeys = Object.keys(dockDefaults);

export function roomLayoutStorageKey(userId, asset, compact = false) {
  if (!userId || !asset) return null;
  return `cashoutai-nautilus-layout-v2:${String(userId)}:${String(asset)}:${compact ? 'compact' : 'wide'}`;
}

export function defaultRoomLayout(compact = false) {
  return { sidebarOpen: !compact, cards: { ...cardDefaults }, dock: { ...dockDefaults } };
}

export function readRoomLayout(storage, userId, asset, compact = false) {
  const defaults = defaultRoomLayout(compact), key = roomLayoutStorageKey(userId, asset, compact);
  if (!storage || !key) return defaults;
  try {
    const saved = JSON.parse(storage.getItem(key) || 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaults;
    const cards = { ...defaults.cards }, dock = { ...defaults.dock };
    for (const field of panelKeys) if (typeof saved.cards?.[field] === 'boolean') cards[field] = saved.cards[field];
    for (const field of dockKeys) if (typeof saved.dock?.[field] === 'boolean') dock[field] = saved.dock[field];
    return {
      sidebarOpen: typeof saved.sidebarOpen === 'boolean' ? saved.sidebarOpen : defaults.sidebarOpen,
      cards, dock,
    };
  } catch { return defaults; }
}

export function saveRoomLayout(storage, userId, asset, compact, layout) {
  const key = roomLayoutStorageKey(userId, asset, compact);
  if (!storage || !key) return false;
  try {
    storage.setItem(key, JSON.stringify({
      sidebarOpen: layout.sidebarOpen === true,
      cards: Object.fromEntries(panelKeys.map(field => [field, layout.cards?.[field] === true])),
      dock: Object.fromEntries(dockKeys.map(field => [field, layout.dock?.[field] === true])),
    }));
    return true;
  } catch { return false; }
}

// A recorded, actually owned PAPER position, not a scenario, a predicted
// trade, an archived unsettled contract or a member's virtual practice.
export function currentPaperEntrySignal(snapshot, now = Date.now() / 1000) {
  const native = snapshot?.native, market = native?.market, run = native?.run;
  if (native?.mode !== 'PAPER_ONLY' || native.readonly !== true ||
      run?.stopped !== false || run?.review !== false || run?.fresh !== true ||
      !Number.isFinite(native.server_now) || Math.abs(now - native.server_now) > 20 ||
      !market?.ticker || market.fresh !== true ||
      !Number.isFinite(market.close_ts) || market.close_ts <= now ||
      !Array.isArray(native.positions)) return null;
  const position = native.positions
    .filter(p => p && p.ticker === market.ticker && p.closed !== true &&
      ['YES', 'NO'].includes(p.side) &&
      Number.isFinite(p.entry_ts) &&
      Number.isFinite(p.remaining_qty ?? p.qty) &&
      (p.remaining_qty ?? p.qty) > 0)
    .sort((a,b) => b.entry_ts - a.entry_ts)[0];
  if (!position || position.entry_ts > now + 2) return null;
  return {
    key: [run.run_id || '', position.ticker, position.position_id ?? position.trade_id ?? position.key ?? '',
          position.side, position.entry_ts].join('|'),
    enteredAt: position.entry_ts,
    side: position.side,
  };
}

export function shouldRevealNewEntry(previous, current, now = Date.now() / 1000) {
  // Undefined = no source has arrived yet; never open for an already-active
  // position when a member first visits the room.
  return previous !== undefined && Boolean(current) &&
    previous !== current.key && current.enteredAt <= now + 2 &&
    now - current.enteredAt >= -2 && now - current.enteredAt <= 90;
}
