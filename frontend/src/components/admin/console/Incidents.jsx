import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Search, Download, X, Phone, MapPin, Navigation, Loader2, Radio, CheckCircle2, UserPlus, ArrowUpCircle, RotateCcw, MessageSquarePlus, ShieldCheck, BatteryMedium } from "lucide-react";
import { toast } from "sonner";
import { adminApi } from "../../../lib/adminAuth";
import { usePoll, useTick, dur, fmtTime, sinceText, Chip, PRIORITY_STYLE, STATUS_STYLE, useNarrow, exportCsv } from "./util";

import { MAP_STYLE_URL as STYLE_URL, applyNightTheme } from "../../../lib/mapTheme";
const PRIO_HEX = { P0: "#FF4D4F", P1: "#F97316", P2: "#F59E0B", P3: "#3A8FE0", P4: "#7484AE" };

// Where the SOS was pressed, when not inside the app itself
const SOURCE_LABEL = { notification: "from the notification bar", orb: "from the floating orb", widget: "from the home-screen widget" };

export const PriorityChip = ({ p }) => <Chip cls={PRIORITY_STYLE[p] || PRIORITY_STYLE.P4} title={`Priority ${p}`}>{p}</Chip>;
export const StatusChip = ({ s }) => {
  const st = STATUS_STYLE[s] || STATUS_STYLE.closed;
  return <Chip cls={st.cls}>{st.label}</Chip>;
};

const LocCell = ({ i }) => {
  if (i.user_safe) return <span className="text-[#6EE7A0]">User safe</span>;
  if (!i.has_location) return <span className="text-[#7484AE]">No location</span>;
  if (i.live) {
    const stale = (i.location_age_s ?? 0) > 120;
    return <span className={stale ? "text-[#FCC664]" : "text-[#6EE7A0]"}><Radio className="inline h-3 w-3 -mt-0.5" /> Live · {dur(i.location_age_s)}{stale ? " (stale)" : ""}</span>;
  }
  return <span className="text-[#93A3CC]">Last known · {dur(i.location_age_s)}</span>;
};

