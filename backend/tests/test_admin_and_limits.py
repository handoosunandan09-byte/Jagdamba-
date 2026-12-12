"""Tests for the admin console API, activity tracking and rate limits.

Run from the backend folder:
    pip install -r requirements.txt -r requirements-dev.txt
    python -m pytest -q tests
Uses an in-memory MongoDB stand-in, and replaces Google's token check with a fake,
so no internet connection or real database is needed.
"""
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import server  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

ADMIN = "owner@example.com"
TOKENS = {
    "good": {"email": ADMIN, "email_verified": True, "name": "Owner"},
    "stranger": {"email": "someone@example.com", "email_verified": True},
    "unverified": {"email": ADMIN, "email_verified": False},
    "helper": {"email": "helper@example.com", "email_verified": True},
}


def fake_verify(token, _request, audience):
    assert audience == "test-client-id"
    if token not in TOKENS:
        raise ValueError("bad token")
    return TOKENS[token]


@pytest.fixture()
def api(monkeypatch):
    mongo = AsyncMongoMockClient()
    monkeypatch.setattr(server, "db", mongo["test"])
    monkeypatch.setattr(server, "DB_ERROR", None)
    monkeypatch.setattr(server, "ADMIN_GOOGLE_CLIENT_ID", "test-client-id")
    monkeypatch.setattr(server, "ADMIN_EMAILS", {ADMIN})
    monkeypatch.setattr(server.g_id_token, "verify_oauth2_token", fake_verify)
    monkeypatch.setattr(server, "_limiter", server.RateLimiter())
    monkeypatch.setattr(server, "_seen_at", {})
    monkeypatch.setattr(server, "_view_logged", {})
    return TestClient(server.app)  # no "with": skips the startup hook that pings a real database


def auth(t):
    return {"Authorization": f"Bearer {t}"}


def test_config_reports_setup(api, monkeypatch):
    assert api.get("/api/admin/config").json() == {"configured": True, "google_client_id": "test-client-id"}
    monkeypatch.setattr(server, "ADMIN_EMAILS", set())
    assert api.get("/api/admin/config").json()["configured"] is False
    assert api.get("/api/admin/me", headers=auth("good")).status_code == 503


@pytest.mark.parametrize("headers,code", [
    ({}, 401),
    (auth("forged"), 401),
    (auth("stranger"), 403),
    (auth("unverified"), 403),
    (auth("good"), 200),
])
def test_only_allowlisted_admin_gets_in(api, headers, code):
    for path in ("/api/admin/me", "/api/admin/users-summary", "/api/admin/payments-summary"):
        assert api.get(path, headers=headers).status_code == code, path


def test_users_summary_counts(api):
    now = datetime.now(timezone.utc)
    rows = [
        {"device_id": "a", "name": "A", "created_at": now - timedelta(hours=2), "last_seen": now - timedelta(hours=1)},
        {"device_id": "b", "name": "B", "created_at": now - timedelta(days=3), "last_seen": now - timedelta(days=3)},
        {"device_id": "c", "name": "C", "created_at": now - timedelta(days=20), "last_seen": now - timedelta(days=20)},
        {"device_id": "old", "name": "Old"},  # registered before tracking existed
    ]
    import anyio
    anyio.run(lambda: server.db.profiles.insert_many(rows))
    anyio.run(lambda: server.db.contacts.insert_many([{"device_id": "a", "id": "1"}, {"device_id": "a", "id": "2"}]))

    data = api.get("/api/admin/users-summary", headers=auth("good")).json()
    assert data["registered"] == 4
    assert data["active"] == {"day": 1, "week": 2, "month": 3}
    assert data["new"] == {"week": 2, "month": 3}
    assert data["registered_before_tracking"] == 1
    assert data["with_trusted_contacts"] == 1
    assert len(data["signups_daily"]) == 30
    assert sum(d["value"] for d in data["signups_daily"]) == 3
    # Counts only: no personal details leave the server
    assert "A" not in str(data) and "name" not in str(data)


