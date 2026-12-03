import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { sessionHeaders } from '../sessionAuth.mjs';
import { guestDate, guestState, guestRequest, guestEndLabel } from './guestAccessModel.mjs';

export default function GuestAccessPanel({ member, currentUser, apiBase, isDarkTheme, onChanged }) {
  const [selection, setSelection] = useState('24');
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);
  const state = guestState(member);
  if (!state.eligible || !currentUser?.is_admin || member.id === currentUser.id) return null;
  const inputClass = 'block w-full rounded border px-3 py-2 text-sm ' + (isDarkTheme ? 'bg-gray-800 border-white/20 text-white' : 'bg-white border-gray-300 text-gray-900');
  const submit = async (revoke) => {
    if (pending.current) return;
    setError(''); setNotice('');
    let body;
    try {
      body = revoke ? { action: 'revoke' } : guestRequest(selection, custom);
    } catch (err) { setError(err.message); return; }
    const label = member.real_name || member.username;
    const end = body.expires_at ? guestEndLabel(guestDate(body.expires_at)) : body.duration_hours === 24 ? '24 hours' : body.duration_hours === 72 ? '3 days' : '7 days';
    if (!window.confirm(revoke ? `Revoke ${label}'s guest access and sign out their current session? Paid access is not changed.` : `Grant ${label} temporary access (${end})? No payment or permanent membership is recorded.`)) return;
    pending.current = true; setBusy(true);
    const request = new AbortController(); controller.current = request;
    try {
      const response = await axios.post(`${apiBase}/admin/users/${encodeURIComponent(member.id)}/guest-access`, body,
        { headers: sessionHeaders(currentUser), signal: request.signal });
      if (request.signal.aborted) return;
      setNotice(response.data.state === 'revoked' ? 'Guest access revoked.' : 'Guest access granted through ' + guestEndLabel(guestDate(response.data.expires_at)) + '.');
      onChanged?.();
    } catch (err) {
      if (!request.signal.aborted) setError(typeof err.response?.data?.detail === 'string' ? err.response.data.detail : 'Could not update temporary access.');
    } finally {
      pending.current = false;
      if (!request.signal.aborted) setBusy(false);
    }
  };
  return <details className={`mt-3 w-full rounded-lg border p-3 ${isDarkTheme ? 'border-cyan-400/30 bg-cyan-900/10' : 'border-cyan-300 bg-cyan-50'}`}>
    <summary className="cursor-pointer font-semibold text-sm min-h-[44px] flex items-center">{state.active ? 'Manage temporary access' : 'Grant temporary access'}</summary>
    {state.active && <p className="text-xs mb-3">Guest access expires {guestEndLabel(state.end)}.</p>}
    <p className="text-xs mb-3 opacity-80">Free, expiring access to the existing account. No payment is recorded.</p>
    <label className="block text-xs mb-1" htmlFor={`guest-duration-${member.id}`}>Access duration</label>
    <select id={`guest-duration-${member.id}`} className={inputClass} value={selection} disabled={busy} onChange={event => setSelection(event.target.value)}>
      <option value="24">24 hours</option><option value="72">3 days</option><option value="168">7 days</option><option value="custom">Custom expiration (up to 30 days)</option>
    </select>
    {selection === 'custom' && <div className="mt-2"><label className="block text-xs mb-1" htmlFor={`guest-end-${member.id}`}>Expiration — your local time</label><input id={`guest-end-${member.id}`} type="datetime-local" value={custom} disabled={busy} className={inputClass} onChange={event => setCustom(event.target.value)}/></div>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={() => submit(false)} className="rounded bg-cyan-700 hover:bg-cyan-800 text-white px-3 py-2 min-h-[44px] text-sm disabled:opacity-50">{busy ? 'Updating…' : state.active ? 'Set new expiration' : 'Grant access'}</button>
      {state.issued && <button type="button" disabled={busy} onClick={() => submit(true)} className="rounded border border-red-500 px-3 py-2 min-h-[44px] text-sm disabled:opacity-50">Revoke guest access</button>}
    </div>
    {notice && <p role="status" className="mt-2 text-xs">{notice}</p>}
    {error && <p role="alert" className="mt-2 text-xs">{error}</p>}
  </details>;
}