// ---------- incident table ----------
export const IncidentList = ({ view = "open", reason, onOpen, compact: compactProp = false, title = "incidents" }) => {
  const path = `/admin/incidents?view=${encodeURIComponent(view)}${reason ? `&reason=${reason}` : ""}`;
  const { data, error, updatedAt, reload } = usePoll(path, 10000);
  const [q, setQ] = useState("");
  useEffect(() => {
    window.addEventListener("jagdamba:incidents-changed", reload);
    return () => window.removeEventListener("jagdamba:incidents-changed", reload);
  }, [reload]);
  const narrow = useNarrow();
  const compact = compactProp || narrow;
  useTick(1000);
  const all = data?.incidents || [];
  const needle = q.trim().toLowerCase();
  const rows = !needle ? all : all.filter((i) =>
    [i.ref, i.name, i.area, i.assigned_to, i.reason_label, i.status, i.priority].some((v) => v && String(v).toLowerCase().includes(needle)));
  if (!data && !error) return <Loading />;
  if (error && !data) return <ErrorBox e={error} />;
  const download = () => exportCsv(`jagdamba-${title.replace(/\s+/g, "-").toLowerCase()}`,
    ["Ref", "Priority", "Status", "Type", "Person", "Area", "Raised", "Acknowledged by", "Assigned to", "Has location", "Contacts messaged"],
    rows.map((i) => [i.ref, i.priority, STATUS_STYLE[i.status]?.label || i.status, i.reason_label, i.name, i.area || "", fmtTime(i.created_at),
      i.acknowledged_by || "", i.assigned_to || "", i.has_location ? "Yes" : "No", i.contacts_total ? `${i.contacts_alerted}/${i.contacts_total}` : "None saved"]),
    `incidents:${view}`);
  return (
    <div className="space-y-2">
      {!compactProp && (
        <div className="flex items-center gap-2 flex-wrap">
          <label className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-[#7484AE]" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, ref, area, assignee" aria-label="Search incidents"
              className="w-full h-9 rounded-lg bg-[#0B1430] border border-[#78BEFF]/20 pl-8 pr-2 text-[13px] text-[#EEF4FF]" />
          </label>
          <button onClick={download} disabled={!rows.length} title="Download as a spreadsheet (opens in Excel). The download is logged."
            className="h-9 px-3 rounded-lg bg-white/5 border border-[#78BEFF]/20 text-[12px] font-semibold text-[#B4C2E6] inline-flex items-center gap-1.5 disabled:opacity-40">
            <Download className="h-4 w-4" /> Excel
          </button>
        </div>
      )}
      <div className="flex items-center justify-between text-[12px] text-[#93A3CC]">
        <span>{rows.length}{needle ? ` of ${all.length}` : ""} incident{rows.length !== 1 ? "s" : ""}{data.counts && !compact && ` · ${data.counts.open} open · ${data.counts.unacknowledged} unacknowledged`}</span>
        <Freshness updatedAt={updatedAt} error={error} />
      </div>
      {rows.length === 0 ? (
        <div className="rounded-xl border border-[#78BEFF]/15 bg-[#0B1430] p-8 text-center text-[14px] text-[#93A3CC]">{needle ? "Nothing matches your search." : "No incidents here right now."}</div>
      ) : compact ? (
        <ul className="space-y-2">
          {rows.map((i) => (
            <li key={i.id}>
              <button onClick={() => onOpen(i.id)} className={`w-full text-left rounded-xl border p-3 bg-[#0B1430] hover:bg-[#101C40] ${i.status === "new" ? "border-[#DC2626]/70" : "border-[#78BEFF]/15"}`}>
                <div className="flex items-center gap-2"><PriorityChip p={i.priority} /><StatusChip s={i.status} /><span className="text-[12px] text-[#93A3CC] ml-auto">{dur(i.age_s)} ago</span></div>
                <p className="text-[14px] font-semibold text-[#EEF4FF] mt-1.5">{i.name} · <span className="font-normal text-[#B4C2E6]">{i.reason_label}</span></p>
                <p className="text-[12px] mt-0.5 truncate"><LocCell i={i} />{i.area && <span className="text-[#7484AE]"> · {i.area}</span>}</p>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[#78BEFF]/15">
          <table className="w-full text-[13px] min-w-[860px]">
            <thead className="bg-[#0B1430] text-[#93A3CC] text-left">
              <tr>
                {["Priority", "Ref", "Status", "Type", "Person", "Area", "Raised", "Location", "Assigned to", "Contacts"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id} onClick={() => onOpen(i.id)} className={`border-t border-[#78BEFF]/10 cursor-pointer hover:bg-[#101C40] ${i.status === "new" ? "bg-[#DC2626]/10" : ""}`}>
                  <td className="px-3 py-2"><PriorityChip p={i.priority} /></td>
                  <td className="px-3 py-2 font-mono text-[12px] text-[#B4C2E6]">{i.ref}</td>
                  <td className="px-3 py-2"><StatusChip s={i.status} /></td>
                  <td className="px-3 py-2 text-[#B4C2E6]">{i.reason_label}</td>
                  <td className="px-3 py-2 text-[#EEF4FF] font-semibold">{i.name}</td>
                  <td className="px-3 py-2 text-[#B4C2E6] max-w-[200px] truncate" title={i.area || ""}>{i.area || "–"}</td>
                  <td className="px-3 py-2 text-[#B4C2E6] whitespace-nowrap" title={fmtTime(i.created_at)}>{dur(i.age_s)} ago</td>
                  <td className="px-3 py-2 whitespace-nowrap"><LocCell i={i} /></td>
                  <td className="px-3 py-2 text-[#B4C2E6] max-w-[180px] truncate">{i.assigned_to || "–"}</td>
                  <td className="px-3 py-2 text-[#B4C2E6] whitespace-nowrap">{i.contacts_total ? `${i.contacts_alerted}/${i.contacts_total} messaged` : "None saved"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

// ---------- small map of one incident ----------
const IncidentMap = ({ d }) => {
  const el = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const [failed, setFailed] = useState(false);
  const last = d.last_location;
  useEffect(() => {
    if (!last || !el.current) return;
    const ll = [last.lng, last.lat];
    const line = { type: "Feature", geometry: { type: "LineString", coordinates: (d.trail || []).map((p) => [p.lng, p.lat]) } };
    if (!map.current) {
      map.current = new maplibregl.Map({ container: el.current, style: STYLE_URL, center: ll, zoom: 15.5, attributionControl: { compact: true } });
      applyNightTheme(map.current);
      map.current.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
      const t = setTimeout(() => { if (!map.current?.isStyleLoaded()) setFailed(true); }, 12000);
      map.current.on("load", () => {
        clearTimeout(t); setFailed(false);
        map.current.addSource("trail", { type: "geojson", data: line });
        map.current.addLayer({ id: "trail", type: "line", source: "trail", paint: { "line-color": "#DC2626", "line-width": 4, "line-opacity": 0.6 } });
      });
      marker.current = new maplibregl.Marker({ color: "#DC2626" }).setLngLat(ll).addTo(map.current);
    } else {
      marker.current.setLngLat(ll);
      map.current.getSource?.("trail")?.setData(line);
    }
  }, [last, d.trail]);
  useEffect(() => () => { map.current?.remove(); map.current = null; }, []);
  if (!last) return <div className="h-[220px] rounded-xl bg-[#02050F] border border-[#78BEFF]/15 flex items-center justify-center text-[13px] text-[#93A3CC]">No location received</div>;
  return (
    <div className="relative h-[240px] rounded-xl overflow-hidden border border-[#78BEFF]/15 bg-[#02050F]">
      <div ref={el} className={`absolute inset-0 ${failed ? "invisible" : ""}`} />
      {failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4">
          <MapPin className="h-6 w-6 text-[#DC2626]" />
          <p className="text-[13px] text-[#93A3CC] mt-1">Map couldn't load. Last position:</p>
          <p className="text-[15px] font-bold tabular-nums select-all">{last.lat.toFixed(5)}, {last.lng.toFixed(5)}</p>
        </div>
      )}
    </div>
  );
};

// ---------- case detail panel ----------
export const IncidentDetail = ({ id, onClose }) => {
  const { data: d, error, updatedAt, reload } = usePoll(`/admin/incidents/${id}`, 10000);
  const { data: team } = usePoll("/admin/assignees", 120000);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState("");
  const [closing, setClosing] = useState(null); // resolve | close
  const [closeText, setCloseText] = useState("");
  const [assignee, setAssignee] = useState("");
  useTick(1000);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const act = async (action, extra = {}) => {
    setBusy(action);
    try {
      await adminApi(`/admin/incidents/${id}/action`, { method: "POST", body: { action, ...extra } });
      await reload();
      window.dispatchEvent(new Event("jagdamba:incidents-changed")); // refresh badges and lists now
      return true;
    } catch (e) { toast.error(e.message); return false; } finally { setBusy(null); }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <aside className="h-full w-full max-w-[560px] bg-[#060B1C] border-l border-[#78BEFF]/20 overflow-y-auto" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Incident details">
        <div className="sticky top-0 z-10 bg-[#060B1C]/95 backdrop-blur px-4 py-3 border-b border-[#78BEFF]/15 flex items-center gap-2">
          <div className="min-w-0">
            <p className="text-[12px] text-[#93A3CC]">Incident <span className="font-mono">{d?.ref || "…"}</span></p>
            <div className="flex items-center gap-2 mt-0.5">{d && <><PriorityChip p={d.priority} /><StatusChip s={d.status} /></>}<Freshness updatedAt={updatedAt} error={error} /></div>
          </div>
          <button onClick={onClose} aria-label="Close panel" className="ml-auto h-9 w-9 rounded-full hover:bg-white/10 flex items-center justify-center text-[#B4C2E6]"><X className="h-5 w-5" /></button>
        </div>
        {!d && !error && <Loading />}
        {error && !d && <div className="p-4"><ErrorBox e={error} /></div>}
        {d && (
          <div className="p-4 space-y-4">
            <section>
              <h3 className="text-[20px] font-extrabold text-[#EEF4FF]">{d.name}</h3>
              <p className="text-[13px] text-[#B4C2E6]">{d.reason_label}{SOURCE_LABEL[d.source] ? ` · ${SOURCE_LABEL[d.source]}` : ""} · raised {fmtTime(d.created_at)} ({dur(d.age_s)} ago)</p>
              <div className="flex flex-wrap gap-2 mt-3">
                {d.phone ? (
                  <a href={`tel:${d.phone}`} className="h-10 px-4 rounded-xl bg-[#DC2626] text-white text-[14px] font-bold inline-flex items-center gap-2"><Phone className="h-4 w-4" /> Call {d.phone}</a>
                ) : <span className="h-10 px-3 rounded-xl border border-white/15 text-[13px] text-[#93A3CC] inline-flex items-center">No phone number saved</span>}
                {d.last_location && (
                  <a href={`https://www.google.com/maps/search/?api=1&query=${d.last_location.lat},${d.last_location.lng}`} target="_blank" rel="noreferrer"
                    className="h-10 px-4 rounded-xl bg-white/10 text-white text-[14px] font-semibold inline-flex items-center gap-2"><Navigation className="h-4 w-4" /> Open in Maps</a>
                )}
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className={d.live ? "text-[#6EE7A0] font-semibold" : "text-[#93A3CC]"}>
                  <Radio className="inline h-3.5 w-3.5 -mt-0.5" /> {d.user_safe ? `User marked safe ${fmtTime(d.user_safe_at)}` : d.live ? "Sharing live location" : "Not sharing live location"}
                </span>
                {d.last_location && <span className="text-[#93A3CC]">Updated {dur(Math.round((Date.now() - new Date(d.last_location.at)) / 1000))} ago · ±{Math.round(d.last_location.accuracy || 0)} m{d.battery != null && <> · <BatteryMedium className="inline h-3.5 w-3.5 -mt-0.5" /> {d.battery}%</>}</span>}
              </div>
              <IncidentMap d={d} />
              {d.area && <p className="text-[12px] text-[#93A3CC]">Near {d.area} (when raised){d.nearest_police && ` · Nearest police: ${d.nearest_police.name} (${d.nearest_police.distance_m} m${d.nearest_police.phone ? `, ${d.nearest_police.phone}` : ""})`}</p>}
            </section>

            {/* Actions */}
            <section className="rounded-xl border border-[#78BEFF]/15 bg-[#0B1430] p-3 space-y-3">
              <div className="flex flex-wrap gap-2">
                {d.status === "new" && <ActBtn onClick={() => act("acknowledge")} busy={busy === "acknowledge"} icon={CheckCircle2} primary>Acknowledge</ActBtn>}
                {d.open && <ActBtn onClick={() => act("escalate")} busy={busy === "escalate"} icon={ArrowUpCircle} danger>Escalate</ActBtn>}
                {d.open && <ActBtn onClick={() => { setClosing("resolve"); setCloseText(""); }} icon={ShieldCheck}>Resolve</ActBtn>}
                {d.status === "resolved" && <ActBtn onClick={() => { setClosing("close"); setCloseText(d.resolution || ""); }} icon={CheckCircle2}>Close case</ActBtn>}
                {!d.open && <ActBtn onClick={() => act("reopen")} busy={busy === "reopen"} icon={RotateCcw}>Reopen</ActBtn>}
              </div>
              {closing && (
                <div className="space-y-2">
                  <label className="text-[12px] text-[#93A3CC]" htmlFor="close-text">{closing === "resolve" ? "What happened? (required)" : "Closing note (required)"}</label>
                  <textarea id="close-text" value={closeText} onChange={(e) => setCloseText(e.target.value)} rows={2} maxLength={2000}
                    className="w-full rounded-lg bg-[#02050F] border border-[#78BEFF]/25 p-2 text-[14px] text-[#EEF4FF] focus:outline-none focus:border-[#56E6FF]" />
                  <div className="flex gap-2">
                    <ActBtn primary busy={busy === closing} onClick={async () => { if (await act(closing, { text: closeText })) setClosing(null); }}>{closing === "resolve" ? "Mark resolved" : "Close case"}</ActBtn>
                    <ActBtn onClick={() => setClosing(null)}>Cancel</ActBtn>
                  </div>
                </div>
              )}
              <div className="grid grid-cols-[1fr_auto] gap-2 items-center">
                <select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assign to"
                  className="h-9 rounded-lg bg-[#02050F] border border-[#78BEFF]/25 px-2 text-[13px] text-[#EEF4FF]">
                  <option value="">{d.assigned_to ? `Assigned to ${d.assigned_to}` : "Assign to…"}</option>
                  {(team?.assignees || []).map((e) => <option key={e} value={e}>{e}</option>)}
                </select>
                <ActBtn icon={UserPlus} busy={busy === "assign"} onClick={async () => { if (assignee && await act("assign", { assignee })) setAssignee(""); }}>Assign</ActBtn>
                <select value={d.priority} onChange={(e) => act("priority", { priority: e.target.value })} aria-label="Priority"
                  className="h-9 rounded-lg bg-[#02050F] border border-[#78BEFF]/25 px-2 text-[13px] text-[#EEF4FF]">
                  {["P0", "P1", "P2", "P3", "P4"].map((p) => <option key={p} value={p}>Priority {p}{p === "P0" ? " (critical)" : ""}</option>)}
                </select>
                <span className="text-[11px] text-[#7484AE]">Changes are logged</span>
              </div>
              <div className="flex gap-2">
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} placeholder="Add a note (e.g. called user, no answer)" aria-label="Add a note"
                  className="flex-1 rounded-lg bg-[#02050F] border border-[#78BEFF]/25 p-2 text-[14px] text-[#EEF4FF] focus:outline-none focus:border-[#56E6FF]" />
                <ActBtn icon={MessageSquarePlus} busy={busy === "note"} onClick={async () => { if (note.trim() && await act("note", { text: note })) setNote(""); }}>Add</ActBtn>
              </div>
            </section>

            <section>
              <h4 className="text-[13px] font-bold text-[#EEF4FF] mb-2">Trusted contacts</h4>
              {d.contacts.length === 0 ? <p className="text-[13px] text-[#93A3CC]">The user has no trusted contacts saved.</p> : (
                <ul className="space-y-1.5">
                  {d.contacts.map((c, i) => (
                    <li key={i} className="flex items-center gap-2 text-[13px]">
                      <span className="text-[#EEF4FF] font-semibold">{c.name}</span>
                      <a href={`tel:${c.phone}`} className="text-[#56E6FF]">{c.phone}</a>
                      <span className={`ml-auto text-[12px] ${c.status === "sent" ? "text-[#6EE7A0]" : c.status === "failed" ? "text-[#FF8A8C]" : "text-[#93A3CC]"}`}>
                        {c.status === "sent" ? "Messaged" : c.status === "failed" ? "Message failed" : "Not messaged (SMS off)"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section>
              <h4 className="text-[13px] font-bold text-[#EEF4FF] mb-2">Timeline</h4>
              <ol className="border-l border-[#78BEFF]/20 ml-1.5 space-y-3">
                {[...d.timeline].reverse().map((t, i) => (
                  <li key={i} className="pl-4 relative">
                    <span className="absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full bg-[#56E6FF]" />
                    <p className="text-[13px] text-[#EEF4FF]">{t.text || t.action}</p>
                    <p className="text-[11px] text-[#7484AE]">{fmtTime(t.at)} · {t.by}</p>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )}
      </aside>
    </div>
  );
};

// ---------- Live operations: open incidents + map ----------
export const LiveOps = ({ onOpen }) => {
  const { data } = usePoll("/admin/incidents?view=open", 10000);
  const el = useRef(null);
  const map = useRef(null);
  const markers = useRef([]);
  const [failed, setFailed] = useState(false);
  const pts = (data?.incidents || []).filter((i) => i.location);

  useEffect(() => {
    if (!el.current || map.current) return;
    map.current = new maplibregl.Map({ container: el.current, style: STYLE_URL, center: [78.9, 21.5], zoom: 4, attributionControl: { compact: true } });
    applyNightTheme(map.current);
    map.current.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    const t = setTimeout(() => { if (!map.current?.isStyleLoaded()) setFailed(true); }, 12000);
    map.current.on("load", () => { clearTimeout(t); setFailed(false); });
    return () => { map.current?.remove(); map.current = null; };
  }, []);

  const fitted = useRef(false);
  useEffect(() => {
    if (!map.current) return;
    markers.current.forEach((m) => m.remove());
    markers.current = pts.map((i) => {
      const elm = document.createElement("button");
      elm.setAttribute("aria-label", `Incident ${i.ref}, ${i.name}`);
      elm.style.cssText = `background:${PRIO_HEX[i.priority] || "#DC2626"};color:#fff;border:2px solid #fff;border-radius:12px;padding:2px 6px;font:700 11px system-ui;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.5)`;
      elm.textContent = `${i.priority} · ${i.name.split(" ")[0]}`;
      elm.onclick = () => onOpen(i.id);
      return new maplibregl.Marker({ element: elm }).setLngLat([i.location.lng, i.location.lat]).addTo(map.current);
    });
    if (pts.length && !fitted.current) {
      const b = new maplibregl.LngLatBounds();
      pts.forEach((i) => b.extend([i.location.lng, i.location.lat]));
      map.current.fitBounds(b, { padding: 60, maxZoom: 14, duration: 0 });
      fitted.current = true;
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="grid lg:grid-cols-[380px_1fr] gap-4">
      <div className="lg:max-h-[calc(100vh-170px)] lg:overflow-y-auto pr-1">
        <IncidentList view="open" onOpen={onOpen} compact />
      </div>
      <div className="relative h-[360px] lg:h-[calc(100vh-170px)] rounded-xl overflow-hidden border border-[#78BEFF]/15 bg-[#02050F]">
        <div ref={el} className={`absolute inset-0 ${failed ? "invisible" : ""}`} />
        {failed && (
          <div className="absolute inset-0 overflow-y-auto p-4">
            <p className="text-[13px] text-[#93A3CC] mb-2">The map couldn't load. Open incidents with a location:</p>
            <ul className="space-y-1 text-[13px]">
              {pts.map((i) => <li key={i.id}><button onClick={() => onOpen(i.id)} className="text-[#56E6FF]">{i.priority} · {i.name}</button> <span className="tabular-nums text-[#B4C2E6]">{i.location.lat.toFixed(4)}, {i.location.lng.toFixed(4)}</span></li>)}
            </ul>
          </div>
        )}
        <div className="absolute bottom-2 left-2 rounded-lg bg-black/60 px-2 py-1 text-[11px] text-white/90">{pts.length} open incident{pts.length !== 1 ? "s" : ""} with a location</div>
      </div>
    </div>
  );
};

// ---------- shared bits ----------
const ActBtn = ({ onClick, busy, icon: Icon, primary, danger, children }) => (
  <button onClick={onClick} disabled={busy}
    className={`h-9 px-3 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-60 ${primary ? "bg-[#56E6FF] text-[#02050F]" : danger ? "bg-[#DC2626]/20 text-[#FF8A8C] border border-[#DC2626]/50" : "bg-white/10 text-[#EEF4FF]"}`}>
    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : Icon && <Icon className="h-4 w-4" />} {children}
  </button>
);

export const Freshness = ({ updatedAt, error }) => {
  useTick(1000);
  const age = updatedAt ? (Date.now() - updatedAt) / 1000 : null;
  if (error) return <span className="text-[11px] text-[#FCC664]" title={error.message}>⚠ Connection problem · data from {sinceText(updatedAt)}</span>;
  if (age == null) return null;
  return <span className={`text-[11px] ${age > 60 ? "text-[#FCC664]" : "text-[#7484AE]"}`}>{age > 60 ? "⚠ Stale · " : ""}Updated {sinceText(updatedAt)}</span>;
};

export const Loading = () => (
  <div className="flex flex-col items-center py-14 text-center">
    <Loader2 className="h-6 w-6 text-[#56E6FF] animate-spin" />
    <p className="text-[12px] text-[#93A3CC] mt-2">Loading… (up to a minute if the server was asleep)</p>
  </div>
);
export const ErrorBox = ({ e }) => (
  <div className="rounded-xl border border-[#FF4D4F]/40 bg-[#FF4D4F]/10 p-4 text-[13px] text-[#FFB3B4]">{e?.status === 403 ? "You don't have access to this section." : e?.message || "Something went wrong."}</div>
);