def test_payments_summary_empty_then_filled(api):
    import anyio
    data = api.get("/api/admin/payments-summary", headers=auth("good")).json()
    assert data["billing_live"] is False
    assert data["all_time"]["net_inr"] == 0

    now = datetime.now(timezone.utc)
    anyio.run(lambda: server.db.subscriptions.insert_many([
        {"status": "active", "expiry_time": now + timedelta(days=20)},
        {"status": "grace_period", "expiry_time": now + timedelta(days=2)},
        {"status": "cancelled", "expiry_time": now + timedelta(days=5)},
        {"status": "expired", "expiry_time": now - timedelta(days=5)},
    ]))
    anyio.run(lambda: server.db.payments.insert_many([
        {"kind": "new", "amount_paise": 9900, "at": now - timedelta(days=40)},
        {"kind": "new", "amount_paise": 9900, "at": now - timedelta(days=2)},
        {"kind": "renewal", "amount_paise": 9900, "at": now - timedelta(days=1)},
        {"kind": "refund", "amount_paise": 9900, "at": now - timedelta(hours=5)},
    ]))
    data = api.get("/api/admin/payments-summary", headers=auth("good")).json()
    assert data["billing_live"] is True
    assert data["subscriptions"]["active"] == 2
    assert data["subscriptions"]["cancelling"] == 1
    assert data["subscriptions"]["expired"] == 1
    assert data["all_time"] == {"new_payments": 2, "renewals": 1, "refunds": 1,
                                "gross_inr": 297.0, "refunded_inr": 99.0, "net_inr": 198.0}
    assert data["last_30_days"]["net_inr"] == 99.0
    assert sum(d["value"] for d in data["payments_daily"]) == 2


def test_profile_tracking_fields_stay_private(api):
    import anyio
    h = {"X-Device-Id": "dev-1"}
    assert api.put("/api/profile", json={"name": "Asha Rao"}, headers=h).status_code == 200
    doc = anyio.run(lambda: server.db.profiles.find_one({"device_id": "dev-1"}))
    assert doc["created_at"] and doc["last_seen"]
    body = api.get("/api/profile", headers=h).json()
    assert "last_seen" not in body and "created_at" not in body and body["name"] == "Asha Rao"


def test_sos_rate_limit_and_contact_cap(api):
    h = {"X-Device-Id": "dev-2"}
    codes = [api.post("/api/sos", json={"reason": "sos"}, headers=h).status_code for _ in range(7)]
    assert codes == [200] * 6 + [429]
    for i in range(server.MAX_CONTACTS):
        assert api.post("/api/contacts", json={"name": f"C{i}", "phone": f"98765432{i:02d}"}, headers=h).status_code == 200
    r = api.post("/api/contacts", json={"name": "Extra", "phone": "9876500000"}, headers=h)
    assert r.status_code == 400 and "up to" in r.json()["detail"]


def test_chat_sessions_stay_bounded():
    server._chat_sessions.clear()
    for i in range(server.MAX_CHAT_SESSIONS + 50):
        server.get_chat(f"s{i}", "prompt")
    assert len(server._chat_sessions) == server.MAX_CHAT_SESSIONS
    assert "s0" not in server._chat_sessions


def test_health(api, monkeypatch):
    class FakeAdmin:
        async def command(self, _):
            return {"ok": 1}

    class FakeClient:
        admin = FakeAdmin()

    monkeypatch.setattr(server, "client", FakeClient())
    monkeypatch.setattr(server, "_health", {"at": 0.0, "ok": False})
    assert api.get("/api/health").json() == {"ok": True}


