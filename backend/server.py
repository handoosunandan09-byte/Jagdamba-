"""Jagdamba API — live data edition.

Everything the app shows now comes from a live source:
  * User profile + trusted contacts  -> MongoDB, scoped per device (X-Device-Id header)
  * Nearby police / hospitals / ...  -> OpenStreetMap via the Overpass API
  * Area / landmark names            -> OpenStreetMap Nominatim reverse geocoding
  * Walking routes                   -> OSRM (FOSSGIS foot-routing server by default)
  * Community alerts                 -> civic reports submitted by users of the app
  * SOS delivery                     -> Twilio SMS (real messages when keys are set)
  * Assistant                        -> Google Gemini
"""
from fastapi import FastAPI, APIRouter, HTTPException, Request, Query
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import re
import math
import time
import asyncio
import logging
from pathlib import Path
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
from collections import OrderedDict
import uuid
import secrets
import json
from datetime import datetime, timezone, timedelta

import httpx

try:  # Emergent's private SDK (only available on Emergent's servers)
    from emergentintegrations.llm.chat import LlmChat, UserMessage
    HAS_EMERGENT = True
except ImportError:  # running elsewhere (Render, local, etc.)
    HAS_EMERGENT = False

    class UserMessage:  # minimal stand-in
        def __init__(self, text: str):
            self.text = text

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# ----------------- Config -----------------
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)


def _redact(msg: str) -> str:
    # Never echo credentials from a connection string into logs or responses
    return re.sub(r"//[^@/\s]+@", "//***@", str(msg))


# Database: a bad or missing MONGO_URL must not crash the server — it would never
# open its port and Render would only report a vague "port scan timeout".
mongo_url = os.environ.get('MONGO_URL', '').strip()
DB_ERROR: Optional[str] = None
client = None
db = None
try:
    if not mongo_url:
        raise RuntimeError("MONGO_URL is not set in the environment")
    client = AsyncIOMotorClient(mongo_url, serverSelectionTimeoutMS=8000)
    db = client[os.environ.get('DB_NAME', 'jagdamba')]
except Exception as e:  # invalid URI, DNS failure for mongodb+srv, etc.
    DB_ERROR = _redact(f"{type(e).__name__}: {e}")
    logger.error(f"Database setup failed: {DB_ERROR}")

EMERGENT_LLM_KEY = os.environ.get('EMERGENT_LLM_KEY', '')
GEMINI_API_KEY = os.environ.get('GEMINI_API_KEY', '')
GEMINI_MODEL = os.environ.get('GEMINI_MODEL', 'gemini-flash-latest')

TWILIO_ACCOUNT_SID = os.environ.get('TWILIO_ACCOUNT_SID', '')
TWILIO_AUTH_TOKEN = os.environ.get('TWILIO_AUTH_TOKEN', '')
TWILIO_FROM_NUMBER = os.environ.get('TWILIO_FROM_NUMBER', '')          # e.g. +15017122661
TWILIO_MESSAGING_SERVICE_SID = os.environ.get('TWILIO_MESSAGING_SERVICE_SID', '')
# Automatic WhatsApp alerts. Sandbox sender is whatsapp:+14155238886 (or just +14155238886).
TWILIO_WHATSAPP_FROM = os.environ.get('TWILIO_WHATSAPP_FROM', '').strip()
# Optional approved WhatsApp template (Twilio Content SID, HX...). Needed to message a contact
# who hasn't written to your WhatsApp number in the last 24 hours. Variables: 1=name, 2=reason, 3=location link
TWILIO_WHATSAPP_CONTENT_SID = os.environ.get('TWILIO_WHATSAPP_CONTENT_SID', '').strip()
DEFAULT_COUNTRY_CODE = os.environ.get('DEFAULT_COUNTRY_CODE', '+91')

OVERPASS_URLS = [u.strip() for u in os.environ.get(
    'OVERPASS_URLS',
    'https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter',
).split(',') if u.strip()]
NOMINATIM_URL = os.environ.get('NOMINATIM_URL', 'https://nominatim.openstreetmap.org')
OSRM_URL = os.environ.get('OSRM_URL', 'https://routing.openstreetmap.de/routed-foot')
# OSM services require an identifying User-Agent with a contact.
# Website address used in live-location links sent to trusted contacts
PUBLIC_APP_URL = os.environ.get('PUBLIC_APP_URL', 'https://jgdmba.netlify.app').rstrip('/')
OSM_USER_AGENT = os.environ.get('OSM_USER_AGENT', 'Jagdamba-Safety-App/1.0 (contact: set OSM_USER_AGENT)')

app = FastAPI(title="Jagdamba API")
api_router = APIRouter(prefix="/api")

# ----------------- Helpers -----------------
def haversine_m(a_lat, a_lng, b_lat, b_lng) -> float:
    R = 6371000.0
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dphi = math.radians(b_lat - a_lat)
    dl = math.radians(b_lng - a_lng)
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def device_id(request: Request) -> str:
    did = (request.headers.get('x-device-id') or '').strip()
    if not did or len(did) > 128:
        raise HTTPException(status_code=400, detail="Missing X-Device-Id header")
    return did


class TTLCache:
    """Tiny in-memory cache so we stay well within the free OSM services' usage policies."""

    def __init__(self, ttl_s: int, max_items: int = 2000):
        self.ttl = ttl_s
        self.max = max_items
        self._d: Dict[Any, tuple] = {}

    def get(self, key):
        v = self._d.get(key)
        if not v:
            return None
        if time.time() - v[0] > self.ttl:
            self._d.pop(key, None)
            return None
        return v[1]

    def set(self, key, value):
        if len(self._d) >= self.max:
            self._d.pop(next(iter(self._d)))
        self._d[key] = (time.time(), value)


class RateLimiter:
    """In-memory sliding-window limits (one server instance). Stops one phone or one
    attacker from flooding SOS texts, the assistant or the database."""

    def __init__(self, max_keys: int = 50000):
        self._hits: Dict[str, List[float]] = {}
        self.max_keys = max_keys

    def allow(self, key: str, limit: int, window_s: int) -> bool:
        now = time.time()
        hits = [t for t in self._hits.get(key, []) if now - t < window_s]
        if len(hits) >= limit:
            self._hits[key] = hits
            return False
        hits.append(now)
        if len(self._hits) >= self.max_keys and key not in self._hits:
            self._hits.pop(next(iter(self._hits)))
        self._hits[key] = hits
        return True


_limiter = RateLimiter()


def client_ip(request: Request) -> str:
    # Render puts the real client address first in X-Forwarded-For
    fwd = request.headers.get('x-forwarded-for') or ''
    return fwd.split(',')[0].strip() or (request.client.host if request.client else 'unknown')


def rate_limit(request: Request, name: str, per_device: tuple, per_ip: tuple):
    did = (request.headers.get('x-device-id') or '').strip()
    ok = _limiter.allow(f"{name}:ip:{client_ip(request)}", *per_ip)
    if ok and did:
        ok = _limiter.allow(f"{name}:dev:{did}", *per_device)
    if not ok:
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a moment and try again.")


MAX_CONTACTS = 10


_poi_cache = TTLCache(ttl_s=15 * 60)
_geo_cache = TTLCache(ttl_s=24 * 3600)
_nominatim_lock = asyncio.Lock()
_nominatim_last = 0.0


# ----------------- OpenStreetMap: places -----------------
POI_TYPES = {
    "police": {"label": "Police", "filters": ['["amenity"="police"]']},
    "hospital": {"label": "Hospital", "filters": ['["amenity"~"^(hospital|clinic)$"]', '["healthcare"="hospital"]']},
    "pharmacy": {"label": "Pharmacy", "filters": ['["amenity"="pharmacy"]']},
    "fire": {"label": "Fire Station", "filters": ['["amenity"="fire_station"]']},
    "support": {"label": "Support Centre", "filters": ['["amenity"="social_facility"]', '["office"="ngo"]']},
}


def _classify(tags: dict) -> Optional[str]:
    a = tags.get('amenity')
    if a == 'police':
        return 'police'
    if a in ('hospital', 'clinic') or tags.get('healthcare') == 'hospital':
        return 'hospital'
    if a == 'pharmacy':
        return 'pharmacy'
    if a == 'fire_station':
        return 'fire'
    if a == 'social_facility' or tags.get('office') == 'ngo':
        return 'support'
    return None


def _open_state(tags: dict) -> Optional[bool]:
    oh = (tags.get('opening_hours') or '').strip().lower()
    if oh in ('24/7', '24x7', 'mo-su 00:00-24:00'):
        return True
    if tags.get('emergency') == 'yes' or tags.get('amenity') in ('police', 'fire_station', 'hospital'):
        return True  # emergency services are staffed round the clock
    return None  # unknown — the UI will not claim open/closed


def _address(tags: dict) -> Optional[str]:
    parts = [tags.get('addr:housenumber'), tags.get('addr:street'), tags.get('addr:suburb') or tags.get('addr:city')]
    s = ", ".join(p for p in parts if p)
    return s or None


async def _overpass(query: str) -> dict:
    last_err = None
    async with httpx.AsyncClient(timeout=25, headers={"User-Agent": OSM_USER_AGENT}) as http:
        for url in OVERPASS_URLS:
            try:
                r = await http.post(url, data={"data": query})
                r.raise_for_status()
                return r.json()
            except Exception as e:  # try the next mirror
                last_err = e
                logger.warning(f"Overpass mirror failed ({url}): {e}")
    raise HTTPException(status_code=502, detail="Map data service is unavailable right now")


async def fetch_pois(lat: float, lng: float, radius_m: int, types: List[str]) -> List[dict]:
    types = [t for t in types if t in POI_TYPES] or list(POI_TYPES)
    key = (round(lat, 3), round(lng, 3), radius_m, tuple(sorted(types)))
    cached = _poi_cache.get(key)
    if cached is not None:
        return cached

    clauses = []
    for t in types:
        for f in POI_TYPES[t]["filters"]:
            clauses.append(f'nwr(around:{radius_m},{lat},{lng}){f};')
    query = f'[out:json][timeout:20];({"".join(clauses)});out center tags 300;'
    data = await _overpass(query)

    seen = set()
    out = []
    for el in data.get('elements', []):
        tags = el.get('tags') or {}
        kind = _classify(tags)
        if kind not in types:
            continue
        plat = el.get('lat') or (el.get('center') or {}).get('lat')
        plng = el.get('lon') or (el.get('center') or {}).get('lon')
        if plat is None or plng is None:
            continue
        name = tags.get('name:en') or tags.get('name') or tags.get('operator') or POI_TYPES[kind]['label']
        dedupe = (name.lower(), round(plat, 4), round(plng, 4))
        if dedupe in seen:
            continue
        seen.add(dedupe)
        out.append({
            "id": f"{el.get('type')}/{el.get('id')}",
            "type": kind,
            "type_label": POI_TYPES[kind]['label'],
            "name": name,
            "lat": plat,
            "lng": plng,
            "distance_m": round(haversine_m(lat, lng, plat, plng)),
            "phone": tags.get('phone') or tags.get('contact:phone') or tags.get('emergency:phone'),
            "open": _open_state(tags),
            "opening_hours": tags.get('opening_hours'),
            "address": _address(tags),
            "source": "OpenStreetMap",
        })
    out.sort(key=lambda p: p['distance_m'])
    _poi_cache.set(key, out)
    return out


