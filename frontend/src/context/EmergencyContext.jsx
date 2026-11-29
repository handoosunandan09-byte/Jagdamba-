import React, { createContext, useContext, useState, useRef, useCallback, useEffect } from "react";
import { useEmergencyMediaRecorder } from "../hooks/useEmergencyMediaRecorder";
import { useSOSDispatch } from "../hooks/useSOSDispatch";
import { downloadBlob, evidenceFileName } from "../lib/emergencyDB";
import { sendSosLocation, endSosSharing } from "../lib/api";
import { useUser } from "./UserContext";
import { toast } from "sonner";

const EmergencyContext = createContext(null);
export const useEmergency = () => useContext(EmergencyContext);

const ABORT_SECONDS = 3;
const LIVE_EVERY_MS = 10000;   // send a fresh position at most every 10 s
const HEARTBEAT_MS = 30000;    // and at least every 30 s even when standing still
const readPin = () => { try { return localStorage.getItem("saathi_sos_pin") || null; } catch (e) { return null; } };

const vibrate = (pattern) => {
  try { navigator.vibrate && navigator.vibrate(pattern); } catch (e) { /* noop */ }
};

export const EmergencyProvider = ({ children }) => {
  const [phase, setPhase] = useState("idle"); // idle | countdown | active
  const [countdown, setCountdown] = useState(ABORT_SECONDS);
  const [discreet, setDiscreet] = useState(false);
  const [dispatchResult, setDispatchResult] = useState(null);
  const [dispatching, setDispatching] = useState(false);

  const countdownTimer = useRef(null);
  const evidenceIdRef = useRef(null);

  // ---- Live location sharing (while the app is open; native background sharing comes later) ----
  const [live, setLive] = useState({ status: "off", lastSentAt: null, trackUrl: null });
  const { coords: knownCoords } = useUser() || {};
  const knownRef = useRef(knownCoords);
  knownRef.current = knownCoords;
  const liveRef = useRef({ sosId: null, watchId: null, timer: null, pos: null, sentPos: null, sentAt: 0, battery: null });

  const stopLive = useCallback(async (endOnServer) => {
    const L = liveRef.current;
    if (L.watchId != null) { try { navigator.geolocation.clearWatch(L.watchId); } catch (e) { /* noop */ } }
    clearInterval(L.timer);
    const sosId = L.sosId;
    liveRef.current = { sosId: null, watchId: null, timer: null, pos: null, sentPos: null, sentAt: 0, battery: null };
    setLive((v) => ({ ...v, status: sosId ? "ended" : "off" }));
    if (endOnServer && sosId) { try { await endSosSharing(sosId); } catch (e) { /* link also expires after 24 h */ } }
  }, []);

  const startLive = useCallback((sosId, trackUrl) => {
    if (!sosId || !navigator.geolocation) return;
    const L = liveRef.current;
    L.sosId = sosId;
    setLive({ status: "on", lastSentAt: null, trackUrl });
    const send = async (force) => {
      const cur = liveRef.current;
      if (cur.sosId !== sosId || !cur.pos) return;
      const now = Date.now();
      const moved = !cur.sentPos || Math.abs(cur.pos.latitude - cur.sentPos.latitude) + Math.abs(cur.pos.longitude - cur.sentPos.longitude) > 0.00005;
      if (!force && !(moved && now - cur.sentAt >= LIVE_EVERY_MS) && now - cur.sentAt < HEARTBEAT_MS) return;
      cur.sentAt = now;
      try {
        if (navigator.getBattery) { try { cur.battery = Math.round((await navigator.getBattery()).level * 100); } catch (e) { /* noop */ } }
        const res = await sendSosLocation(sosId, {
          lat: cur.pos.latitude, lng: cur.pos.longitude, accuracy: Math.round(cur.pos.accuracy || 0),
          ...(cur.battery != null ? { battery: cur.battery } : {}),
        });
        cur.sentPos = cur.pos;
        if (res?.live === false) { stopLive(false); return; }
        setLive((v) => ({ ...v, status: "on", lastSentAt: Date.now() }));
      } catch (e) {
        cur.sentAt = now - LIVE_EVERY_MS + 3000; // offline: try again in ~3 s
        setLive((v) => ({ ...v, status: "retrying" }));
      }
    };
    // Start from the position the app already knows, so contacts see a location straight away
    const k = knownRef.current;
    if (k) { L.pos = { latitude: k.lat, longitude: k.lng, accuracy: k.accuracy }; send(true); }
    L.watchId = navigator.geolocation.watchPosition(
      (p) => { liveRef.current.pos = p.coords; send(false); },
      () => setLive((v) => ({ ...v, status: "no_gps" })),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
    L.timer = setInterval(() => send(false), 3000);
  }, [stopLive]);

  const recorder = useEmergencyMediaRecorder();
  const { dispatch } = useSOSDispatch();

  const pin = readPin(); // set by the user in their profile; null = no PIN required

  const activate = useCallback(async () => {
    setPhase("active");
    vibrate([300, 120, 300, 120, 300]);
    const evidenceId = `ev-${Date.now()}`;
    evidenceIdRef.current = evidenceId;
    // Start evidence capture (best-effort, non-blocking)
    recorder.start(evidenceId, { label: "SOS" });
    // Dispatch alerts (fires even if media failed)
    setDispatching(true);
    try {
      const res = await dispatch({ evidenceId });
      setDispatchResult(res);
      if (res?.id && res?.track_url) startLive(res.id, res.track_url);
    } finally {
      setDispatching(false);
    }
  }, [dispatch, recorder, startLive]);

  const trigger = useCallback(() => {
    if (phase !== "idle") return;
    vibrate([200, 100, 200]);
    setPhase("countdown");
    setCountdown(ABORT_SECONDS);
    countdownTimer.current = setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          clearInterval(countdownTimer.current);
          activate();
          return 0;
        }
        vibrate(80);
        return c - 1;
      });
    }, 1000);
  }, [phase, activate]);

  const abort = useCallback(() => {
    clearInterval(countdownTimer.current);
    setPhase("idle");
    setCountdown(ABORT_SECONDS);
    vibrate(0);
  }, []);

  const cancelWithPin = useCallback(async (entered) => {
    if (pin && entered !== pin) return false;
    clearInterval(countdownTimer.current);
    stopLive(true);
    const saved = await recorder.stop();
    if (saved?.blob) {
      // Keep a copy in the phone's Downloads as well as in the app's Recordings
      try { downloadBlob(saved.blob, evidenceFileName({ ...saved.meta, startedAt: Number(String(evidenceIdRef.current).replace("ev-", "")) })); } catch (e) { /* noop */ }
      toast.success("Recording saved", { description: "In Profile → SOS recordings, and a copy in your phone's Downloads." });
    }
    setPhase("idle");
    setDiscreet(false);
    setDispatchResult(null);
    setCountdown(ABORT_SECONDS);
    vibrate(0);
    return true;
  }, [pin, recorder, stopLive]);

  useEffect(() => () => { clearInterval(countdownTimer.current); stopLive(false); }, [stopLive]);

  const value = {
    phase,
    countdown,
    discreet,
    setDiscreet,
    dispatchResult,
    dispatching,
    recording: recorder.recording,
    recordingKind: recorder.kind,
    cameraFacing: recorder.facing,
    switchCamera: recorder.switchCamera,
    live,
    mediaError: recorder.mediaError,
    stream: recorder.stream,
    pin,
    trigger,
    abort,
    cancelWithPin,
  };

  return <EmergencyContext.Provider value={value}>{children}</EmergencyContext.Provider>;
};
