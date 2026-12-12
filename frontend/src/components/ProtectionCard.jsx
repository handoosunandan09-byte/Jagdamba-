import React, { useCallback, useEffect, useState } from "react";
import { BellRing, CircleDot, LayoutGrid, ShieldCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  guardAvailable, guardStatus, guardStart, guardStop, guardSafe, guardSetOrb,
  guardOverlaySettings, guardAppSettings, guardPinWidget, orbWanted, setOrbWanted,
} from "../lib/nativeGuard";

const Switch = ({ on, onClick, label, disabled }) => (
  <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onClick}
    className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? "bg-[#22C55E]" : "bg-[#13234D]"}`}>
    <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`} />
  </button>
);

// Home screen: SOS that works when Jagdamba is closed (Android app only)
const ProtectionCard = () => {
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setS(await guardStatus()), []);
  useEffect(() => {
    if (!guardAvailable()) return undefined;
    refresh();
    const onVis = () => { if (document.visibilityState === "visible") setTimeout(refresh, 600); };
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(refresh, 5000);
    return () => { document.removeEventListener("visibilitychange", onVis); clearInterval(t); };
  }, [refresh]);

  if (!guardAvailable() || !s?.available) return null;
  const on = s.enabled && s.running;

  const toggle = async () => {
    setBusy(true);
    try {
      if (s.enabled) { await guardStop(); toast("Protection switched off"); }
      else {
        await guardStart();
        toast.success("Protection is on", { description: "Pull down your notifications: the SOS button is there even when Jagdamba is closed." });
      }
    } catch (e) {
      const code = e?.code || "";
      if (code === "location") toast.error("Allow location first", { description: "Jagdamba needs location to tell helpers where you are.", action: { label: "Settings", onClick: () => guardAppSettings() } });
      else if (code === "notifications") toast.error("Allow notifications", { description: "The SOS button lives in your notification bar.", action: { label: "Settings", onClick: () => guardAppSettings() } });
      else toast.error("Could not switch on protection", { description: e?.message });
    } finally {
      setBusy(false);
      setTimeout(refresh, 400);
    }
  };

  const toggleOrb = async () => {
    if (s.orb) { setOrbWanted(false); await guardSetOrb(false); refresh(); return; }
    setOrbWanted(true);
    if (!s.canDrawOverlays) {
      toast("One more step", { description: "Turn on “Allow display over other apps” for Jagdamba, then come back." });
      setTimeout(() => guardOverlaySettings(), 1200);
      return;
    }
    await guardSetOrb(true);
    refresh();
  };

  const addWidget = async () => {
    const asked = await guardPinWidget();
    if (!asked) toast("Add the widget yourself", { description: "Long-press an empty spot on your home screen → Widgets → Jagdamba → drag “Jagdamba SOS” onto the screen." });
  };

  const safe = async () => {
    await guardSafe();
    toast.success("Glad you're safe", { description: "Live location sharing has stopped." });
    setTimeout(refresh, 400);
  };

  return (
    <div className={`mt-3 rounded-2xl border p-4 ${on ? "bg-[#22C55E]/10 border-[#22C55E]/35" : "bg-[#0E1A3A] border-[#78BEFF]/20"}`}>
      {s.sosActive && (
        <div className="mb-3 rounded-xl bg-[#DC2626]/20 border border-[#DC2626]/60 p-3">
          <p className="text-[14px] font-bold text-[#FFD0D0]">SOS sent · sharing your live location</p>
          <p className="text-[12px] text-[#FFB3B3] mt-0.5">Sent from outside the app. The Jagdamba team can see it.</p>
          <button onClick={safe} className="mt-2 h-9 px-4 rounded-full bg-white text-[#B91C1C] text-[13px] font-bold">I'm safe · stop sharing</button>
        </div>
      )}
      <div className="flex items-center gap-3.5">
        <span className={`h-11 w-11 shrink-0 rounded-full flex items-center justify-center text-white ${on ? "bg-[#16A34A]" : "bg-[#2A3A66]"}`}>
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <ShieldCheck className="h-5 w-5" />}
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-[15px] font-bold text-[#EEF4FF] leading-tight">SOS when the app is closed</p>
          <p className="text-[12px] text-[#93A3CC] mt-0.5 leading-snug">
            {on ? "On: SOS button in your notification bar" : !s.locationAllowed ? "Needs location permission" : "Keeps an SOS button in your notification bar"}
          </p>
        </div>
        <Switch on={!!s.enabled} onClick={toggle} label="SOS when the app is closed" disabled={busy} />
      </div>

      {s.enabled && (
        <div className="mt-3 pt-3 border-t border-white/10 space-y-3">
          <div className="flex items-center gap-3">
            <BellRing className="h-4 w-4 text-[#6EE7A0] shrink-0" />
            <p className="flex-1 text-[12px] text-[#B4C2E6] leading-snug">Notification bar: press <b>SOS</b>, then you have 5 seconds to cancel. Your live location is shared until you press <b>I'm safe</b>.</p>
          </div>
          <div className="flex items-center gap-3">
            <CircleDot className="h-4 w-4 text-[#FFB066] shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-[13px] font-semibold text-[#EEF4FF]">Floating Jagdamba orb</p>
              <p className="text-[11px] text-[#93A3CC] leading-snug">Stays on top of other apps. Tap to open Jagdamba, hold for SOS, drag to move.{!s.canDrawOverlays && orbWanted() ? " Waiting for “display over other apps”." : ""}</p>
            </div>
            <Switch on={!!s.orb && s.canDrawOverlays} onClick={toggleOrb} label="Floating orb" />
          </div>
          <button onClick={addWidget} className="w-full flex items-center gap-3 text-left">
            <LayoutGrid className="h-4 w-4 text-[#56E6FF] shrink-0" />
            <span className="flex-1 text-[13px] font-semibold text-[#56E6FF]">Add SOS button to home screen</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default ProtectionCard;
