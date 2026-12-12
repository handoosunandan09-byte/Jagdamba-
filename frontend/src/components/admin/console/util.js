import { useCallback, useEffect, useRef, useState } from "react";
import { adminApi } from "../../../lib/adminAuth";

// Polls an admin API path and reports freshness, so every screen can say how old its data is.
export function usePoll(path, ms = 15000, { enabled = true } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [loading, setLoading] = useState(false);
  const pathRef = useRef(path);
  pathRef.current = path;

  const load = useCallback(async () => {
    if (!pathRef.current) return;
    setLoading(true);
    try {
      const d = await adminApi(pathRef.current);
      setData(d); setError(null); setUpdatedAt(Date.now());
    } catch (e) {
      setError(e);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (!enabled || !path) return undefined;
    setData(null);
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, ms);
    return () => clearInterval(t);
  }, [path, ms, enabled, load]);

  return { data, error, updatedAt, loading, reload: load };
}

export const useTick = (ms = 1000) => {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
};

export const dur = (s) => {
  if (s == null) return "–";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
};

export const sinceText = (t) => (t ? `${dur(Math.round((Date.now() - t) / 1000))} ago` : "never");

export const fmtTime = (iso) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "–";

// Status colours carry meaning (never used for chart series) and always come with a text label
export const PRIORITY_STYLE = {
  P0: "bg-[#FF4D4F]/20 text-[#FF8A8C] border-[#FF4D4F]/60",
  P1: "bg-[#F97316]/20 text-[#FFA766] border-[#F97316]/60",
  P2: "bg-[#F59E0B]/15 text-[#FCC664] border-[#F59E0B]/50",
  P3: "bg-[#3A8FE0]/15 text-[#7DB8F2] border-[#3A8FE0]/50",
  P4: "bg-white/5 text-[#93A3CC] border-white/15",
};
export const STATUS_STYLE = {
  new: { label: "New", cls: "bg-[#DC2626] text-white border-transparent" },
  acknowledged: { label: "Acknowledged", cls: "bg-[#F59E0B]/15 text-[#FCC664] border-[#F59E0B]/50" },
  assigned: { label: "Assigned", cls: "bg-[#3A8FE0]/15 text-[#7DB8F2] border-[#3A8FE0]/50" },
  escalated: { label: "Escalated", cls: "bg-[#FF4D4F]/15 text-[#FF8A8C] border-[#FF4D4F]/70" },
  resolved: { label: "Resolved", cls: "bg-[#22C55E]/15 text-[#6EE7A0] border-[#22C55E]/50" },
  closed: { label: "Closed", cls: "bg-white/5 text-[#93A3CC] border-white/15" },
};
export const STATUS_TAG = {
  live: { label: "LIVE DATA", cls: "bg-[#22C55E]/15 text-[#6EE7A0] border-[#22C55E]/40" },
  partial: { label: "PARTIAL", cls: "bg-[#F59E0B]/15 text-[#FCC664] border-[#F59E0B]/40" },
  planned: { label: "PLANNED", cls: "bg-white/5 text-[#93A3CC] border-white/15" },
};

export const Chip = ({ cls, children, title }) => (
  <span title={title} className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-bold leading-none whitespace-nowrap ${cls}`}>{children}</span>
);

// Short beep for new SOS alerts (needs one tap on "Sound on" first, as browsers require)
let audioCtx = null;
export const enableSound = () => {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return true;
  } catch (e) { return false; }
};
export const beep = () => {
  if (!audioCtx) return;
  try {
    [0, 0.35].forEach((offset) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = "square"; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime + offset);
      g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + offset + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + offset + 0.25);
      o.connect(g).connect(audioCtx.destination);
      o.start(audioCtx.currentTime + offset); o.stop(audioCtx.currentTime + offset + 0.3);
    });
  } catch (e) { /* noop */ }
};

// True on phone-width screens (tables switch to cards)
export const useNarrow = (px = 767) => {
  const q = `(max-width: ${px}px)`;
  const [narrow, setNarrow] = useState(() => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(q).matches : false));
  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener ? m.addEventListener("change", on) : m.addListener(on);
    return () => { m.removeEventListener ? m.removeEventListener("change", on) : m.removeListener(on); };
  }, [q]);
  return narrow;
};

// Excel-friendly CSV download (UTF-8 BOM so Hindi names and ₹ show correctly in Excel).
// Every export is written to the audit log first, because it can contain personal data.
export async function exportCsv(name, headers, rows, what) {
  try { await adminApi("/admin/export-log", { method: "POST", body: { what, rows: rows.length } }); } catch (e) { /* still allow the download */ }
  const cell = (v) => {
    const s = v == null ? "" : String(v);
    // Stop spreadsheet formulas sneaking in through names or notes
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const csv = "﻿" + [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