def nearest_of(pois: List[dict], kind: str, lat: float, lng: float) -> Optional[dict]:
    best = None
    for p in pois:
        if p['type'] != kind:
            continue
        d = round(haversine_m(lat, lng, p['lat'], p['lng']))
        if best is None or d < best['distance_m']:
            best = {"name": p['name'], "distance_m": d, "phone": p.get('phone'), "lat": p['lat'], "lng": p['lng']}
    return best


# ----------------- OpenStreetMap: reverse geocoding -----------------
async def reverse_geocode(lat: float, lng: float) -> dict:
    global _nominatim_last
    key = (round(lat, 3), round(lng, 3))
    cached = _geo_cache.get(key)
    if cached is not None:
        return cached
    async with _nominatim_lock:  # Nominatim policy: max 1 request / second
        wait = 1.05 - (time.time() - _nominatim_last)
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            async with httpx.AsyncClient(timeout=12, headers={"User-Agent": OSM_USER_AGENT}) as http:
                r = await http.get(f"{NOMINATIM_URL}/reverse", params={
                    "lat": lat, "lon": lng, "format": "jsonv2", "zoom": 17, "addressdetails": 1,
                    "accept-language": "en",
                })
                r.raise_for_status()
                data = r.json()
        finally:
            _nominatim_last = time.time()
    a = data.get('address') or {}
    area = a.get('neighbourhood') or a.get('suburb') or a.get('quarter') or a.get('city_district') or a.get('village')
    city = a.get('city') or a.get('town') or a.get('county') or a.get('state_district')
    road = a.get('road')
    landmark = data.get('name') or road
    result = {
        "area": area,
        "city": city,
        "state": a.get('state'),
        "road": road,
        "landmark": ", ".join(p for p in [landmark, area] if p) or None,
        "label": ", ".join(p for p in [area, city] if p) or data.get('display_name'),
        "display_name": data.get('display_name'),
    }
    _geo_cache.set(key, result)
    return result


async def safe_reverse(lat, lng) -> dict:
    if lat is None or lng is None:
        return {}
    try:
        return await reverse_geocode(lat, lng)
    except Exception as e:
        logger.warning(f"Reverse geocode failed: {e}")
        return {}


# ----------------- Jagdamba AI -----------------
SAATHI_SYSTEM_PROMPT = (
    "You are Jagdamba, an AI community safety companion for people in India. "
    "Your role is to calmly guide users through unsafe, distressing, or civic situations. "
    "Always respond with warmth, empathy, and brevity (2-4 short sentences). "
    "Prioritise the user's immediate physical safety. "
    "When relevant, give concrete next steps and the correct Indian emergency numbers: "
    "Emergency 112, Police 100, Ambulance 108, Women Helpline 1091, Fire 101, Child Helpline 1098. "
    "If there is immediate danger, tell them to move to a well-lit crowded place and consider calling 112. "
    "You can suggest in-app actions: 'Start Safety Mode' for timed check-ins, 'Nearby Help' to find police/hospitals/NGOs, "
    "'Report a Civic Issue' for potholes/lights/sanitation, and the SOS button to share live location with a trusted contact. "
    "Never be preachy or judgemental. Be a reassuring, practical friend. "
    "Do not invent phone numbers other than the official helplines above, or numbers given to you in context."
)

_chat_sessions: "OrderedDict[str, Any]" = OrderedDict()
MAX_CHAT_SESSIONS = 300  # keeps memory bounded on a small (512 MB) server

OFFLINE_REPLY = (
    "I'm here with you. If you feel unsafe, move to a well-lit, crowded place right now. "
    "Call 112, Police 100, Ambulance 108 or Women Helpline 1091, and use the SOS button to alert a trusted contact."
)


class GeminiChat:
    """Direct Google Gemini chat with per-session history."""

    def __init__(self, session_id: str, system_prompt: str):
        self.session_id = session_id
        self.system_prompt = system_prompt
        self.history: list = []

    async def send_message(self, msg: "UserMessage") -> str:
        if not GEMINI_API_KEY:
            return OFFLINE_REPLY
        self.history.append({"role": "user", "parts": [{"text": msg.text}]})
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
        body = {
            "system_instruction": {"parts": [{"text": self.system_prompt}]},
            "contents": self.history[-20:],
        }
        async with httpx.AsyncClient(timeout=30) as http:
            r = await http.post(url, params={"key": GEMINI_API_KEY}, json=body)
            r.raise_for_status()
            data = r.json()
        reply = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()
        self.history.append({"role": "model", "parts": [{"text": reply}]})
        self.history = self.history[-20:]
        return reply or OFFLINE_REPLY


def get_chat(session_id: str, system_prompt: str):
    if session_id in _chat_sessions:
        _chat_sessions.move_to_end(session_id)
    else:
        while len(_chat_sessions) >= MAX_CHAT_SESSIONS:
            _chat_sessions.popitem(last=False)  # forget the least recently used chat
        if HAS_EMERGENT and EMERGENT_LLM_KEY:
            _chat_sessions[session_id] = LlmChat(
                api_key=EMERGENT_LLM_KEY,
                session_id=session_id,
                system_message=system_prompt,
            ).with_model("gemini", "gemini-3.8-flash")
        else:
            _chat_sessions[session_id] = GeminiChat(session_id, system_prompt)
    return _chat_sessions[session_id]


# ----------------- Twilio SMS -----------------
def to_e164(phone: str) -> Optional[str]:
    digits = re.sub(r"[^\d+]", "", phone or "")
    if not digits:
        return None
    if digits.startswith('+'):
        return digits
    if digits.startswith('00'):
        return '+' + digits[2:]
    digits = digits.lstrip('0')
    return f"{DEFAULT_COUNTRY_CODE}{digits}"


def _twilio_creds() -> bool:
    return bool(TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN)


def sms_configured() -> bool:
    return _twilio_creds() and bool(TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID)


def whatsapp_configured() -> bool:
    return _twilio_creds() and bool(TWILIO_WHATSAPP_FROM)


def twilio_configured() -> bool:
    return sms_configured() or whatsapp_configured()


TWILIO_MESSAGES_URL = "https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json"

# Twilio error codes worth explaining in plain words
TWILIO_HINTS = {
    63016: "WhatsApp only allows this message within 24 hours of the contact messaging your Twilio WhatsApp number. "
           "Ask them to send the sandbox join message again, or set up an approved template.",
    63015: "This contact hasn't joined your Twilio WhatsApp sandbox yet. They need to send the join code first.",
    63003: "This number isn't on WhatsApp.",
    21608: "Twilio trial accounts can only send to verified numbers.",
    21211: "The phone number is invalid.",
}


def _twilio_error(payload: dict, fallback: str) -> str:
    code = payload.get('code') or payload.get('error_code')
    try:
        code = int(code) if code is not None else None
    except (TypeError, ValueError):
        code = None
    return TWILIO_HINTS.get(code) or payload.get('message') or payload.get('error_message') or fallback


async def _twilio_post(http: httpx.AsyncClient, data: dict) -> Dict[str, Any]:
    try:
        r = await http.post(TWILIO_MESSAGES_URL.format(sid=TWILIO_ACCOUNT_SID), data=data,
                            auth=(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN))
        payload = r.json() if r.content else {}
        if r.status_code >= 400:
            return {"status": "failed", "error": _twilio_error(payload, f"HTTP {r.status_code}")}
        return {"status": "sent", "sid": payload.get('sid')}
    except Exception as e:
        return {"status": "failed", "error": str(e)}


async def send_sms(http: httpx.AsyncClient, to: str, body: str) -> Dict[str, Any]:
    number = to_e164(to)
    if not number:
        return {"status": "failed", "error": "Invalid phone number"}
    data = {"To": number, "Body": body}
    if TWILIO_MESSAGING_SERVICE_SID:
        data["MessagingServiceSid"] = TWILIO_MESSAGING_SERVICE_SID
    else:
        data["From"] = TWILIO_FROM_NUMBER
    return await _twilio_post(http, data)


async def send_whatsapp(http: httpx.AsyncClient, to: str, body: str, variables: Dict[str, str]) -> Dict[str, Any]:
    number = to_e164(to)
    if not number:
        return {"status": "failed", "error": "Invalid phone number"}
    sender = TWILIO_WHATSAPP_FROM if TWILIO_WHATSAPP_FROM.startswith("whatsapp:") else f"whatsapp:{TWILIO_WHATSAPP_FROM}"
    data = {"To": f"whatsapp:{number}", "From": sender}
    if TWILIO_WHATSAPP_CONTENT_SID:
        data["ContentSid"] = TWILIO_WHATSAPP_CONTENT_SID
        data["ContentVariables"] = json.dumps(variables)
    else:
        data["Body"] = body
    return await _twilio_post(http, data)


async def confirm_delivery(http: httpx.AsyncClient, result: Dict[str, Any]) -> Dict[str, Any]:
    """WhatsApp failures (e.g. outside the 24h window) arrive a moment after Twilio accepts
    the message, so look the message up once to report the real outcome."""
    if result.get("status") != "sent" or not result.get("sid"):
        return result
    try:
        r = await http.get(
            f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_ACCOUNT_SID}/Messages/{result['sid']}.json",
            auth=(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN),
        )
        payload = r.json() if r.content else {}
        if payload.get("status") in ("failed", "undelivered"):
            return {"status": "failed", "sid": result["sid"], "error": _twilio_error(payload, "Message was not delivered")}
    except Exception:
        pass
    return result


# ----------------- Models -----------------
class ProfileIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    phone: Optional[str] = Field(default=None, max_length=32)


class Profile(ProfileIn):
    device_id: str
    initials: str
    updated_at: datetime


class ChatRequest(BaseModel):
    session_id: str
    message: str
    lat: Optional[float] = None
    lng: Optional[float] = None


class ChatResponse(BaseModel):
    reply: str
    session_id: str


