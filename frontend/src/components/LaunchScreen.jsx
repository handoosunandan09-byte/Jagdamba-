import React, { useCallback, useEffect, useRef, useState } from "react";
import { Phone, Fingerprint, KeyRound, Loader2, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import BrandEmblem from "./brand/BrandEmblem";
import Wordmark from "./brand/Wordmark";
import { useEmergency } from "../context/EmergencyContext";
import { bioEnrolled, verifyBiometric, savedPin, markSessionUnlocked } from "../lib/biometric";
import { authConfig, isNative, markWelcomed, mountGoogleButton, signInNative, welcomed } from "../lib/account";

// App launch: 3-second emblem intro, then
//   first launch     -> "Welcome to Jagdamba" with optional Continue with Google / Continue without account
//   fingerprint lock -> unlock with fingerprint (or PIN)
//   otherwise        -> straight into the app (tap anywhere to skip the intro)
// SOS and Call 112 are on screen the whole time, and Voice SOS keeps listening underneath.

const LaunchScreen = ({ onDone, onSignedIn }) => {
  const emergency = useEmergency();
  const [firstRun] = useState(() => !welcomed());
  const enrolled = bioEnrolled();
  const [introDone, setIntroDone] = useState(false);
  const [busy, setBusy] = useState(null); // google | bio
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState(false);
  const [googleOn, setGoogleOn] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const gBtn = useRef(null);
  const doneRef = useRef(false);

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    markSessionUnlocked();
    setLeaving(true);
    setTimeout(() => onDone?.(), 280);
  }, [onDone]);

  // Returning users without a lock go straight in after the intro
  useEffect(() => {
    if (introDone && !firstRun && !enrolled) finish();
  }, [introDone, firstRun, enrolled, finish]);

  // Is Google sign-in available on the server?
  useEffect(() => {
    if (!firstRun) return;
    authConfig().then((c) => setGoogleOn(!!c.enabled)).catch(() => setGoogleOn(false));
  }, [firstRun]);

  const signedIn = useCallback(async (res) => {
    setBusy(null);
    const msg = res.restored
      ? `Welcome back! ${res.contacts_restored ? `${res.contacts_restored} trusted contact${res.contacts_restored === 1 ? "" : "s"} restored.` : "Your profile is restored."}`
      : `Signed in as ${res.account?.email}`;
    toast.success(msg);
    await onSignedIn?.();
    finish();
  }, [finish, onSignedIn]);
  const signInFailed = useCallback((e) => { setBusy(null); toast.error(e?.message || "Google sign-in didn't work. You can continue without an account."); }, []);

  // Website: Google draws its own button (needs to be on screen)
  useEffect(() => {
    if (!firstRun || !googleOn || isNative() || !introDone || !gBtn.current) return;
    mountGoogleButton(gBtn.current, signedIn, signInFailed).catch(() => setGoogleOn(false));
  }, [firstRun, googleOn, introDone, signedIn, signInFailed]);

  const googleNative = async () => {
    setBusy("google");
    try { await signedIn(await signInNative()); } catch (e) { signInFailed(e); }
  };

  const skipAccount = () => { markWelcomed(); finish(); };

  const unlock = async () => {
    setBusy("bio");
    let ok = false;
    try { ok = await verifyBiometric(); } catch (e) { ok = false; }
    setBusy(null);
    if (ok) finish(); else toast.error("Not recognised. Try again or use your PIN.");
  };
  const submitPin = (e) => {
    e.preventDefault();
    if (pin && pin === savedPin()) finish(); else { setPinError(true); setPin(""); }
  };

  const sos = () => {
    // The emergency overlay sits above this screen; the intro never delays an SOS
    if (emergency?.trigger) { emergency.trigger(); finish(); }
    else window.location.href = "tel:112";
  };

  // Tapping the emblem area skips the intro
  const skipIntro = () => { if (!introDone) setIntroDone(true); };

  const emblemSize = "min(68vw, 300px, 34vh)";
  return (
    <div className={`absolute inset-0 z-[60] flex flex-col overflow-hidden transition-opacity duration-300 ${leaving ? "opacity-0" : "opacity-100"}`}
      style={{ background: "radial-gradient(120% 80% at 50% 30%, #2A1C55 0%, #17152B 55%, #0D0B1A 100%)" }} role="dialog" aria-label="Welcome to Jagdamba">
      {!firstRun && !enrolled && !introDone && (
        <button onClick={finish} className="absolute top-3 right-3 z-10 h-9 px-4 rounded-full text-[13px] text-[#C9BCEB] bg-white/5 border border-white/10">Skip</button>
      )}

      <button onClick={skipIntro} className="flex-1 min-h-0 flex flex-col items-center justify-center px-6 pt-6 cursor-default" aria-label="Jagdamba">
        <div style={{ width: emblemSize, height: emblemSize }} className="relative">
          <BrandEmblem mode="intro" size={300} className="!w-full !h-full" onIntroEnd={() => setIntroDone(true)} />
        </div>
        <p className={`mt-3 text-[11px] tracking-[0.5em] pl-[0.5em] font-semibold text-[#C9A6FF] transition-all duration-700 ${introDone || firstRun ? "opacity-100" : "opacity-0 translate-y-1"}`} style={{ transitionDelay: firstRun ? "1.6s" : "0s" }}>
          WELCOME TO
        </p>
        <Wordmark width={230} className="mt-2 drop-shadow-[0_2px_12px_rgba(217,164,65,0.35)]" />
        <p className="mt-3 text-[11px] tracking-[0.22em] text-[#B9A8E0]">SHAKTI · SURAKSHA · SWABHIMAAN</p>
      </button>

      <div className="px-6 pb-6 pt-2 flex flex-col items-center gap-3 min-h-[200px] justify-end">
        {firstRun ? (
          <div className={`w-full max-w-[320px] flex flex-col items-center gap-3 transition-opacity duration-500 ${introDone ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
            {googleOn && (isNative() ? (
              <button onClick={googleNative} disabled={!!busy}
                className="w-full h-12 rounded-full bg-white text-[#1F1F1F] text-[15px] font-semibold flex items-center justify-center gap-2.5 disabled:opacity-70">
                {busy === "google" ? <Loader2 className="h-5 w-5 animate-spin" /> : <GoogleG />} Continue with Google
              </button>
            ) : (
              <div ref={gBtn} className="min-h-[44px] flex justify-center" />
            ))}
            <button onClick={skipAccount} className="w-full h-12 rounded-full border border-[#D9A441]/50 text-[#F3DDA6] text-[15px] font-semibold flex items-center justify-center gap-1">
              Continue without account <ChevronRight className="h-4 w-4" />
            </button>
            <p className="text-[11px] text-[#8F86B5] text-center leading-snug">
              An account is optional. It keeps your trusted contacts safe if you change phones. SOS always works without one.
            </p>
          </div>
        ) : enrolled ? (
          <div className="flex flex-col items-center gap-2">
            <button onClick={unlock} disabled={busy === "bio"}
              className="h-12 px-6 rounded-full bg-gradient-to-r from-[#D9A441] to-[#F0C66B] text-[#17152B] text-[15px] font-bold inline-flex items-center gap-2 disabled:opacity-70">
              {busy === "bio" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Fingerprint className="h-5 w-5" />} Unlock with fingerprint
            </button>
            {!!savedPin() && (
              <button onClick={() => { setPinOpen(true); setPinError(false); }} className="h-10 px-4 text-[13px] text-[#B9A8E0] inline-flex items-center gap-1.5">
                <KeyRound className="h-4 w-4" /> Use PIN instead
              </button>
            )}
          </div>
        ) : (
          <button onClick={finish} className={`h-10 px-5 text-[13px] text-[#B9A8E0] transition-opacity ${introDone ? "opacity-0" : "opacity-100"}`}>Tap to continue</button>
        )}

        {/* Emergency: always available */}
        <div className="flex items-center gap-2.5 mt-1">
          {emergency?.trigger && (
            <button onClick={sos} className="h-11 px-6 rounded-full bg-[#DC2626] text-white text-[14px] font-extrabold tracking-wide shadow-[0_6px_20px_-6px_rgba(220,38,38,0.8)]">
              SOS
            </button>
          )}
          <a href="tel:112" className="h-11 px-4 rounded-full border border-[#F05A75]/50 bg-[#F05A75]/10 text-[13px] font-semibold text-[#FFB3C1] inline-flex items-center gap-2">
            <Phone className="h-4 w-4" /> Call 112
          </a>
        </div>
      </div>

      {pinOpen && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0D0B1A]/85 backdrop-blur px-6">
          <form onSubmit={submitPin} className="w-full max-w-[320px] rounded-3xl border border-[#D9A441]/30 bg-[#1D1838] p-6">
            <h2 className="text-[19px] font-semibold text-[#F6EBD0]">Enter your PIN</h2>
            <label htmlFor="ls-pin" className="sr-only">PIN</label>
            <input id="ls-pin" autoFocus value={pin} onChange={(e) => { setPin(e.target.value.replace(/\D/g, "").slice(0, 6)); setPinError(false); }}
              type="password" inputMode="numeric" className="mt-4 w-full rounded-2xl bg-[#120F24] border border-[#D9A441]/30 px-4 py-3.5 text-[22px] tracking-[0.5em] text-center text-[#F6EBD0] outline-none focus:border-[#D9A441]" />
            {pinError && <p className="mt-2 text-[13px] text-[#FF8FA3]">That PIN doesn&apos;t match. Try again.</p>}
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button type="button" onClick={() => setPinOpen(false)} className="h-12 rounded-2xl border border-white/15 text-[14px] text-[#E6DDF7]">Cancel</button>
              <button type="submit" className="h-12 rounded-2xl bg-[#D9A441] text-[#17152B] text-[14px] font-bold">Unlock</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

const GoogleG = () => (
  <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>
);

export default LaunchScreen;