def test_region_recorded_from_area_lookup_and_counted(api, monkeypatch):
    import anyio

    async def fake_reverse(lat, lng):
        return {"state": "Karnataka", "city": "Bengaluru", "label": "Whitefield, Bengaluru"}

    monkeypatch.setattr(server, "reverse_geocode", fake_reverse)
    monkeypatch.setattr(server, "_region_at", {})
    h = {"X-Device-Id": "dev-r1"}
    api.put("/api/profile", json={"name": "Asha"}, headers=h)
    assert api.get("/api/geo/reverse?lat=12.97&lng=77.75", headers=h).status_code == 200
    doc = anyio.run(lambda: server.db.profiles.find_one({"device_id": "dev-r1"}))
    assert doc["region"] == {"state": "Karnataka", "city": "Bengaluru"}
    assert "lat" not in str(doc["region"])  # coordinates are never stored
    # Region is internal: not returned to the phone
    assert "region" not in api.get("/api/profile", headers=h).json()
    # A phone without a profile is not tracked
    api.get("/api/geo/reverse?lat=1&lng=1", headers={"X-Device-Id": "no-profile"})
    assert anyio.run(lambda: server.db.profiles.find_one({"device_id": "no-profile"})) is None

    now = datetime.now(timezone.utc)
    anyio.run(lambda: server.db.profiles.insert_many([
        {"device_id": "m1", "region": {"state": "Maharashtra", "city": "Mumbai"}, "last_seen": now},
        {"device_id": "m2", "region": {"state": "Maharashtra", "city": "Pune"}, "last_seen": now - timedelta(days=60)},
        {"device_id": "m3", "region": {"state": "Maharashtra", "city": "Mumbai"}, "last_seen": now},
        {"device_id": "x1"},
    ]))
    r = api.get("/api/admin/users-summary", headers=auth("good")).json()["regions"]
    assert r["by_state"][0] == {"state": "Maharashtra", "users": 3, "active_30d": 2}
    assert {"state": "Karnataka", "users": 1, "active_30d": 1} in r["by_state"]
    assert r["by_city"][0] == {"city": "Mumbai", "state": "Maharashtra", "users": 2, "active_30d": 2}
    assert r["unknown"] == 1


def test_super_admin_manages_team_and_access_is_per_section(api):
    me = api.get("/api/admin/me", headers=auth("good")).json()
    assert me["role"] == "super_admin" and set(me["sections"]) == {"users", "payments", "incidents", "team"}

    # A stranger isn't an admin yet
    assert api.get("/api/admin/me", headers=auth("helper")).status_code == 403

    # Validation
    bad = api.put("/api/admin/team", json={"email": "not-an-email", "sections": ["users"]}, headers=auth("good"))
    assert bad.status_code == 400
    none = api.put("/api/admin/team", json={"email": "helper@example.com", "sections": []}, headers=auth("good"))
    assert none.status_code == 400
    sup = api.put("/api/admin/team", json={"email": ADMIN, "sections": ["users"]}, headers=auth("good"))
    assert sup.status_code == 400

    # Super admin adds a Users-only admin (emails are case-insensitive)
    r = api.put("/api/admin/team", json={"email": "Helper@Example.com", "sections": ["users", "bogus"]}, headers=auth("good"))
    assert r.status_code == 200 and r.json()["sections"] == ["users"]
    h = api.get("/api/admin/me", headers=auth("helper")).json()
    assert h["role"] == "admin" and h["sections"] == ["users"]
    assert api.get("/api/admin/users-summary", headers=auth("helper")).status_code == 200
    assert api.get("/api/admin/payments-summary", headers=auth("helper")).status_code == 403
    # Admins can't see or change the team
    assert api.get("/api/admin/team", headers=auth("helper")).status_code == 403
    assert api.put("/api/admin/team", json={"email": "x@example.com", "sections": ["users"]}, headers=auth("helper")).status_code == 403
    assert api.delete(f"/api/admin/team/{ADMIN}", headers=auth("helper")).status_code == 403

    # Super admin grants Payments too
    api.put("/api/admin/team", json={"email": "helper@example.com", "sections": ["users", "payments"]}, headers=auth("good"))
    assert api.get("/api/admin/payments-summary", headers=auth("helper")).status_code == 200

    team = api.get("/api/admin/team", headers=auth("good")).json()["members"]
    assert [(m["email"], m["role"]) for m in team] == [(ADMIN, "super_admin"), ("helper@example.com", "admin")]

    # The owner can't be removed from inside the app
    assert api.delete(f"/api/admin/team/{ADMIN}", headers=auth("good")).status_code == 400
    # Removing an admin takes effect immediately
    assert api.delete("/api/admin/team/helper@example.com", headers=auth("good")).status_code == 200
    assert api.get("/api/admin/me", headers=auth("helper")).status_code == 403
    assert api.delete("/api/admin/team/helper@example.com", headers=auth("good")).status_code == 404

    import anyio
    log = anyio.run(lambda: server.db.admin_audit.find({}, {"_id": 0, "action": 1, "target": 1}).to_list(10))
    assert [a["action"] for a in log] == ["add_admin", "update_admin", "remove_admin"]