ISSUE_LEVEL = {"safety": "high", "streetlight": "high", "water": "medium", "pothole": "medium", "garbage": "low", "other": "low"}
ISSUE_TITLE = {
    "streetlight": "Broken street light", "pothole": "Pothole / road damage", "garbage": "Garbage / sanitation",
    "safety": "Safety concern", "water": "Water / drainage", "other": "Civic issue",
}


class ReportCreate(BaseModel):
    category: str
    description: str = Field(min_length=1, max_length=2000)
    location: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None


class Report(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    ticket: str
    category: str
    description: str
    location: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    status: str = "Submitted"
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class ContactCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    phone: str = Field(min_length=5, max_length=32)
    relation: Optional[str] = None


class Contact(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    name: str
    phone: str
    relation: Optional[str] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class SosCreate(BaseModel):
    lat: Optional[float] = None
    lng: Optional[float] = None
    accuracy: Optional[float] = None
    channel: Optional[str] = "sms"
    battery: Optional[int] = None
    network: Optional[str] = None
    landmark: Optional[str] = None
    evidence_id: Optional[str] = None
    reason: Optional[str] = None  # sos | crash | missed_checkin
    source: Optional[str] = None  # app | notification | orb | widget (where the SOS was pressed)


class SosRecipient(BaseModel):
    name: str
    phone: str
    status: str = "sent"  # sent (on at least one channel) | failed | not_sent
    error: Optional[str] = None
    channels: Dict[str, str] = {}  # e.g. {"whatsapp": "sent", "sms": "failed"}


class SosResponse(BaseModel):
    id: str
    maps_link: str
    message: str
    channel: str
    delivery: str  # twilio | not_configured
    recipients: List[SosRecipient]
    shared_at: datetime
    nearest_police: Optional[dict] = None
    battery: Optional[int] = None
    network: Optional[str] = None
    landmark: Optional[str] = None
    track_url: Optional[str] = None  # private live-location link for trusted contacts


def _initials(name: str) -> str:
    parts = [p for p in re.split(r"\s+", name.strip()) if p]
    return ("".join(p[0] for p in parts[:2]) or "?").upper()


async def get_profile_doc(did: str) -> Optional[dict]:
    # Internal fields stay on the server
    return await db.profiles.find_one({"device_id": did}, {"_id": 0, "last_seen": 0, "created_at": 0, "region": 0, "region_at": 0,
                                                          "account_sub": 0, "account_email": 0})


# ----------------- Routes: core -----------------
@api_router.get("/")
async def root():
    return {
        "message": "Jagdamba API running",
        "database": "ok" if DB_ERROR is None else "error",
        "integrations": {
            "gemini": bool(GEMINI_API_KEY or (HAS_EMERGENT and EMERGENT_LLM_KEY)),
            "twilio_sms": sms_configured(),
            "twilio_whatsapp": whatsapp_configured(),
            "openstreetmap": True,
        },
    }


_health = {"at": 0.0, "ok": False}


@api_router.get("/health")
async def health():
    """Used by Render (and an uptime monitor) to check the server and database are working."""
    if time.time() - _health["at"] > 30:
        ok = False
        if db is not None and DB_ERROR is None:
            try:
                await asyncio.wait_for(client.admin.command("ping"), timeout=5)
                ok = True
            except Exception as e:
                logger.error(f"Health check: database ping failed: {e}")
        _health.update(at=time.time(), ok=ok)
    if not _health["ok"]:
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=503, content={"ok": False})
    return {"ok": True}


@api_router.get("/config")
async def config():
    return {"twilio_sms": sms_configured(), "twilio_whatsapp": whatsapp_configured(), "gemini": bool(GEMINI_API_KEY or (HAS_EMERGENT and EMERGENT_LLM_KEY))}


# ----------------- Routes: profile -----------------
@api_router.get("/profile")
async def get_profile(request: Request):
    doc = await get_profile_doc(device_id(request))
    if not doc:
        raise HTTPException(status_code=404, detail="Profile not set up")
    return doc


@api_router.put("/profile", response_model=Profile)
async def put_profile(payload: ProfileIn, request: Request):
    did = device_id(request)
    rate_limit(request, "profile", per_device=(20, 3600), per_ip=(60, 3600))
    now = datetime.now(timezone.utc)
    doc = {
        "device_id": did,
        "name": payload.name.strip(),
        "phone": (payload.phone or "").strip() or None,
        "initials": _initials(payload.name),
        "updated_at": now,
    }
    # created_at / last_seen feed the admin console's registration and activity counts
    await db.profiles.update_one(
        {"device_id": did},
        {"$set": {**doc, "last_seen": now}, "$setOnInsert": {"created_at": now}},
        upsert=True,
    )
    return Profile(**doc)


# ----------------- Routes: location / places -----------------
@api_router.get("/geo/reverse")
async def geo_reverse(lat: float, lng: float, request: Request):
    try:
        place = await reverse_geocode(lat, lng)
    except Exception as e:
        logger.warning(f"Geocoding failed: {e}")
        raise HTTPException(status_code=502, detail="Location names are unavailable right now")
    await note_region(request, place)
    return place


# Region for the admin console's "users by region" view. Only the state and city
# are kept (never coordinates), refreshed at most every 6 hours per phone.
_region_at: Dict[str, float] = {}
REGION_EVERY_S = 6 * 3600


async def note_region(request: Request, place: dict):
    try:
        did = (request.headers.get('x-device-id') or '').strip()
        state, city = place.get('state'), place.get('city')
        if not did or len(did) > 128 or db is None or not (state or city):
            return
        now = time.time()
        if now - _region_at.get(did, 0) < REGION_EVERY_S:
            return
        if len(_region_at) > 50000:
            _region_at.clear()
        _region_at[did] = now
        await db.profiles.update_one(
            {"device_id": did},
            {"$set": {"region": {"state": state, "city": city}, "region_at": datetime.now(timezone.utc)}},
        )
    except Exception as e:  # never break the app over a statistic
        logger.warning(f"Region update skipped: {e}")


@api_router.get("/nearby")
async def nearby(
    lat: float, lng: float,
    radius: int = Query(3000, ge=200, le=15000),
    types: str = "police,hospital,pharmacy,fire,support",
    limit: int = Query(40, ge=1, le=200),
):
    wanted = [t.strip() for t in types.split(',') if t.strip()]
    places = await fetch_pois(lat, lng, radius, wanted)
    if len(places) < 3 and radius < 8000:  # sparse area — widen the search once
        places = await fetch_pois(lat, lng, 8000, wanted)
    return {"places": places[:limit], "source": "OpenStreetMap contributors", "radius_m": radius}


# ----------------- Routes: chat -----------------
@api_router.post("/chat", response_model=ChatResponse)
async def chat(req: ChatRequest, request: Request):
    if not req.message.strip():
        raise HTTPException(status_code=400, detail="Message cannot be empty")
    if len(req.message) > 2000 or len(req.session_id) > 100:
        raise HTTPException(status_code=400, detail="Message is too long")
    rate_limit(request, "chat", per_device=(30, 600), per_ip=(60, 600))
    try:
        did = request.headers.get('x-device-id')
        profile = await get_profile_doc(did) if did else None
        context_bits = []
        if profile:
            context_bits.append(f"The user's name is {profile['name']}.")
        if req.lat is not None and req.lng is not None:
            place = await safe_reverse(req.lat, req.lng)
            if place.get('label'):
                context_bits.append(f"The user is currently near {place['label']}.")
        prompt = SAATHI_SYSTEM_PROMPT + (" " + " ".join(context_bits) if context_bits else "")
        chat_instance = get_chat(req.session_id, prompt)
        reply = await chat_instance.send_message(UserMessage(text=req.message))
        await db.chat_messages.insert_one({
            "session_id": req.session_id,
            "device_id": did,
            "user": req.message,
            "assistant": reply,
            "created_at": datetime.now(timezone.utc),
        })
        return ChatResponse(reply=reply, session_id=req.session_id)
    except Exception as e:
        logger.exception("Chat error")
        raise HTTPException(status_code=503, detail="Jagdamba is unavailable right now. If you are in danger, call 112.")


# ----------------- Routes: reports + community alerts -----------------
@api_router.post("/reports", response_model=Report)
async def create_report(payload: ReportCreate, request: Request):
    rate_limit(request, "report", per_device=(10, 3600), per_ip=(30, 3600))
    location = payload.location
    if not location and payload.lat is not None:
        location = (await safe_reverse(payload.lat, payload.lng)).get('label')
    data = payload.dict()
    data['location'] = location
    report = Report(ticket=str(uuid.uuid4().int)[:6], **data)
    doc = report.dict()
    doc['device_id'] = request.headers.get('x-device-id')
    await db.reports.insert_one(doc)
    return report


@api_router.get("/reports", response_model=List[Report])
async def list_reports(request: Request):
    did = device_id(request)
    rows = await db.reports.find({"device_id": did}, {"_id": 0}).sort("created_at", -1).to_list(100)
    return [Report(**r) for r in rows]


async def recent_reports_near(lat: float, lng: float, radius_m: float, days: int) -> List[dict]:
    since = datetime.now(timezone.utc) - timedelta(days=days)
    # Rough bounding box first, exact distance after
    dlat = radius_m / 111_320
    dlng = radius_m / (111_320 * max(math.cos(math.radians(lat)), 0.01))
    rows = await db.reports.find({
        "created_at": {"$gte": since},
        "lat": {"$gte": lat - dlat, "$lte": lat + dlat},
        "lng": {"$gte": lng - dlng, "$lte": lng + dlng},
    }, {"_id": 0}).sort("created_at", -1).to_list(500)
    out = []
    for r in rows:
        d = haversine_m(lat, lng, r['lat'], r['lng'])
        if d <= radius_m:
            r['distance_m'] = round(d)
            out.append(r)
    return out


@api_router.get("/alerts")
async def alerts(lat: float, lng: float, radius: int = Query(5000, ge=200, le=50000), days: int = Query(14, ge=1, le=90)):
    rows = await recent_reports_near(lat, lng, radius, days)
    items = []
    for r in rows:
        created = r['created_at']
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        items.append({
            "id": r['id'],
            "level": ISSUE_LEVEL.get(r['category'], 'low'),
            "category": r['category'],
            "title": ISSUE_TITLE.get(r['category'], 'Civic issue'),
            "desc": r['description'],
            "area": r.get('location') or f"{r['lat']:.4f}, {r['lng']:.4f}",
            "lat": r['lat'],
            "lng": r['lng'],
            "distance_m": r['distance_m'],
            "status": r.get('status', 'Submitted'),
            "created_at": created.isoformat(),
        })
    return {"alerts": items, "radius_m": radius, "days": days}


# ----------------- Routes: contacts (per device) -----------------
@api_router.get("/contacts", response_model=List[Contact])
async def list_contacts(request: Request):
    rows = await db.contacts.find({"device_id": device_id(request)}, {"_id": 0}).sort("created_at", 1).to_list(100)
    return [Contact(**r) for r in rows]


@api_router.post("/contacts", response_model=Contact)
async def create_contact(payload: ContactCreate, request: Request):
    did = device_id(request)
    rate_limit(request, "contact", per_device=(20, 3600), per_ip=(60, 3600))
    if await db.contacts.count_documents({"device_id": did}) >= MAX_CONTACTS:
        raise HTTPException(status_code=400, detail=f"You can save up to {MAX_CONTACTS} trusted contacts")
    contact = Contact(**payload.dict())
    doc = contact.dict()
    doc['device_id'] = did
    await db.contacts.insert_one(doc)
    return contact


@api_router.delete("/contacts/{contact_id}")
async def delete_contact(contact_id: str, request: Request):
    res = await db.contacts.delete_one({"id": contact_id, "device_id": device_id(request)})
    if res.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Contact not found")
    return {"deleted": True, "id": contact_id}


# ----------------- Routes: SOS -----------------
@api_router.post("/sos", response_model=SosResponse)
async def create_sos(payload: SosCreate, request: Request):
    did = device_id(request)
    # Generous for real emergencies; if hit, the app falls back to the phone's own SMS app
    rate_limit(request, "sos", per_device=(6, 600), per_ip=(30, 600))
    sos_id = str(uuid.uuid4())
    has_fix = payload.lat is not None and payload.lng is not None
    maps_link = f"https://www.google.com/maps?q={payload.lat},{payload.lng}" if has_fix else None

    profile = await get_profile_doc(did)
    name = profile['name'] if profile else "A Jagdamba user"
    rows = await db.contacts.find({"device_id": did}, {"_id": 0}).sort("created_at", 1).to_list(100)
    contacts = [Contact(**r) for r in rows]

    place = await safe_reverse(payload.lat, payload.lng) if has_fix else {}
    landmark = payload.landmark or place.get('landmark') or place.get('label')

    nearest_police = None
    if has_fix:
        try:
            pois = await fetch_pois(payload.lat, payload.lng, 5000, ["police"])
            nearest_police = nearest_of(pois, "police", payload.lat, payload.lng)
        except Exception as e:
            logger.warning(f"Nearest police lookup failed: {e}")

    reason = {
        "crash": "a possible crash or hard fall was detected",
        "missed_checkin": "they missed a safety check-in",
    }.get(payload.reason or "", "they pressed SOS")
    track_token = secrets.token_urlsafe(16)
    track_url = f"{PUBLIC_APP_URL}/t/{track_token}"
    lines = [f"SOS from {name} via Jagdamba: {reason} and they may need help now."]
    lines.append(f"Live location: {track_url}")
    if maps_link:
        lines.append(f"Location when SOS started: {maps_link}")
    if landmark:
        lines.append(f"Near: {landmark}")
    if payload.battery is not None:
        lines.append(f"Battery: {payload.battery}%")
    lines.append("Please call them right away. If you can't reach them, call 112.")
    message = "\n".join(lines)

    # Record the SOS before sending anything, so it is never lost if messaging is slow or fails
    now = datetime.now(timezone.utc)
    first_point = ({"lat": payload.lat, "lng": payload.lng, "accuracy": payload.accuracy, "at": now}
                   if has_fix else None)
    await db.sos_events.insert_one({
        "id": sos_id, "device_id": did, "lat": payload.lat, "lng": payload.lng, "accuracy": payload.accuracy,
        "maps_link": maps_link, "message": message, "battery": payload.battery, "network": payload.network,
        "landmark": landmark, "evidence_id": payload.evidence_id, "reason": payload.reason,
        "source": payload.source if payload.source in SOS_SOURCES else "app",
        "nearest_police": nearest_police, "shared_at": now, "delivery": "pending", "recipients": [],
        # Live location sharing
        "track_token": track_token, "live": True, "first_name": (name.split() or ["Someone"])[0],
        # Command centre incident fields
        "status": "new", "priority": PRIORITY_BY_REASON.get(payload.reason or "sos", "P1"),
        "notes": [], "timeline": [{"at": now, "by": "system", "action": "created",
                                   "text": f"SOS raised ({payload.reason or 'sos'})"}],
        "last_location": first_point, "trail": [first_point] if first_point else [],
    })

    delivery = "twilio" if twilio_configured() else "not_configured"
    recipients: List[SosRecipient] = []
    if delivery == "twilio" and contacts:
        variables = {"1": name, "2": reason, "3": track_url}
        async with httpx.AsyncClient(timeout=15) as http:
            async def deliver(c: Contact):
                channels: Dict[str, Dict[str, Any]] = {}
                jobs = []
                if whatsapp_configured():
                    jobs.append(("whatsapp", send_whatsapp(http, c.phone, message, variables)))
                if sms_configured():
                    jobs.append(("sms", send_sms(http, c.phone, message)))
                results = await asyncio.gather(*[j for _, j in jobs])
                for (ch, _), res in zip(jobs, results):
                    channels[ch] = res
                if "whatsapp" in channels:
                    await asyncio.sleep(2.5)
                    channels["whatsapp"] = await confirm_delivery(http, channels["whatsapp"])
                ok = any(r["status"] == "sent" for r in channels.values())
                errors = "; ".join(f"{ch}: {r['error']}" for ch, r in channels.items() if r.get("error"))
                return SosRecipient(
                    name=c.name, phone=c.phone, status="sent" if ok else "failed",
                    error=errors or None, channels={ch: r["status"] for ch, r in channels.items()},
                )
            recipients = list(await asyncio.gather(*[deliver(c) for c in contacts]))
    else:
        recipients = [SosRecipient(name=c.name, phone=c.phone, status="not_sent") for c in contacts]

    channel = "whatsapp" if whatsapp_configured() else "sms"
    await db.sos_events.update_one({"id": sos_id}, {"$set": {
        "channel": channel, "delivery": delivery, "recipients": [r.dict() for r in recipients],
    }})
    sent = sum(1 for r in recipients if r.status == 'sent')
    logger.info(f"SOS {sos_id}: delivery={delivery}, sent {sent}/{len(recipients)}")
    return SosResponse(
        id=sos_id, maps_link=maps_link or "https://www.google.com/maps", message=message, channel=channel,
        delivery=delivery, recipients=recipients, shared_at=now, nearest_police=nearest_police,
        battery=payload.battery, network=payload.network, landmark=landmark, track_url=track_url,
    )


# ----------------- Routes: live location during SOS -----------------
# The phone sends its position every few seconds while SOS is active. Trusted contacts open a
# private link (/t/<token>) that shows it. Sharing stops when the user cancels SOS, or after
# TRACK_MAX_HOURS. After that the link shows no location at all.
TRACK_MAX_HOURS = 24
SOS_SOURCES = {"app", "notification", "orb", "widget"}
PRIORITY_BY_REASON = {"sos": "P1", "crash": "P1", "missed_checkin": "P2"}
TRAIL_POINTS = 120


class LocationUpdate(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    accuracy: Optional[float] = Field(default=None, ge=0, le=100000)
    battery: Optional[int] = Field(default=None, ge=0, le=100)


def _aware(d):
    return None if d is None else (d if d.tzinfo else d.replace(tzinfo=timezone.utc))


def _sharing_open(ev: dict) -> bool:
    started = _aware(ev.get("shared_at"))
    return bool(ev.get("live")) and started is not None and \
        datetime.now(timezone.utc) - started < timedelta(hours=TRACK_MAX_HOURS)


async def _own_sos(sos_id: str, request: Request) -> dict:
    did = device_id(request)
    ev = await db.sos_events.find_one({"id": sos_id, "device_id": did}, {"_id": 0, "id": 1, "live": 1, "shared_at": 1})
    if not ev:
        raise HTTPException(status_code=404, detail="SOS not found")
    return ev


@api_router.post("/sos/{sos_id}/location")
async def sos_location(sos_id: str, payload: LocationUpdate, request: Request):
    rate_limit(request, "sos-loc", per_device=(40, 300), per_ip=(200, 300))
    ev = await _own_sos(sos_id, request)
    if not _sharing_open(ev):
        return {"live": False}
    point = {"lat": payload.lat, "lng": payload.lng, "accuracy": payload.accuracy, "at": datetime.now(timezone.utc)}
    update: Dict[str, Any] = {"$set": {"last_location": point},
                              "$push": {"trail": {"$each": [point], "$slice": -TRAIL_POINTS}}}
    if payload.battery is not None:
        update["$set"]["battery"] = payload.battery
    await db.sos_events.update_one({"id": sos_id}, update)
    return {"live": True}


@api_router.post("/sos/{sos_id}/end")
async def sos_end(sos_id: str, request: Request):
    await _own_sos(sos_id, request)
    now = datetime.now(timezone.utc)
    await db.sos_events.update_one({"id": sos_id}, {
        "$set": {"live": False, "ended_at": now, "user_safe_at": now},
        "$push": {"timeline": {"at": now, "by": "user", "action": "user_safe",
                               "text": "User marked themselves safe; live location sharing stopped"}},
    })
    return {"live": False}


def _iso(d):
    d = _aware(d)
    return d.isoformat() if d else None


@api_router.get("/track/{token}")
async def track(token: str, request: Request):
    rate_limit(request, "track", per_device=(120, 600), per_ip=(120, 600))
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", token or ""):
        raise HTTPException(status_code=404, detail="This link is not valid")
    ev = await db.sos_events.find_one({"track_token": token}, {"_id": 0})
    if not ev:
        raise HTTPException(status_code=404, detail="This link is not valid")
    base = {"name": ev.get("first_name") or "Someone", "started_at": _iso(ev.get("shared_at"))}
    if not _sharing_open(ev):
        # Privacy: once sharing ends, the link reveals no location at all
        return {**base, "live": False, "ended_at": _iso(ev.get("ended_at"))}
    last = ev.get("last_location")
    return {
        **base, "live": True, "battery": ev.get("battery"),
        "last": ({**last, "at": _iso(last.get("at"))} if last else None),
        "trail": [{"lat": pt["lat"], "lng": pt["lng"]} for pt in (ev.get("trail") or []) if pt][-60:],
        "landmark": ev.get("landmark"),
    }


# ----------------- Routes: spatial intelligence -----------------
@api_router.get("/spatial/building-summary")
async def building_summary(lat: float, lng: float, user_lat: Optional[float] = None, user_lng: Optional[float] = None):
    pois_task = fetch_pois(lat, lng, 3000, ["police", "hospital", "pharmacy"])
    building_q = (
        f'[out:json][timeout:15];(way(around:25,{lat},{lng})["building"];'
        f'relation(around:25,{lat},{lng})["building"];);out tags center 5;'
    )
    building_task = _overpass(building_q)
    pois, bdata, place, incidents = await asyncio.gather(
        pois_task, building_task, safe_reverse(lat, lng), recent_reports_near(lat, lng, 300, 30),
        return_exceptions=True,
    )
    pois = pois if isinstance(pois, list) else []
    incidents = incidents if isinstance(incidents, list) else []
    place = place if isinstance(place, dict) else {}

    building = None
    if isinstance(bdata, dict):
        els = [e for e in (bdata.get('elements') or []) if (e.get('tags') or {}).get('building')]
        if els:
            def dist(el):
                c = el.get('center') or {}
                return haversine_m(lat, lng, c.get('lat', lat), c.get('lon', lng))
            building = (min(els, key=dist).get('tags') or {})

    levels = None
    height = None
    btype = None
    bname = None
    if building is not None:
        try:
            levels = int(float(building.get('building:levels'))) if building.get('building:levels') else None
        except ValueError:
            levels = None
        try:
            height = float(re.sub(r"[^\d.]", "", building['height'])) if building.get('height') else None
        except ValueError:
            height = None
        if height is None and levels:
            height = round(levels * 3.2, 1)
        btype = building.get('building')
        btype = None if btype in (None, 'yes') else btype.replace('_', ' ').title()
        bname = building.get('name')

    dist_user = round(haversine_m(user_lat, user_lng, lat, lng)) if user_lat is not None and user_lng is not None else None
    if any(i['category'] in ('safety', 'streetlight') for i in incidents):
        zone = "Caution"
    elif incidents:
        zone = "Reported Issues"
    else:
        zone = "No Reports"

    return {
        "name": bname or place.get('landmark') or "Selected location",
        "building_type": btype,
        "levels": levels,
        "height_m": height,
        "ward": place.get('area') or place.get('city'),
        "address": place.get('display_name') or f"{lat:.5f}, {lng:.5f}",
        "distance_from_user_m": dist_user,
        "zone_status": zone,
        "incident_count": len(incidents),
        "nearest": {
            "hospital": nearest_of(pois, "hospital", lat, lng),
            "police": nearest_of(pois, "police", lat, lng),
            "pharmacy": nearest_of(pois, "pharmacy", lat, lng),
        },
        "source": "OpenStreetMap contributors",
    }


@api_router.get("/routes")
async def safe_routes(from_lat: float, from_lng: float, to_lat: float, to_lng: float):
    if haversine_m(from_lat, from_lng, to_lat, to_lng) > 25000:
        raise HTTPException(status_code=400, detail="Destination is too far for a walking route (max 25 km)")
    url = f"{OSRM_URL}/route/v1/driving/{from_lng},{from_lat};{to_lng},{to_lat}"
    try:
        async with httpx.AsyncClient(timeout=20, headers={"User-Agent": OSM_USER_AGENT}) as http:
            r = await http.get(url, params={"alternatives": "true", "overview": "full", "geometries": "geojson"})
            r.raise_for_status()
            data = r.json()
    except Exception as e:
        logger.warning(f"Routing failed: {e}")
        raise HTTPException(status_code=502, detail="Routing service is unavailable right now")
    routes = data.get('routes') or []
    if not routes:
        raise HTTPException(status_code=404, detail="No walking route found")

    mid_lat, mid_lng = (from_lat + to_lat) / 2, (from_lng + to_lng) / 2
    span = haversine_m(from_lat, from_lng, to_lat, to_lng) / 2 + 600
    try:
        pois = await fetch_pois(mid_lat, mid_lng, int(min(span, 15000)), ["police", "hospital"])
    except Exception:
        pois = []
    incidents = await recent_reports_near(mid_lat, mid_lng, span, 30)

    def near_path(pts, lat, lng, within=200):
        return any(haversine_m(lat, lng, p[1], p[0]) <= within for p in pts)

    scored = []
    for i, rt in enumerate(routes):
        coords = rt['geometry']['coordinates']  # [lng, lat]
        sample = coords[::max(1, len(coords) // 150)]
        safe_nodes = [p for p in pois if near_path(sample, p['lat'], p['lng'])]
        bad = [x for x in incidents if near_path(sample, x['lat'], x['lng'], 150)]
        score = len(safe_nodes) * 2 - len(bad) * 3
        scored.append({
            "id": chr(65 + i),
            "distance_km": round(rt['distance'] / 1000, 2),
            "eta_min": max(1, round(rt['duration'] / 60)),
            "path": [{"lat": c[1], "lng": c[0]} for c in coords],
            "safe_points": len(safe_nodes),
            "police_on_route": sum(1 for p in safe_nodes if p['type'] == 'police'),
            "reported_issues": len(bad),
            "score": score,
        })
    fastest = min(scored, key=lambda s: s['eta_min'])
    safest = max(scored, key=lambda s: (s['score'], -s['eta_min']))
    for s in scored:
        tags = []
        if s is safest:
            tags.append("Safest")
        if s is fastest:
            tags.append("Fastest")
        s['name'] = " · ".join(tags) or f"Alternative {s['id']}"
        s['color'] = "#059669" if s is safest else "#64748B"
    scored.sort(key=lambda s: (s is not safest, s['eta_min']))
    return {"routes": scored, "source": "OSRM / OpenStreetMap contributors"}


# ----------------- Admin console API -----------------
# Only Google accounts listed in ADMIN_EMAILS can use these routes. The console only
# ever receives counts and totals, never users' names, phone numbers, contacts or locations.
try:
    from google.oauth2 import id_token as g_id_token
    from google.auth.transport import requests as g_requests
    _g_request = g_requests.Request()
    HAS_GOOGLE_AUTH = True
except ImportError:  # dependency missing: admin routes report "not configured"
    HAS_GOOGLE_AUTH = False

ADMIN_GOOGLE_CLIENT_ID = os.environ.get('ADMIN_GOOGLE_CLIENT_ID', '').strip()
# Super admins come from the server settings (Render), so nobody can remove the owner from inside
# the app. Super admins see everything and manage the team; other admins live in the database.
ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get('ADMIN_EMAILS', '').split(',') if e.strip()}
DATA_SECTIONS = ["users", "payments", "incidents"]
MAX_ADMINS = 50
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[a-z]{2,}$", re.I)


def admin_configured() -> bool:
    return HAS_GOOGLE_AUTH and bool(ADMIN_GOOGLE_CLIENT_ID) and bool(ADMIN_EMAILS)


async def require_admin(request: Request, section: Optional[str] = None) -> dict:
    """Checks the Google sign-in and the person's role. `section` is "users", "payments" or "team"."""
    if not admin_configured():
        raise HTTPException(status_code=503, detail="Admin console is not set up on the server yet")
    auth = request.headers.get('authorization') or ''
    token = auth[7:].strip() if auth.lower().startswith('bearer ') else ''
    if not token:
        raise HTTPException(status_code=401, detail="Please sign in")
    try:
        info = await asyncio.to_thread(g_id_token.verify_oauth2_token, token, _g_request, ADMIN_GOOGLE_CLIENT_ID)
    except Exception:
        # Slow down anyone guessing tokens
        rate_limit(request, "admin-badtoken", per_device=(30, 600), per_ip=(30, 600))
        raise HTTPException(status_code=401, detail="Your sign-in has expired. Please sign in again.")
    email = (info.get('email') or '').lower()
    if not info.get('email_verified'):
        raise HTTPException(status_code=403, detail="This Google account is not allowed to use the admin console")

    if email in ADMIN_EMAILS:
        me = {"email": email, "name": info.get('name'), "role": "super_admin", "sections": DATA_SECTIONS + ["team"]}
    else:
        row = await db.admin_users.find_one({"email": email}, {"_id": 0})
        if not row:
            logger.warning("Admin access refused for a non-allowlisted account")
            raise HTTPException(status_code=403, detail="This Google account is not allowed to use the admin console")
        sections = [s for s in row.get("sections", []) if s in DATA_SECTIONS]
        me = {"email": email, "name": info.get('name'), "role": "admin", "sections": sections}
    if section and section not in me["sections"]:
        raise HTTPException(status_code=403, detail="You don't have access to this section")
    return me


# ---------- Citizen accounts: optional "Continue with Google" ----------
# Never required: SOS and every safety feature work without an account. Signing in links this
# phone to a Google account so the profile and trusted contacts come back on a new phone.
USER_GOOGLE_CLIENT_ID = os.environ.get('GOOGLE_CLIENT_ID', '').strip() or ADMIN_GOOGLE_CLIENT_ID


class GoogleSignIn(BaseModel):
    credential: str = Field(..., min_length=20, max_length=4096)


@api_router.get("/auth/config")
async def auth_config():
    return {"enabled": HAS_GOOGLE_AUTH and bool(USER_GOOGLE_CLIENT_ID), "google_client_id": USER_GOOGLE_CLIENT_ID or None}


@api_router.post("/auth/google")
async def auth_google(payload: GoogleSignIn, request: Request):
    did = device_id(request)
    rate_limit(request, "auth", per_device=(10, 600), per_ip=(60, 600))
    if not (HAS_GOOGLE_AUTH and USER_GOOGLE_CLIENT_ID):
        raise HTTPException(status_code=503, detail="Google sign-in isn't switched on yet")
    try:
        info = await asyncio.to_thread(g_id_token.verify_oauth2_token, payload.credential, _g_request, USER_GOOGLE_CLIENT_ID)
    except Exception:
        raise HTTPException(status_code=401, detail="Google sign-in could not be verified. Please try again.")
    if not info.get("email_verified") or not info.get("sub"):
        raise HTTPException(status_code=401, detail="Please use a Google account with a verified email")
    sub, email = str(info["sub"]), str(info.get("email", "")).lower()
    gname = (info.get("name") or "").strip()[:80]
    now = datetime.now(timezone.utc)
    await db.accounts.update_one(
        {"sub": sub},
        {"$set": {"email": email, "name": gname, "last_login": now, "last_device": did},
         "$setOnInsert": {"created_at": now}, "$addToSet": {"devices": did}},
        upsert=True,
    )

    restored, created, contacts_restored = False, False, 0
    if not await db.profiles.find_one({"device_id": did}):
        prev = await db.profiles.find({"account_sub": sub, "device_id": {"$ne": did}}, {"_id": 0}) \
            .sort("updated_at", -1).to_list(1)
        doc = None
        if prev:  # new phone: bring back name, phone and trusted contacts
            p0 = prev[0]
            doc = {"name": p0.get("name") or gname or "Jagdamba user", "phone": p0.get("phone")}
            if await db.contacts.count_documents({"device_id": did}) == 0:
                rows = await db.contacts.find({"device_id": p0["device_id"]}, {"_id": 0}).to_list(MAX_CONTACTS)
                for c in rows:
                    await db.contacts.insert_one({**c, "id": str(uuid.uuid4()), "device_id": did})
                contacts_restored = len(rows)
            restored = True
        elif gname:  # first phone: Google's name saves typing it
            doc = {"name": gname, "phone": None}
            created = True
        if doc:
            await db.profiles.update_one(
                {"device_id": did},
                {"$set": {"device_id": did, "name": doc["name"], "phone": doc["phone"], "initials": _initials(doc["name"]),
                          "updated_at": now, "last_seen": now},
                 "$setOnInsert": {"created_at": now}},
                upsert=True,
            )
    await db.profiles.update_one({"device_id": did}, {"$set": {"account_sub": sub, "account_email": email}})
    return {"account": {"email": email, "name": gname}, "restored": restored, "profile_created": created,
            "contacts_restored": contacts_restored}


@api_router.post("/auth/signout")
async def auth_signout(request: Request):
    did = device_id(request)
    await db.profiles.update_one({"device_id": did}, {"$unset": {"account_sub": "", "account_email": ""}})
    return {"ok": True}


@api_router.get("/admin/config")
async def admin_config():
    # Public: the Google client ID is not a secret, it only identifies the sign-in button
    return {"configured": admin_configured(), "google_client_id": ADMIN_GOOGLE_CLIENT_ID or None}


@api_router.get("/admin/me")
async def admin_me(request: Request):
    return await require_admin(request)


# ---- Team: only super admins can add, change or remove admins ----
class AdminIn(BaseModel):
    email: str = Field(min_length=6, max_length=254)
    sections: List[str] = Field(default_factory=list)


async def _audit(actor: str, action: str, target: str, detail: Optional[dict] = None):
    try:
        await db.admin_audit.insert_one({"actor": actor, "action": action, "target": target,
                                         "detail": detail or {}, "at": datetime.now(timezone.utc)})
    except Exception as e:
        logger.warning(f"Admin audit log failed: {e}")


@api_router.get("/admin/team")
async def admin_team(request: Request):
    me = await require_admin(request, "team")
    rows = await db.admin_users.find({}, {"_id": 0}).sort("added_at", 1).to_list(MAX_ADMINS)
    supers = [{"email": e, "role": "super_admin", "sections": DATA_SECTIONS} for e in sorted(ADMIN_EMAILS)]
    admins = [{"email": r["email"], "role": "admin", "sections": r.get("sections", []),
               "added_by": r.get("added_by"), "added_at": r.get("added_at")} for r in rows]
    return {"me": me["email"], "members": supers + admins}


@api_router.put("/admin/team")
async def admin_team_upsert(payload: AdminIn, request: Request):
    me = await require_admin(request, "team")
    email = payload.email.strip().lower()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address")
    if email in ADMIN_EMAILS:
        raise HTTPException(status_code=400, detail="This person is already a super admin")
    sections = sorted({s for s in payload.sections if s in DATA_SECTIONS})
    if not sections:
        raise HTTPException(status_code=400, detail="Tick at least one section: Incidents, Users or Payments")
    exists = await db.admin_users.find_one({"email": email})
    if not exists and await db.admin_users.count_documents({}) >= MAX_ADMINS:
        raise HTTPException(status_code=400, detail=f"You can have up to {MAX_ADMINS} admins")
    now = datetime.now(timezone.utc)
    await db.admin_users.update_one(
        {"email": email},
        {"$set": {"email": email, "sections": sections, "updated_at": now},
         "$setOnInsert": {"added_by": me["email"], "added_at": now}},
        upsert=True,
    )
    await _audit(me["email"], "update_admin" if exists else "add_admin", email, {"sections": sections})
    return {"email": email, "role": "admin", "sections": sections}


@api_router.delete("/admin/team/{email}")
async def admin_team_remove(email: str, request: Request):
    me = await require_admin(request, "team")
    email = email.strip().lower()
    if email in ADMIN_EMAILS:
        raise HTTPException(status_code=400, detail="Super admins can only be changed in the server settings")
    res = await db.admin_users.delete_one({"email": email})
    if res.deleted_count == 0:
        raise HTTPException(status_code=404, detail="No admin with that email")
    await _audit(me["email"], "remove_admin", email)
    return {"removed": email}


def _daily_series(rows: List[dict], days: int, now: datetime, value_key: str = "count") -> List[dict]:
    by_day = {r["_id"]: r.get(value_key, 0) for r in rows}
    out = []
    for i in range(days - 1, -1, -1):
        d = (now - timedelta(days=i)).strftime("%Y-%m-%d")
        out.append({"date": d, "value": by_day.get(d, 0)})
    return out


@api_router.get("/admin/users-summary")
async def admin_users_summary(request: Request):
    await require_admin(request, "users")
    now = datetime.now(timezone.utc)
    since = lambda d: now - timedelta(days=d)  # noqa: E731
    p = db.profiles
    registered, active_1d, active_7d, active_30d, new_7d, new_30d, untracked = await asyncio.gather(
        p.count_documents({}),
        p.count_documents({"last_seen": {"$gte": since(1)}}),
        p.count_documents({"last_seen": {"$gte": since(7)}}),
        p.count_documents({"last_seen": {"$gte": since(30)}}),
        p.count_documents({"created_at": {"$gte": since(7)}}),
        p.count_documents({"created_at": {"$gte": since(30)}}),
        p.count_documents({"created_at": {"$exists": False}}),
    )
    rows = await p.aggregate([
        {"$match": {"created_at": {"$gte": since(30)}}},
        {"$group": {"_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$created_at"}}, "count": {"$sum": 1}}},
    ]).to_list(40)
    with_contacts = len(await db.contacts.distinct("device_id"))

    # Plain UTC date: MongoDB treats it as UTC, and the test database can compare it too
    month_ago = since(30).replace(tzinfo=None)
    active_expr = {"$cond": [{"$gte": [{"$ifNull": ["$last_seen", None]}, month_ago]}, 1, 0]}
    by_state_rows = await p.aggregate([
        {"$match": {"region.state": {"$nin": [None, ""]}}},
        {"$group": {"_id": "$region.state", "users": {"$sum": 1}, "active": {"$sum": active_expr}}},
        {"$sort": {"users": -1, "_id": 1}},
    ]).to_list(100)
    by_city_rows = await p.aggregate([
        {"$match": {"region.city": {"$nin": [None, ""]}}},
        {"$group": {"_id": {"city": "$region.city", "state": "$region.state"},
                    "users": {"$sum": 1}, "active": {"$sum": active_expr}}},
        {"$sort": {"users": -1}},
        {"$limit": 25},
    ]).to_list(25)
    region_unknown = await p.count_documents({"$or": [{"region": {"$exists": False}}, {"region.state": None}]})
    return {
        "registered": registered,
        "active": {"day": active_1d, "week": active_7d, "month": active_30d},
        "new": {"week": new_7d, "month": new_30d},
        "registered_before_tracking": untracked,
        "with_trusted_contacts": with_contacts,
        "signups_daily": _daily_series(rows, 30, now),
        "regions": {
            "by_state": [{"state": r["_id"], "users": r["users"], "active_30d": r["active"]} for r in by_state_rows],
            "by_city": [{"city": r["_id"].get("city"), "state": r["_id"].get("state"),
                         "users": r["users"], "active_30d": r["active"]} for r in by_city_rows],
            "unknown": region_unknown,
        },
        "generated_at": now.isoformat(),
    }


# Subscriptions and payments are written by the Google Play billing code (Phase 4).
# Amounts are stored in paise (integers) so totals never suffer rounding errors.
ACTIVE_SUB_STATES = ["active", "grace_period"]


@api_router.get("/admin/payments-summary")
async def admin_payments_summary(request: Request):
    await require_admin(request, "payments")
    now = datetime.now(timezone.utc)
    month_ago = now - timedelta(days=30)
    s, pay = db.subscriptions, db.payments
    active, cancelling, on_hold, expired, refunded_subs, total_subs = await asyncio.gather(
        s.count_documents({"status": {"$in": ACTIVE_SUB_STATES}}),
        s.count_documents({"status": "cancelled", "expiry_time": {"$gt": now}}),
        s.count_documents({"status": "on_hold"}),
        s.count_documents({"status": "expired"}),
        s.count_documents({"status": "refunded"}),
        s.count_documents({}),
    )

    async def totals(match: dict) -> Dict[str, Dict[str, int]]:
        rows = await pay.aggregate([
            {"$match": match},
            {"$group": {"_id": "$kind", "count": {"$sum": 1}, "paise": {"$sum": "$amount_paise"}}},
        ]).to_list(10)
        return {r["_id"]: {"count": r["count"], "paise": r["paise"]} for r in rows}

    all_time, last_30 = await asyncio.gather(totals({}), totals({"at": {"$gte": month_ago}}))

    def summarise(t: Dict[str, Dict[str, int]]) -> dict:
        get = lambda k, f: t.get(k, {}).get(f, 0)  # noqa: E731
        gross = get("new", "paise") + get("renewal", "paise")
        refunded = get("refund", "paise")
        return {
            "new_payments": get("new", "count"),
            "renewals": get("renewal", "count"),
            "refunds": get("refund", "count"),
            "gross_inr": gross / 100,
            "refunded_inr": refunded / 100,
            "net_inr": (gross - refunded) / 100,
        }

    rows = await pay.aggregate([
        {"$match": {"at": {"$gte": month_ago}, "kind": {"$in": ["new", "renewal"]}}},
        {"$group": {"_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$at"}}, "count": {"$sum": 1}}},
    ]).to_list(40)
    return {
        "billing_live": total_subs > 0,
        "subscriptions": {
            "active": active, "cancelling": cancelling, "on_hold": on_hold,
            "expired": expired, "refunded": refunded_subs, "total": total_subs,
        },
        "all_time": summarise(all_time),
        "last_30_days": summarise(last_30),
        "payments_daily": _daily_series(rows, 30, now),
        "generated_at": now.isoformat(),
    }


