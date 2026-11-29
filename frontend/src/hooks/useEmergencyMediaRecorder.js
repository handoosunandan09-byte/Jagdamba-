import { useRef, useState, useCallback } from "react";
import { saveChunk, saveMeta, buildEvidenceBlob } from "../lib/emergencyDB";

// Records camera + microphone during an SOS (back camera by default), writing a chunk to
// IndexedDB every 2 s so nothing is lost if the phone or app dies.
// - Opens the back camera in several ways, because phones differ (some have 3–4 back cameras,
//   some ignore "back camera" requests): exact back camera → by camera name → any camera.
// - If the phone can't record video in the preferred format, it tries simpler formats.
// - If no camera works, it still records the voice and says why (permission, camera busy...).
// - switchCamera() flips between back and front at any time, including from voice-only.
// Never throws to the caller.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIDEO_MIMES = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4"];
const AUDIO_MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

const supported = (list) => list.filter((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported?.(m));

const BACK_RE = /back|rear|environment|world/i;
const FRONT_RE = /front|user|face|selfie/i;

export const friendlyCameraError = (name) => {
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera permission is off. Allow it in Settings → Apps → Jagdamba → Permissions → Camera.";
    case "NotReadableError":
    case "AbortError":
    case "TrackStartError":
      return "The camera is busy. Close other camera apps and tap a camera button again.";
    case "NotFoundError":
    case "OverconstrainedError":
    case "DevicesNotFoundError":
      return "That camera isn't available on this phone.";
    case "RecorderError":
      return "This phone couldn't record video, so voice is being recorded.";
    default:
      return name ? `The camera couldn't start (${name}).` : null;
  }
};

// Which way does this camera track actually face? (Don't trust what we asked for.)
const actualFacing = (track, wanted) => {
  const s = track?.getSettings?.() || {};
  if (s.facingMode === "environment" || s.facingMode === "user") return s.facingMode;
  const label = track?.label || "";
  if (BACK_RE.test(label)) return "environment";
  if (FRONT_RE.test(label)) return "user";
  return wanted;
};

// Opens a camera + microphone stream facing `want`. Returns { stream, facing } or throws the
// most useful error (a permission error stops further attempts immediately).
async function openCameraStream(want) {
  const md = navigator.mediaDevices;
  let lastErr = null;
  const attempt = async (video) => {
    try {
      return await md.getUserMedia({ video, audio: true });
    } catch (e) {
      lastErr = e;
      if (e?.name === "NotAllowedError" || e?.name === "SecurityError") throw e;
      return null;
    }
  };

  // 1) Exactly the camera facing the wanted way
  let s = await attempt({ facingMode: { exact: want } });
  // 2) Pick it by name from the phone's camera list (names are visible once permission is given)
  if (!s) {
    try {
      const cams = (await md.enumerateDevices()).filter((d) => d.kind === "videoinput");
      const re = want === "environment" ? BACK_RE : FRONT_RE;
      // Prefer the first matching camera (usually the main lens, not ultra-wide/macro)
      const match = cams.find((d) => re.test(d.label)) ||
        (want === "environment" && cams.length > 1 ? cams[cams.length - 1] : null);
      if (match) s = await attempt({ deviceId: { exact: match.deviceId } });
    } catch (e) { /* listing cameras isn't supported: keep trying */ }
  }
  // 3) A gentle request for that direction, then 4) any camera at all
  if (!s) s = await attempt({ facingMode: want });
  if (!s) s = await attempt(true);
  if (!s) throw lastErr || new Error("CameraError");
  return { stream: s, facing: actualFacing(s.getVideoTracks()[0], want) };
}

// Starts a MediaRecorder, trying formats until one works on this phone
function makeRecorder(stream, audioOnly) {
  const list = supported(audioOnly ? AUDIO_MIMES : VIDEO_MIMES);
  for (const mime of [...list, null]) {
    try {
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      return { rec, mime: mime || rec.mimeType || (audioOnly ? "audio/webm" : "video/webm") };
    } catch (e) { /* try the next format */ }
  }
  return null;
}

const stopTracks = (s) => { try { s?.getTracks().forEach((t) => t.stop()); } catch (e) { /* noop */ } };