def test_live_location_sharing_and_privacy(api):
    import anyio
    owner = {"X-Device-Id": "dev-live"}
    api.put("/api/profile", json={"name": "Asha Rao"}, headers=owner)
    r = api.post("/api/sos", json={"reason": "sos"}, headers=owner).json()  # no GPS fix yet
    url = r["track_url"]
    token = url.rsplit("/t/", 1)[1]
    assert url.startswith("https://jgdmba.netlify.app/t/") and len(token) >= 16
    assert f"Live location: {url}" in r["message"]

    # Before any location arrives, the link is live but empty
    t = api.get(f"/api/track/{token}").json()
    assert t["live"] is True and t["last"] is None and t["name"] == "Asha"

    # Only the phone that raised the SOS can send its location
    loc = {"lat": 12.9716, "lng": 77.5946, "accuracy": 15, "battery": 41}
    assert api.post(f"/api/sos/{r['id']}/location", json=loc, headers={"X-Device-Id": "someone-else"}).status_code == 404
    assert api.post(f"/api/sos/{r['id']}/location", json=loc, headers=owner).json() == {"live": True}
    api.post(f"/api/sos/{r['id']}/location", json={**loc, "lat": 12.9720}, headers=owner)
    bad = api.post(f"/api/sos/{r['id']}/location", json={"lat": 999, "lng": 1}, headers=owner)
    assert bad.status_code == 422

    t = api.get(f"/api/track/{token}").json()
    assert t["live"] is True and t["last"]["lat"] == 12.9720 and t["battery"] == 41
    assert len(t["trail"]) == 2
    # The link never reveals the phone number, device or full name
    assert "dev-live" not in str(t) and "Rao" not in str(t)

    # Ending SOS stops sharing: the link shows no location at all
    assert api.post(f"/api/sos/{r['id']}/end", headers=owner).json() == {"live": False}
    t = api.get(f"/api/track/{token}").json()
    assert t["live"] is False and "last" not in t and "trail" not in t
    assert api.post(f"/api/sos/{r['id']}/location", json=loc, headers=owner).json() == {"live": False}

    # A second SOS older than 24 hours also stops sharing
    old_token = "x" * 22
    anyio.run(lambda: server.db.sos_events.insert_one({
        "id": "old", "device_id": "d", "track_token": old_token, "live": True, "first_name": "Old",
        "shared_at": datetime.now(timezone.utc) - timedelta(hours=25),
        "last_location": {"lat": 1, "lng": 1, "at": datetime.now(timezone.utc)},
    }))
    assert api.get(f"/api/track/{old_token}").json()["live"] is False

    # Unknown or malformed links
    assert api.get("/api/track/" + "y" * 22).status_code == 404
    assert api.get("/api/track/short").status_code == 404