# ----------------- Command centre: incidents -----------------
# Every SOS is an incident. Admins with the "incidents" section can see who raised it, where they
# are and handle it: acknowledge, assign, note, escalate, set priority, resolve, close, reopen.
# Opening an incident is logged in the audit log (who, when), because it shows personal data.
try:
    from zoneinfo import ZoneInfo
    IST = ZoneInfo("Asia/Kolkata")
except Exception:  # pragma: no cover
    IST = timezone(timedelta(hours=5, minutes=30))

INCIDENT_STATUSES = ["new", "acknowledged", "assigned", "escalated", "resolved", "closed"]
OPEN_STATUSES = {"new", "acknowledged", "assigned", "escalated"}
PRIORITIES = ["P0", "P1", "P2", "P3", "P4"]
REASON_LABEL = {"sos": "SOS button", "crash": "Crash / fall detected", "missed_checkin": "Missed safety check-in"}
UNACK_ALERT_S = 120  # unacknowledged longer than this = critical alert
_view_logged: Dict[Any, float] = {}
VIEW_LOG_EVERY_S = 600


def _today_start_utc() -> datetime:
    now_ist = datetime.now(IST)
    return now_ist.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


def _inc_status(ev: dict) -> str:
    st = ev.get("status")
    if st in INCIDENT_STATUSES:
        return st
    # SOS raised before the command centre existed
    return "new" if _sharing_open(ev) else "closed"


