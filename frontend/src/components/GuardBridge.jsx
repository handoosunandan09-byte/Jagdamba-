import { useEffect, useRef } from "react";
import { useEmergency } from "../context/EmergencyContext";
import { guardAvailable, guardConfigure, guardStatus, guardStart, guardSetOrb, onGuardLaunch, orbWanted } from "../lib/nativeGuard";

// Connects the Android "protection when closed" service to the app (renders nothing):
//  - the home-screen widget opens the app straight into the SOS countdown
//  - protection the user switched on is restarted whenever the app opens
//  - the floating orb is switched on once Android's "display over other apps" is granted
const GuardBridge = () => {
  const emergency = useEmergency();
  const triggerRef = useRef(null);
  triggerRef.current = emergency?.trigger;

  useEffect(() => {
    if (!guardAvailable()) return undefined;
    let alive = true;
    const handle = (action) => { if (action === "sos") triggerRef.current?.(); };

    const check = async () => {
      await guardConfigure();
      const s = await guardStatus();
      if (!alive || !s.available) return;
      if (s.launch) handle(s.launch);
      if (s.enabled && !s.running) { try { await guardStart(); } catch (e) { /* permission removed; the card explains */ } }
      if (s.enabled && orbWanted() && s.canDrawOverlays && !s.orb) { try { await guardSetOrb(true); } catch (e) { /* noop */ } }
    };
    check();
    const off = onGuardLaunch(handle);
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { alive = false; off(); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  return null;
};

export default GuardBridge;
