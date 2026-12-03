import test from 'node:test';
import assert from 'node:assert/strict';
import {guestDate,guestState,guestRequest} from './guestAccessModel.mjs';
const now=Date.parse('2026-12-03T20:00:00Z');
test('naive server timestamps mean UTC',()=>{assert.equal(guestDate('2026-12-03T20:00:00').valueOf(),now);assert.equal(guestDate('invalid'),null)});
test('pending account eligible; approved account protected',()=>{assert.ok(guestState({status:'pending'},now).eligible);assert.ok(!guestState({status:'approved'},now).eligible)});
test('guest active until exact expiration',()=>{const member={status:'trial',trial_end_date:'2026-12-04T20:00:00',guest_access_until:'2026-12-04T20:00:00'};assert.ok(guestState(member,now).active);assert.ok(!guestState(member,now+86400000).active)});
test('preset and custom duration, 30-day bound',()=>{assert.deepEqual(guestRequest('72','',now),{action:'grant',duration_hours:72});assert.equal(guestRequest('custom','2026-12-05T20:00:00Z',now).expires_at,'2026-12-05T20:00:00.000Z');assert.throws(()=>guestRequest('custom','2027-01-05T20:00:00Z',now))});