def _age_s(d) -> Optional[int]:
    d = _aware(d)
    return None if d is None else max(0, int((datetime.now(timezone.utc) - d).total_seconds()))


def _inc_summary(ev: dict, names: Dict[str, str]) -> dict:
    status = _inc_status(ev)
    last = ev.get("last_location") or None
    recips = ev.get("recipients") or []
    return {
        "id": ev["id"],
        "ref": ev["id"][:8].upper(),
        "status": status,
        "open": status in OPEN_STATUSES,
        "priority": ev.get("priority") or PRIORITY_BY_REASON.get(ev.get("reason") or "sos", "P1"),
        "reason": ev.get("reason") or "sos",
        "reason_label": REASON_LABEL.get(ev.get("reason") or "sos", "SOS"),
        "name": names.get(ev.get("device_id")) or ev.get("first_name") or "Unknown",
        "area": ev.get("landmark"),
        "created_at": _iso(ev.get("shared_at")),
        "age_s": _age_s(ev.get("shared_at")),
        "live": _sharing_open(ev),
        "user_safe": bool(ev.get("user_safe_at")),
        "has_location": bool(last),
        "location": ({"lat": last["lat"], "lng": last["lng"]} if last else None),
        "location_age_s": _age_s(last.get("at")) if last else None,
        "acknowledged_by": ev.get("acknowledged_by"),
        "acknowledged_at": _iso(ev.get("acknowledged_at")),
        "assigned_to": ev.get("assigned_to"),
        "contacts_total": len(recips),
        "contacts_alerted": sum(1 for r in recips if r.get("status") == "sent"),
        "delivery": ev.get("delivery"),
    }


