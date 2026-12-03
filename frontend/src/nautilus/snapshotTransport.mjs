// Lossless, versioned transport. Never merge a delta into another base.
const arrayFields = new Set(['candles', 'emas', 'quotes', 'targets']);
export function mergeSnapshotResponse(previous, incoming) {
  if (!incoming || typeof incoming !== 'object') throw new Error('Invalid feed response');
  if (Object.prototype.hasOwnProperty.call(incoming, 'snapshot')) return incoming;
  const patch = incoming.delta;
  if (!patch || !previous?.snapshot || typeof previous.revision !== 'string' ||
      previous.revision !== patch.base || typeof incoming.revision !== 'string') {
    throw new Error('Chart revision unavailable; request a full snapshot.');
  }
  const snapshot = { ...previous.snapshot };
  const safe = k => typeof k === 'string' && !['__proto__', 'constructor', 'prototype'].includes(k);
  for (const key of patch.remove || []) {
    if (!safe(key)) throw new Error('Invalid snapshot key');
    delete snapshot[key];
  }
  for (const [key, value] of Object.entries(patch.set || {})) {
    if (!safe(key)) throw new Error('Invalid snapshot key');
    snapshot[key] = value;
  }
  for (const [key, edit] of Object.entries(patch.arrays || {})) {
    const old = previous.snapshot[key];
    if (!arrayFields.has(key) || !Array.isArray(old) || !Array.isArray(edit?.items) ||
        !Number.isSafeInteger(edit.drop) || !Number.isSafeInteger(edit.keep) ||
        edit.drop < 0 || edit.keep < 0 || edit.drop + edit.keep > old.length) {
      throw new Error('Invalid chart splice');
    }
    snapshot[key] = [...old.slice(edit.drop, edit.drop + edit.keep), ...edit.items];
  }
  return { snapshot, revision: incoming.revision, state: incoming.state, receivedAt: incoming.receivedAt };
}