export const useEmergencyMediaRecorder = () => {
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const evidenceIdRef = useRef(null);
  const seqRef = useRef(0);
  const mimeRef = useRef("video/webm");
  const kindRef = useRef("video");
  const facingRef = useRef("environment");
  const busyRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const [mediaError, setMediaError] = useState(null);   // error name, e.g. NotAllowedError
  const [stream, setStream] = useState(null);
  const [kind, setKind] = useState(null);                // video | audio
  const [facing, setFacing] = useState("environment");   // camera actually in use

  const start = useCallback(async (evidenceId, { audioOnly = false, label = "SOS", facing: want = "environment" } = {}) => {
    evidenceIdRef.current = evidenceId;
    seqRef.current = 0;
    setMediaError(null);
    let s = null;
    let isAudio = audioOnly;
    let camErrName = null;
    try {
      if (!audioOnly) {
        try {
          const opened = await openCameraStream(want);
          s = opened.stream;
          facingRef.current = opened.facing;
          setFacing(opened.facing);
        } catch (camErr) {
          camErrName = camErr?.name || "CameraError";
          isAudio = true;
        }
      }

      let made = s ? makeRecorder(s, false) : null;
      if (s && !made) {
        // Camera works but this phone can't record video: keep the voice
        stopTracks(s);
        s = null;
        camErrName = "RecorderError";
        isAudio = true;
      }
      if (!s) {
        s = await navigator.mediaDevices.getUserMedia({ audio: true });
        made = makeRecorder(s, true);
        if (!made) throw Object.assign(new Error("Recorder"), { name: "RecorderError" });
      }
      if (camErrName) setMediaError(camErrName);

      streamRef.current = s;
      setStream(isAudio ? null : s);
      kindRef.current = isAudio ? "audio" : "video";
      setKind(kindRef.current);
      mimeRef.current = made.mime;
      await saveMeta(evidenceId, {
        mimeType: made.mime, kind: kindRef.current, startedAt: Date.now(),
        label: isAudio ? `${label} (voice)` : `${label} (${facingRef.current === "user" ? "front" : "back"} camera)`,
      });

      const rec = made.rec;
      recorderRef.current = rec;
      rec.ondataavailable = async (e) => {
        if (e.data && e.data.size > 0) {
          seqRef.current += 1;
          await saveChunk(evidenceId, e.data, seqRef.current);
          saveMeta(evidenceId, { stoppedAt: Date.now() }); // keeps duration right even if the app is killed
        }
      };
      rec.start(2000);
      setRecording(true);
      return { ok: true, kind: kindRef.current, facing: facingRef.current, error: camErrName };
    } catch (err) {
      stopTracks(s);
      setMediaError(err?.name || "MediaError");
      setRecording(false);
      return { ok: false, error: err?.name || "MediaError" };
    }
  }, []);

  // Stops and returns { blob, meta } for the finished recording (or null)
  const stop = useCallback(async () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      // Wait for the final chunk to be written before reading it back
      await new Promise((resolve) => {
        const done = () => setTimeout(resolve, 300);
        rec.addEventListener("stop", done, { once: true });
        try { rec.stop(); } catch (e) { resolve(); }
      });
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    recorderRef.current = null;
    setStream(null);
    setRecording(false);
    const id = evidenceIdRef.current;
    if (!id) return null;
    const stoppedAt = Date.now();
    await saveMeta(id, { stoppedAt });
    const blob = await buildEvidenceBlob(id, mimeRef.current);
    if (!blob) return null;
    return { blob, meta: { evidenceId: id, kind: kindRef.current, mimeType: mimeRef.current, stoppedAt } };
  }, []);

  // Flips camera (or turns the camera on from voice-only). A phone can't change cameras inside
  // one recording, so the current clip is saved and a new clip starts; both appear in
  // SOS recordings. `want` defaults to the other camera.
  const switchCamera = useCallback(async (want) => {
    if (busyRef.current || !evidenceIdRef.current) return null;
    busyRef.current = true;
    try {
      const wasVideo = kindRef.current === "video";
      const previous = facingRef.current;
      const next = want || (wasVideo ? (previous === "user" ? "environment" : "user") : "environment");
      const base = String(evidenceIdRef.current).replace(/-cam\d+$/, "");
      let part = (Number((String(evidenceIdRef.current).match(/-cam(\d+)$/) || [])[1]) || 1) + 1;

      await stop();
      await sleep(400); // give Android a moment to release the camera
      let res = await start(`${base}-cam${part}`, { label: "SOS", facing: next });
      if (res.kind !== "video" || res.facing !== next) {
        // One more try after a longer pause (some phones are slow to free the camera)
        await stop();
        await sleep(900);
        part += 1;
        res = await start(`${base}-cam${part}`, { label: "SOS", facing: next });
      }
      if (res.kind !== "video" && wasVideo) {
        // Couldn't open the new camera: go back to the one that worked
        await stop();
        await sleep(400);
        part += 1;
        const back = await start(`${base}-cam${part}`, { label: "SOS", facing: previous });
        return { ok: false, error: res.error, restored: back.kind === "video" };
      }
      return { ok: res.kind === "video", facing: res.facing, error: res.error,
        matched: res.facing === next };
    } finally {
      busyRef.current = false;
    }
  }, [start, stop]);

  return { start, stop, switchCamera, recording, mediaError, stream, kind, facing };
};