async def _names_for(device_ids) -> Dict[str, str]:
    ids = [d for d in set(device_ids) if d]
    if not ids:
        return {}
    rows = await db.profiles.find({"device_id": {"$in": ids}}, {"_id": 0, "device_id": 1, "name": 1}).to_list(len(ids))
    return {r["device_id"]: r.get("name") for r in rows}


async def _recent_incidents(days: int = 30, limit: int = 500) -> List[dict]:
    since = datetime.now(timezone.utc) - timedelta(days=days)
    return await db.sos_events.find({"shared_at": {"$gte": since}}, {"_id": 0, "trail": 0}) \
        .sort("shared_at", -1).to_list(limit)


def _matches_view(inc: dict, view: str) -> bool:
    st = inc["status"]
    if view in ("all", "history"):
        return True
    if view == "open":
        return inc["open"]
    if view == "unacknowledged":
        return st == "new"
    if view == "critical":
        return (st == "new" and (inc["age_s"] or 0) >= UNACK_ALERT_S) or st == "escalated" or \
            (inc["open"] and inc["priority"] in ("P0",))
    if view == "live":
        return inc["live"]
    if view == "active":
        return st in ("acknowledged", "assigned")
    return st == view


@api_router.get("/admin/incidents")
async def admin_incidents(request: Request, view: str = "open", reason: Optional[str] = None,
                          limit: int = Query(200, ge=1, le=500)):
    await require_admin(request, "incidents")
    evs = await _recent_incidents()
    names = await _names_for(e.get("device_id") for e in evs)
    incs = [_inc_summary(e, names) for e in evs]
    counts = {v: sum(1 for i in incs if _matches_view(i, v)) for v in
              ["open", "new", "unacknowledged", "active", "assigned", "escalated", "resolved", "closed",
               "critical", "live", "all"]}
    rows = [i for i in incs if _matches_view(i, view) and (not reason or i["reason"] == reason)]
    # Most urgent first for open work, newest first for history
    if view not in ("all", "history", "resolved", "closed"):
        rows.sort(key=lambda i: (PRIORITIES.index(i["priority"]) if i["priority"] in PRIORITIES else 9,
                                 i["status"] != "new", -(i["age_s"] or 0)))
    return {"view": view, "counts": counts, "incidents": rows[:limit], "generated_at": _iso(datetime.now(timezone.utc))}


