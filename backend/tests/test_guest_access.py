"""Guest access fixture tests; no production DB or email calls."""
import ast
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest
from unittest.mock import patch
from typing import Any, Dict

from fastapi import HTTPException, Request
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from guest_access import GuestAccessError, guest_trial, plan_guest_access
from membership import active_membership

NOW = datetime(2026, 12, 3, 20, 0, 0)

def member(**kw):
    return {"id": "guest", "status": "pending", "role": "member", **kw}

class GuestAccessTests(unittest.TestCase):
    def setUp(self):
        self.event = patch.dict(sys.modules, {"practice_event": SimpleNamespace(event_membership=lambda u, n: None)})
        self.event.start()
        self.addCleanup(self.event.stop)

    def grant(self, user=None, hours=24):
        return plan_guest_access(member() if user is None else user, {"action":"grant","duration_hours":hours}, "admin", NOW)

    def test_presets_expire_at_exact_deadline(self):
        for hours in (24,72,168):
            with self.subTest(hours=hours):
                old=member(history=["keep"], password_hash="unchanged")
                guard,changes,receipt=self.grant(old,hours)
                new={**old,**changes}
                end=NOW+timedelta(hours=hours)
                self.assertEqual(changes["trial_end_date"],end)
                self.assertEqual(changes["guest_access_until"],end)
                self.assertTrue(active_membership(new,end-timedelta(milliseconds=1)))
                self.assertFalse(active_membership(new,end))
                self.assertTrue(guest_trial(new))
                self.assertEqual(new["history"],["keep"])
                self.assertEqual(new["password_hash"],"unchanged")
                self.assertNotIn("billing_entitlement",changes)
                self.assertEqual(receipt["state"],"granted")
                self.assertEqual(guard["status"],{"$exists":True,"$eq":"pending"})

    def test_custom_timezone_and_bounds(self):
        _,changes,_=plan_guest_access(member(),{"action":"grant","expires_at":"2026-12-05T15:00:00-05:00"},"admin",NOW)
        self.assertEqual(changes["trial_end_date"],NOW+timedelta(days=2))
        for payload in ({"action":"grant","expires_at":"2026-12-05T20:00:00"},
                        {"action":"grant","expires_at":"2027-01-04T20:00:00Z"},
                        {"action":"grant","expires_at":"2026-12-03T20:00:00Z"},
                        {"action":"grant","duration_hours":True},
                        {"action":"grant","duration_hours":48},
                        {"action":"grant","duration_hours":24,"admin_id":"fake"}):
            with self.subTest(payload=payload),self.assertRaises(GuestAccessError):
                plan_guest_access(member(),payload,"admin",NOW)

    def test_existing_memberships_and_privileged_accounts_protected(self):
        for user in (member(status="approved"),member(manual_access_granted=True),member(billing_entitlement={}),
                     member(disabled=True),member(is_admin=True),member(role="moderator"),
                     member(status="rejected"),member(id="admin"),
                     member(status="trial",trial_end_date=NOW+timedelta(days=1))):
            with self.subTest(user=user),self.assertRaises(GuestAccessError):self.grant(user)
        with patch("guest_access.active_membership",return_value=True):
            with self.assertRaises(GuestAccessError):self.grant(member())

    def test_renew_and_revoke_exact_session(self):
        user={**member(active_session_id="original"),**self.grant()[1]}
        guard,renew,_=self.grant(user,72)
        self.assertEqual(guard["trial_end_date"]["$eq"],NOW+timedelta(hours=24))
        self.assertEqual(renew["trial_end_date"],NOW+timedelta(hours=72))
        user.update(renew)
        guard,changes,receipt=plan_guest_access(user,{"action":"revoke"},"admin",NOW)
        self.assertEqual(guard["active_session_id"]["$eq"],"original")
        self.assertIsNone(changes["active_session_id"])
        self.assertFalse(active_membership({**user,**changes},NOW))
        self.assertEqual(receipt["state"],"revoked")
        self.assertEqual(changes["status"],"trial_expired")
        self.assertNotIn("billing_entitlement",changes)
        with self.assertRaises(GuestAccessError):plan_guest_access(member(),{"action":"revoke"},"admin",NOW)

    def test_purchase_cannot_be_revoked_by_guest_action(self):
        user={**member(),**self.grant()[1],"status":"approved","billing_entitlement":{"managed_by":"manual_payment","lifetime":True}}
        self.assertTrue(active_membership(user,NOW+timedelta(days=40)))
        with self.assertRaises(GuestAccessError):plan_guest_access(user,{"action":"revoke"},"admin",NOW)

    def test_expired_guest_can_be_granted_again(self):
        old={**member(),**self.grant()[1],"status":"trial_expired"}
        self.assertTrue(active_membership({**old,**self.grant(old,168)[1]},NOW))

class GuestRouteTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        server=Path(__file__).resolve().parents[1]/"server.py"
        tree=ast.parse(server.read_text(encoding="utf-8"))
        node=next(n for n in tree.body if isinstance(n,ast.AsyncFunctionDef) and n.name=="admin_guest_access")
        node.decorator_list=[]
        self.user=member(active_session_id="old-session")
        self.admin=True;self.writes=[];self.invalidated=[];self.matched=1
        async def auth(request):
            if not self.admin:raise HTTPException(403,detail="Administrator access required.")
            return {"id":"admin"}
        async def find(query):return self.user
        async def update(guard,changes):
            self.writes.append((guard,changes))
            return SimpleNamespace(matched_count=self.matched)
        async def invalidate(uid,token):self.invalidated.append((uid,token))
        env=dict(__name__="guest_route_fixture",Request=Request,Dict=Dict,Any=Any,HTTPException=HTTPException,datetime=datetime,
                 require_authenticated_admin=auth,db=SimpleNamespace(users=SimpleNamespace(find_one=find,update_one=update)),
                 manager=SimpleNamespace(send_session_invalidation=invalidate))
        exec(compile(ast.fix_missing_locations(ast.Module(body=[node],type_ignores=[])),str(server),"exec"),env)
        self.route=env["admin_guest_access"]
        self.event=patch.dict(sys.modules,{"practice_event":SimpleNamespace(event_membership=lambda u,n:None)})
        self.event.start();self.addCleanup(self.event.stop)

    async def test_denied_admin_has_no_write(self):
        self.admin=False
        with self.assertRaises(HTTPException) as error:await self.route(None,"guest",{"action":"grant","duration_hours":24})
        self.assertEqual(error.exception.status_code,403);self.assertEqual(self.writes,[])

    async def test_grant_and_cas_failure(self):
        receipt=await self.route(None,"guest",{"action":"grant","duration_hours":24})
        self.assertEqual(receipt["state"],"granted");self.assertEqual(len(self.writes),1)
        self.matched=0
        with self.assertRaises(HTTPException) as error:await self.route(None,"guest",{"action":"grant","duration_hours":24})
        self.assertEqual(error.exception.status_code,409);self.assertEqual(self.invalidated,[])

    async def test_revoke_invalidates_prior_session(self):
        self.user.update(plan_guest_access(self.user,{"action":"grant","duration_hours":24},"admin",NOW)[1])
        receipt=await self.route(None,"guest",{"action":"revoke"})
        self.assertEqual(receipt["state"],"revoked");self.assertEqual(self.invalidated,[("guest","old-session")])