def test_incident_workflow_permissions_and_audit(api):
    import anyio
    phone = {"X-Device-Id": "dev-inc"}
    api.put("/api/profile", json={"name": "Meera Iyer", "phone": "9876543210"}, headers=phone)
    sos = api.post("/api/sos", json={"lat": 12.97, "lng": 77.59, "reason": "sos"}, headers=phone).json()
    crash = api.post("/api/sos", json={"lat": 12.98, "lng": 77.60, "reason": "missed_checkin"}, headers=phone).json()

    # Admins without the Incidents section can't see incidents
    api.put("/api/admin/team", json={"email": "helper@example.com", "sections": ["users"]}, headers=auth("good"))
    assert api.get("/api/admin/incidents", headers=auth("helper")).status_code == 403
    assert api.get(f"/api/admin/incidents/{sos['id']}", headers=auth("helper")).status_code == 403

    lst = api.get("/api/admin/incidents?view=open", headers=auth("good")).json()
    assert lst["counts"]["unacknowledged"] == 2 and lst["counts"]["live"] == 2
    first = lst["incidents"][0]
    assert first["id"] == sos["id"] and first["priority"] == "P1" and first["name"] == "Meera Iyer"  # P1 before P2
    assert lst["incidents"][1]["priority"] == "P2"

    # Opening an incident shows contact details and is logged
    d = api.get(f"/api/admin/incidents/{sos['id']}", headers=auth("good")).json()
    assert d["phone"] == "9876543210" and d["last_location"]["lat"] == 12.97 and d["timeline"][0]["action"] == "created"

    act = lambda body: api.post(f"/api/admin/incidents/{sos['id']}/action", json=body, headers=auth("good"))
    assert act({"action": "acknowledge"}).json()["status"] == "acknowledged"
    assert act({"action": "acknowledge"}).status_code == 400               # can't acknowledge twice
    assert act({"action": "note"}).status_code == 400                       # empty note
    assert act({"action": "note", "text": "Called user, no answer"}).json()["notes"][0]["text"] == "Called user, no answer"
    assert act({"action": "assign", "assignee": "helper@example.com"}).status_code == 400  # no Incidents access
    api.put("/api/admin/team", json={"email": "helper@example.com", "sections": ["users", "incidents"]}, headers=auth("good"))
    r = act({"action": "assign", "assignee": "helper@example.com"}).json()
    assert r["status"] == "assigned" and r["assigned_to"] == "helper@example.com"
    assert act({"action": "priority", "priority": "P9"}).status_code == 400
    assert act({"action": "priority", "priority": "P0"}).json()["priority"] == "P0"
    assert act({"action": "escalate", "text": "Not reachable"}).json()["status"] == "escalated"
    assert api.get("/api/admin/incidents?view=critical", headers=auth("good")).json()["counts"]["critical"] >= 1
    assert act({"action": "resolve"}).status_code == 400                    # needs a resolution
    assert act({"action": "resolve", "text": "User reached home safely"}).json()["status"] == "resolved"
    assert act({"action": "close", "text": "Confirmed with family"}).json()["status"] == "closed"
    assert act({"action": "escalate"}).status_code == 400                   # closed: reopen first
    assert act({"action": "reopen", "text": "User called again"}).json()["status"] == "acknowledged"
    assert act({"action": "bogus"}).status_code == 400

    # The helper (now with Incidents access) can work on incidents but not see the audit log
    assert api.get(f"/api/admin/incidents/{crash['id']}", headers=auth("helper")).status_code == 200
    assert api.get("/api/admin/audit", headers=auth("helper")).status_code == 403

    # User marking themselves safe shows on the incident timeline
    api.post(f"/api/sos/{crash['id']}/end", headers=phone)
    d2 = api.get(f"/api/admin/incidents/{crash['id']}", headers=auth("good")).json()
    assert d2["user_safe"] is True and d2["timeline"][-1]["action"] == "user_safe" and d2["live"] is False

    for _ in range(3):  # the open panel refreshing doesn't add more log entries
        api.get(f"/api/admin/incidents/{sos['id']}", headers=auth("good"))
    audit = api.get("/api/admin/audit?action=data_access", headers=auth("good")).json()["entries"]
    assert sum(1 for e in audit if e["actor"] == ADMIN and e["target"] == sos["id"][:8].upper()) == 1
    who = {(e["actor"], e["target"]) for e in audit}
    assert ("helper@example.com", crash["id"][:8].upper()) in who and (ADMIN, sos["id"][:8].upper()) in who
    actions = [e["action"] for e in api.get("/api/admin/audit", headers=auth("good")).json()["entries"]]
    assert "incident_escalate" in actions and "incident_close" in actions

    ov = api.get("/api/admin/overview", headers=auth("good")).json()
    assert ov["incidents"]["sos_today"] == 2 and len(ov["incidents"]["daily_30d"]) == 30
    assert ov["users"]["registered"] >= 1 and ov["system"]["database"] is True
    # Users-only admins see no incident numbers on the overview
    api.put("/api/admin/team", json={"email": "helper@example.com", "sections": ["users"]}, headers=auth("good"))
    assert "incidents" not in api.get("/api/admin/overview", headers=auth("helper")).json()