async def _get_incident(sos_id: str) -> dict:
    ev = await db.sos_events.find_one({"id": sos_id}, {"_id": 0})
    if not ev:
        raise HTTPException(status_code=404, detail="Incident not found")
    return ev


async def _incident_detail(ev: dict) -> dict:
    prof = await db.profiles.find_one({"device_id": ev.get("device_id")}, {"_id": 0, "name": 1, "phone": 1}) or {}
    summary = _inc_summary(ev, {ev.get("device_id"): prof.get("name")})
    last = ev.get("last_location")
    return {
        **summary,
        "phone": prof.get("phone"),
        "battery": ev.get("battery"),
        "network": ev.get("network"),
        "nearest_police": ev.get("nearest_police"),
        "source": ev.get("source") or "app",
        "last_location": ({**last, "at": _iso(last.get("at"))} if last else None),
        "trail": [{"lat": pt["lat"], "lng": pt["lng"]} for pt in (ev.get("trail") or []) if pt][-120:],
        "start_location": ({"lat": ev["lat"], "lng": ev["lng"]} if ev.get("lat") is not None else None),
        "contacts": [{"name": r.get("name"), "phone": r.get("phone"), "status": r.get("status"),
                      "channels": r.get("channels"), "error": r.get("error")} for r in (ev.get("recipients") or [])],
        "notes": [{**n, "at": _iso(n.get("at"))} for n in (ev.get("notes") or [])],
        "timeline": [{**t, "at": _iso(t.get("at"))} for t in (ev.get("timeline") or [])],
        "escalated_at": _iso(ev.get("escalated_at")),
        "resolved_at": _iso(ev.get("resolved_at")),
        "closed_at": _iso(ev.get("closed_at")),
        "resolution": ev.get("resolution"),
        "user_safe_at": _iso(ev.get("user_safe_at")),
        "message": ev.get("message"),
    }


@api_router.get("/admin/incidents/{sos_id}")
async def admin_incident(sos_id: str, request: Request):
    me = await require_admin(request, "incidents")
    ev = await _get_incident(sos_id)
    # Personal data and location were shown: record who looked (once per admin per incident
    # every 10 minutes, so the open case panel refreshing every few seconds doesn't flood the log)
    key = (me["email"], sos_id)
    if time.time() - _view_logged.get(key, 0) > VIEW_LOG_EVERY_S:
        if len(_view_logged) > 20000:
            _view_logged.clear()
        _view_logged[key] = time.time()
        await _audit(me["email"], "view_incident", sos_id[:8].upper())
    return await _incident_detail(ev)


async def _incident_team() -> List[str]:
    rows = await db.admin_users.find({"sections": "incidents"}, {"_id": 0, "email": 1}).to_list(MAX_ADMINS)
    return sorted(ADMIN_EMAILS) + [r["email"] for r in rows]


@api_router.get("/admin/assignees")
async def admin_assignees(request: Request):
    await require_admin(request, "incidents")
    return {"assignees": await _incident_team()}


class IncidentAction(BaseModel):
    action: str
    text: Optional[str] = Field(default=None, max_length=2000)
    assignee: Optional[str] = Field(default=None, max_length=254)
    priority: Optional[str] = None


@api_router.post("/admin/incidents/{sos_id}/action")
async def admin_incident_action(sos_id: str, payload: IncidentAction, request: Request):
    me = await require_admin(request, "incidents")
    rate_limit(request, "incident-action", per_device=(120, 600), per_ip=(240, 600))
    ev = await _get_incident(sos_id)
    status = _inc_status(ev)
    now = datetime.now(timezone.utc)
    text = (payload.text or "").strip() or None
    act = payload.action
    sets: Dict[str, Any] = {}
    entry_text = text

    if act == "acknowledge":
        if status != "new":
            raise HTTPException(status_code=400, detail="This incident has already been acknowledged")
        sets.update(status="acknowledged", acknowledged_at=now, acknowledged_by=me["email"])
        entry_text = text or "Acknowledged"
    elif act == "assign":
        who = (payload.assignee or "").strip().lower()
        if who not in await _incident_team():
            raise HTTPException(status_code=400, detail="Choose someone with Incidents access")
        sets["assigned_to"] = who
        if status in ("new", "acknowledged"):
            sets["status"] = "assigned"
        if status == "new":
            sets.update(acknowledged_at=now, acknowledged_by=me["email"])
        entry_text = f"Assigned to {who}" + (f": {text}" if text else "")
    elif act == "note":
        if not text:
            raise HTTPException(status_code=400, detail="Write a note first")
    elif act == "escalate":
        if status not in OPEN_STATUSES:
            raise HTTPException(status_code=400, detail="Reopen the incident before escalating")
        sets.update(status="escalated", escalated_at=now)
        if status == "new":
            sets.update(acknowledged_at=now, acknowledged_by=me["email"])
        entry_text = "Escalated" + (f": {text}" if text else "")
    elif act == "priority":
        if payload.priority not in PRIORITIES:
            raise HTTPException(status_code=400, detail="Priority must be P0 to P4")
        sets["priority"] = payload.priority
        entry_text = f"Priority set to {payload.priority}" + (f": {text}" if text else "")
    elif act in ("resolve", "close"):
        if not text:
            raise HTTPException(status_code=400, detail="Write what happened before closing")
        if act == "resolve":
            sets.update(status="resolved", resolved_at=now, resolution=text)
        else:
            sets.update(status="closed", closed_at=now, resolution=ev.get("resolution") or text)
        if not ev.get("acknowledged_at"):
            sets.update(acknowledged_at=now, acknowledged_by=me["email"])
        entry_text = ("Resolved: " if act == "resolve" else "Closed: ") + text
    elif act == "reopen":
        if status in OPEN_STATUSES:
            raise HTTPException(status_code=400, detail="This incident is already open")
        sets.update(status="acknowledged")
        entry_text = "Reopened" + (f": {text}" if text else "")
    else:
        raise HTTPException(status_code=400, detail="Unknown action")

    entry = {"at": now, "by": me["email"], "action": act, "text": entry_text}
    update: Dict[str, Any] = {"$push": {"timeline": entry}}
    if act == "note":
        update["$push"]["notes"] = {"at": now, "by": me["email"], "text": text}
    if sets:
        update["$set"] = sets
    await db.sos_events.update_one({"id": sos_id}, update)
    await _audit(me["email"], f"incident_{act}", sos_id[:8].upper(), {"text": entry_text})
    return await _incident_detail(await _get_incident(sos_id))


