// Administrator-issued guest access uses UTC dates from MongoDB.
// Mongo's naive ISO timestamps are UTC, never the browser's local time.
export function guestDate(value) {
  if (typeof value !== 'string' || !value) return null;
  const stamp = /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : value + 'Z';
  const date = new Date(stamp);
  return Number.isFinite(date.valueOf()) ? date : null;
}
export function guestState(member, now = Date.now()) {
  if (!member || member.is_admin || member.disabled === true || (member.role && member.role !== 'member')) return { eligible: false, active: false };
  const end = guestDate(member.guest_access_until);
  const trialEnd = guestDate(member.trial_end_date);
  const issued = member.status === 'trial' && end && trialEnd && end.valueOf() === trialEnd.valueOf() && !member.guest_access_revoked_at;
  const active = Boolean(issued && end.valueOf() > now);
  const eligible = ['pending', 'trial_expired'].includes(member.status) || (member.status === 'trial' && (issued || (trialEnd && trialEnd.valueOf() <= now)));
  return { eligible: Boolean(eligible), active, issued: Boolean(issued), end };
}
export function guestRequest(selection, custom, now = Date.now()) {
  if (['24','72','168'].includes(selection)) return { action: 'grant', duration_hours: Number(selection) };
  if (selection !== 'custom') throw new Error('Choose a guest access duration.');
  const date = new Date(custom);
  if (!Number.isFinite(date.valueOf()) || date.valueOf() <= now || date.valueOf() > now + 30*86400000) throw new Error('Choose a future date within 30 days.');
  return { action: 'grant', expires_at: date.toISOString() };
}
export function guestEndLabel(date) {
  return date ? date.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }) : '';
}