def test_sos_source_exports_logged_and_shift_handover(api):
    phone = {"X-Device-Id": "dev-src"}
    api.put("/api/profile", json={"name": "Kavya"}, headers=phone)
    w = api.post("/api/sos", json={"lat": 19.07, "lng": 72.87, "source": "widget"}, headers=phone).json()
    odd = api.post("/api/sos", json={"lat": 19.08, "lng": 72.88, "source": "<script>"}, headers=phone).json()
    assert api.get(f"/api/admin/incidents/{w['id']}", headers=auth("good")).json()["source"] == "widget"
    assert api.get(f"/api/admin/incidents/{odd['id']}", headers=auth("good")).json()["source"] == "app"  # unknown values ignored

    # Spreadsheet downloads are recorded and show under Data Access
    api.put("/api/admin/team", json={"email": "helper@example.com", "sections": ["users"]}, headers=auth("good"))
    assert api.post("/api/admin/export-log", json={"what": "incidents:open", "rows": 2}, headers=auth("helper")).status_code == 403
    assert api.post("/api/admin/export-log", json={"what": "incidents:open", "rows": 2}, headers=auth("good")).status_code == 200
    access = api.get("/api/admin/audit?action=data_access", headers=auth("good")).json()["entries"]
    assert any(e["action"] == "export" and e["detail"]["rows"] == 2 for e in access)

    # Shift handover: incidents access only, saved with a snapshot of open cases
    assert api.get("/api/admin/handover", headers=auth("helper")).status_code == 403
    assert api.post("/api/admin/handover", json={"text": "x"}, headers=auth("good")).status_code == 422
    h = api.post("/api/admin/handover", json={"text": "Kavya: called twice, family informed. Follow up at 9."}, headers=auth("good")).json()
    assert h["open"] == 2 and h["unacknowledged"] == 2 and len(h["cases"]) == 2
    lst = api.get("/api/admin/handover", headers=auth("good")).json()
    assert lst["current"]["open"] == 2 and lst["handovers"][0]["text"].startswith("Kavya")
    assert any(e["action"] == "handover" for e in api.get("/api/admin/audit", headers=auth("good")).json()["entries"])


def test_optional_google_account_creates_profile_and_restores_on_new_phone(api, monkeypatch):
    monkeypatch.setattr(server, "USER_GOOGLE_CLIENT_ID", "test-client-id")
    TOKENS["citizen"] = {"sub": "g-123", "email": "Asha@Example.com", "email_verified": True, "name": "Asha Rao"}
    TOKENS["nosub"] = {"email": "x@example.com", "email_verified": True}
    try:
        assert api.get("/api/auth/config").json() == {"enabled": True, "google_client_id": "test-client-id"}
        old = {"X-Device-Id": "phone-old"}
        assert api.post("/api/auth/google", json={"credential": "x" * 30}, headers=old).status_code == 401  # bad token
        assert api.post("/api/auth/google", json={"credential": "nosub" + "x" * 20}, headers=old).status_code == 401

        # First phone, no profile yet: Google's name creates it (no typing needed)
        r = api.post("/api/auth/google", json={"credential": "citizen"}, headers=old)
        # TOKENS lookup is by exact token, so use a long-enough alias
        assert r.status_code == 422  # too short for the model: shows validation works
        TOKENS["citizen-token-long-enough-xx"] = TOKENS["citizen"]
        r = api.post("/api/auth/google", json={"credential": "citizen-token-long-enough-xx"}, headers=old).json()
        assert r["profile_created"] and not r["restored"] and r["account"]["email"] == "asha@example.com"
        prof = api.get("/api/profile", headers=old).json()
        assert prof["name"] == "Asha Rao" and "account_email" not in prof and "account_sub" not in prof  # private fields hidden
        api.post("/api/contacts", json={"name": "Mum", "phone": "+919800000001"}, headers=old)
        api.post("/api/contacts", json={"name": "Priya", "phone": "+919800000002"}, headers=old)

        # New phone: sign in again -> profile and contacts come back
        new = {"X-Device-Id": "phone-new"}
        r = api.post("/api/auth/google", json={"credential": "citizen-token-long-enough-xx"}, headers=new).json()
        assert r["restored"] and r["contacts_restored"] == 2
        assert api.get("/api/profile", headers=new).json()["name"] == "Asha Rao"
        assert sorted(c["name"] for c in api.get("/api/contacts", headers=new).json()) == ["Mum", "Priya"]

        # Signing out unlinks this phone only; SOS still works without an account
        assert api.post("/api/auth/signout", headers=new).status_code == 200
        assert api.post("/api/sos", json={"lat": 1, "lng": 1}, headers=new).status_code == 200
    finally:
        for k in ["citizen", "nosub", "citizen-token-long-enough-xx"]:
            TOKENS.pop(k, None)