# ----------------- Command centre: overview, audit, system -----------------
_started_at = datetime.now(timezone.utc)


@api_router.get("/admin/overview")
async def admin_overview(request: Request):
    me = await require_admin(request)
    now = datetime.now(timezone.utc)
    out: Dict[str, Any] = {"generated_at": _iso(now), "sections": me["sections"]}
    if "users" in me["sections"]:
        out["users"] = {
            "registered": await db.profiles.count_documents({}),
            "active_day": await db.profiles.count_documents({"last_seen": {"$gte": now - timedelta(days=1)}}),
        }
    if "incidents" in me["sections"]:
        today = _today_start_utc()
        evs = await _recent_incidents(days=30)
        incs = [_inc_summary(e, {}) for e in evs]
        unack = [i for i in incs if i["status"] == "new"]
        week = [e for e in evs if _aware(e.get("shared_at")) >= now - timedelta(days=7) and e.get("acknowledged_at")]
        ack_times = sorted(int((_aware(e["acknowledged_at"]) - _aware(e["shared_at"])).total_seconds()) for e in week)
        today_incs = [i for i, e in zip(incs, evs) if _aware(e.get("shared_at")) >= today]
        daily = {}
        for e in evs:
            k = _aware(e["shared_at"]).astimezone(IST).strftime("%Y-%m-%d")
            daily[k] = daily.get(k, 0) + 1
        out["incidents"] = {
            "sos_today": len(today_incs),
            "open": sum(1 for i in incs if i["open"]),
            "unacknowledged": len(unack),
            "oldest_unacknowledged_s": max((i["age_s"] or 0) for i in unack) if unack else None,
            "critical": sum(1 for i in incs if _matches_view(i, "critical")),
            "escalated": sum(1 for i in incs if i["status"] == "escalated"),
            "live_locations": sum(1 for i in incs if i["live"]),
            "resolved_today": sum(1 for e in evs if e.get("resolved_at") and _aware(e["resolved_at"]) >= today)
            + sum(1 for e in evs if e.get("closed_at") and not e.get("resolved_at") and _aware(e["closed_at"]) >= today),
            "median_ack_s_7d": ack_times[len(ack_times) // 2] if ack_times else None,
            "acknowledged_7d": len(ack_times),
            "by_reason_today": {r: sum(1 for i in today_incs if i["reason"] == r) for r in REASON_LABEL},
            "daily_30d": [{"date": (datetime.now(IST) - timedelta(days=d)).strftime("%Y-%m-%d"),
                           "value": daily.get((datetime.now(IST) - timedelta(days=d)).strftime("%Y-%m-%d"), 0)}
                          for d in range(29, -1, -1)],
        }
    out["system"] = {
        "database": DB_ERROR is None,
        "twilio_sms": sms_configured(),
        "twilio_whatsapp": whatsapp_configured(),
        "assistant": bool(GEMINI_API_KEY or (HAS_EMERGENT and EMERGENT_LLM_KEY)),
    }
    return out


@api_router.get("/admin/audit")
async def admin_audit_log(request: Request, action: Optional[str] = None, limit: int = Query(200, ge=1, le=1000)):
    await require_admin(request, "team")  # super admins only
    q: Dict[str, Any] = {}
    if action == "data_access":
        q["action"] = {"$in": ["view_incident", "export"]}
    elif action:
        q["action"] = action
    rows = await db.admin_audit.find(q, {"_id": 0}).sort("at", -1).to_list(limit)
    return {"entries": [{**r, "at": _iso(r.get("at"))} for r in rows]}


class ExportLog(BaseModel):
    what: str = Field(..., max_length=60)
    rows: int = Field(0, ge=0, le=100000)


@api_router.post("/admin/export-log")
async def admin_export_log(payload: ExportLog, request: Request):
    """The console calls this before every spreadsheet download, so exports of personal data are on record."""
    section = "incidents" if payload.what.startswith("incidents") else "team" if payload.what.startswith("audit") else None
    me = await require_admin(request, section) if section else await require_admin(request)
    await _audit(me["email"], "export", payload.what, {"rows": payload.rows})
    return {"ok": True}


# ---------- Shift handover ----------
class HandoverIn(BaseModel):
    text: str = Field(..., min_length=3, max_length=4000)


async def _open_snapshot() -> dict:
    evs = await _recent_incidents()
    names = await _names_for(e.get("device_id") for e in evs)
    incs = [_inc_summary(e, names) for e in evs]
    open_ = [i for i in incs if i["open"]]
    open_.sort(key=lambda i: (PRIORITIES.index(i["priority"]) if i["priority"] in PRIORITIES else 9, -(i["age_s"] or 0)))
    return {
        "open": len(open_),
        "unacknowledged": sum(1 for i in open_ if i["status"] == "new"),
        "escalated": sum(1 for i in open_ if i["status"] == "escalated"),
        "cases": [{"id": i["id"], "ref": i["ref"], "priority": i["priority"], "status": i["status"],
                   "name": i["name"], "assigned_to": i["assigned_to"]} for i in open_[:50]],
    }


@api_router.get("/admin/handover")
async def admin_handover_list(request: Request):
    await require_admin(request, "incidents")
    rows = await db.admin_handover.find({}, {"_id": 0}).sort("at", -1).to_list(30)
    return {"current": await _open_snapshot(),
            "handovers": [{**r, "at": _iso(r.get("at"))} for r in rows]}


@api_router.post("/admin/handover")
async def admin_handover_add(payload: HandoverIn, request: Request):
    me = await require_admin(request, "incidents")
    snap = await _open_snapshot()
    doc = {"id": str(uuid.uuid4()), "at": datetime.now(timezone.utc), "by": me["email"], "text": payload.text.strip(),
           "open": snap["open"], "unacknowledged": snap["unacknowledged"], "escalated": snap["escalated"],
           "cases": [{"ref": c["ref"], "priority": c["priority"], "status": c["status"]} for c in snap["cases"]]}
    await db.admin_handover.insert_one(dict(doc))
    await _audit(me["email"], "handover", doc["id"][:8].upper(), {"open": snap["open"]})
    return {**doc, "at": _iso(doc["at"])}


@api_router.get("/admin/system")
async def admin_system(request: Request):
    await require_admin(request)
    db_ms = None
    db_ok = False
    if db is not None and DB_ERROR is None:
        t0 = time.perf_counter()
        try:
            await asyncio.wait_for(client.admin.command("ping"), timeout=5)
            db_ok = True
            db_ms = round((time.perf_counter() - t0) * 1000)
        except Exception as e:
            logger.warning(f"System check: database ping failed: {e}")
    return {
        "api": True,
        "database": {"ok": db_ok, "latency_ms": db_ms},
        "integrations": {
            "sms": sms_configured(), "whatsapp": whatsapp_configured(),
            "assistant": bool(GEMINI_API_KEY or (HAS_EMERGENT and EMERGENT_LLM_KEY)),
            "maps_data": True, "google_sign_in": admin_configured(),
        },
        "server_started_at": _iso(_started_at),
        "uptime_s": _age_s(_started_at),
        "generated_at": _iso(datetime.now(timezone.utc)),
    }


app.include_router(api_router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=False,
    allow_origins=[o.strip() for o in os.environ.get('CORS_ORIGINS', '*').split(',')],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def require_database(request: Request, call_next):
    if DB_ERROR and request.url.path.startswith("/api/") and request.url.path not in ("/api/", "/api/config"):
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=503, content={"detail": "Service temporarily unavailable. In an emergency, call 112."},
                            headers={"Access-Control-Allow-Origin": "*"})
    return await call_next(request)


# Active-user tracking: marks a registered profile as seen at most once every 5 minutes,
# so busy phones don't cause a database write on every request.
_seen_at: Dict[str, float] = {}
SEEN_EVERY_S = 300


@app.middleware("http")
async def track_activity(request: Request, call_next):
    response = await call_next(request)
    try:
        did = (request.headers.get('x-device-id') or '').strip()
        path = request.url.path
        if (did and len(did) <= 128 and db is not None and DB_ERROR is None
                and path.startswith("/api/") and not path.startswith("/api/admin")
                and response.status_code < 500):
            now = time.time()
            if now - _seen_at.get(did, 0) > SEEN_EVERY_S:
                if len(_seen_at) > 50000:
                    _seen_at.clear()
                _seen_at[did] = now
                await db.profiles.update_one({"device_id": did}, {"$set": {"last_seen": datetime.now(timezone.utc)}})
    except Exception as e:  # tracking must never break a real request
        logger.warning(f"Activity tracking skipped: {e}")
    return response


@app.on_event("startup")
async def ensure_indexes():
    global DB_ERROR
    if db is None:
        return
    try:
        await client.admin.command("ping")
        logger.info("MongoDB connection OK")
    except Exception as e:
        DB_ERROR = _redact(f"{type(e).__name__}: {e}")[:500]
        logger.error(f"MongoDB not reachable: {DB_ERROR} (check MONGO_URL and Atlas Network Access 0.0.0.0/0)")
        return
    try:
        await db.profiles.create_index("device_id", unique=True)
        await db.contacts.create_index("device_id")
        await db.reports.create_index([("created_at", -1)])
        await db.reports.create_index([("lat", 1), ("lng", 1)])
        await db.profiles.create_index("last_seen")
        await db.profiles.create_index("created_at")
        await db.profiles.create_index("region.state")
        await db.subscriptions.create_index("status")
        await db.payments.create_index([("at", -1)])
        await db.admin_users.create_index("email", unique=True)
        await db.sos_events.create_index("id")
        await db.sos_events.create_index("track_token", sparse=True)
        await db.sos_events.create_index([("shared_at", -1)])
        await db.admin_audit.create_index([("at", -1)])
        await db.admin_handover.create_index([("at", -1)])
        await db.accounts.create_index("sub", unique=True)
        await db.profiles.create_index("account_sub", sparse=True)
    except Exception as e:
        logger.warning(f"Index setup skipped: {e}")


@app.on_event("shutdown")
async def shutdown_db_client():
    if client is not None:
        client.close()
