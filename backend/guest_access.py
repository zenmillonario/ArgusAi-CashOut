"""Administrator-issued, expiring guest trials. Never a payment or permanent grant."""
from datetime import datetime, timedelta, timezone

try:
    from .membership import active_membership, utc_datetime, iso_date
except ImportError:
    from membership import active_membership, utc_datetime, iso_date

MAX_DAYS = 30
ALLOWED_HOURS = (24, 72, 168)
GUARD_FIELDS = ("status", "disabled", "is_admin", "role", "billing_entitlement",
                "manual_access_granted", "trial_start_date", "trial_end_date",
                "practice_event_trial", "practice_event_grant", "guest_access_until",
                "guest_access_revoked_at", "guest_access_granted_at",
                "guest_access_granted_by", "active_session_id")

class GuestAccessError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status

def guest_trial(user):
    end = utc_datetime(user.get("guest_access_until"))
    return bool(user.get("status") == "trial" and end is not None
                and end == utc_datetime(user.get("trial_end_date"))
                and user.get("practice_event_trial") is not True
                and not user.get("guest_access_revoked_at"))

def plan_guest_access(user, payload, admin_id, now):
    """Return CAS filter, bounded updates and public receipt. No database writes."""
    now = utc_datetime(now)
    if now is None:
        raise GuestAccessError("Invalid server time.", 500)
    now = now.replace(microsecond=now.microsecond//1000*1000)
    if not isinstance(payload, dict):
        raise GuestAccessError("Choose a temporary access action.")
    if (not isinstance(user, dict) or not user.get("id") or user.get("id") == admin_id
            or user.get("disabled") is True or user.get("is_admin") is True
            or user.get("role", "member") != "member"
            or user.get("status") not in ("pending", "trial", "trial_expired")
            or user.get("manual_access_granted") is True or user.get("billing_entitlement") is not None):
        raise GuestAccessError("Guest access is only available for eligible unpaid member accounts. Existing paid or complimentary access is not changed.", 409)
    current = guest_trial(user)
    action = payload.get("action")
    guard = {"id": user["id"], **{
        field: {"$exists": True, "$eq": user[field]} if field in user else {"$exists": False}
        for field in GUARD_FIELDS}}
    if action == "revoke":
        if set(payload) != {"action"}:
            raise GuestAccessError("Invalid revoke request.")
        if not current:
            raise GuestAccessError("This account has no administrator-issued guest trial to revoke.", 409)
        changes = {"status": "trial_expired", "trial_end_date": now,
                   "guest_access_revoked_at": now, "guest_access_revoked_by": admin_id,
                   "trial_upgrade_email_sent": True,
                   "active_session_id": None, "session_created_at": None, "is_online": False}
        return guard, changes, {"state": "revoked", "expires_at": iso_date(now)}
    if action != "grant":
        raise GuestAccessError("Choose grant or revoke.")
    if not current and active_membership(user, now):
        raise GuestAccessError("This account already has independent access. Existing access is preserved.", 409)
    if set(payload) == {"action", "duration_hours"}:
        hours = payload["duration_hours"]
        if type(hours) is not int or hours not in ALLOWED_HOURS:
            raise GuestAccessError("Choose 24 hours, 3 days, or 7 days.")
        end = now + timedelta(hours=hours)
    elif set(payload) == {"action", "expires_at"}:
        stamp = payload["expires_at"]
        try:
            if not isinstance(stamp, str) or len(stamp) > 48:
                raise ValueError
            parsed = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            if parsed.tzinfo is None or parsed.utcoffset() is None:
                raise ValueError
            end = parsed.astimezone(timezone.utc).replace(tzinfo=None)
        except (ValueError, TypeError, OverflowError):
            raise GuestAccessError("Enter an expiration with a time zone.") from None
    else:
        raise GuestAccessError("Choose one duration or a custom expiration.")
    end = end.replace(microsecond=end.microsecond//1000*1000)
    if not now < end <= now + timedelta(days=MAX_DAYS):
        raise GuestAccessError("Expiration must be in the future and within 30 days.")
    changes = {"status": "trial", "trial_start_date": now, "trial_end_date": end,
               "practice_event_trial": False, "trial_upgrade_email_sent": True,
               "guest_access_until": end, "guest_access_granted_at": now,
               "guest_access_granted_by": admin_id, "guest_access_revoked_at": None,
               "guest_access_revoked_by": None}
    return guard, changes, {"state": "granted", "expires_at": iso_date(end)}
