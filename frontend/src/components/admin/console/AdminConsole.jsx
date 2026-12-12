import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toaster } from "sonner";
import { Menu, X, LogOut, ArrowLeft, Bell, BellOff, ChevronDown, ChevronRight, Loader2, Search } from "lucide-react";
import FlatEmblem from "../../brand/FlatEmblem";
import { adminApi, getAdminConfig, getAdminToken, adminSignOut, setAdminHint } from "../../../lib/adminAuth";
import { SignIn, UsersPanel, PaymentsPanel, TeamPanel, DailyBars } from "../AdminScreen";
import { NAV, ALL_ITEMS, findItem, canSee, landingFor } from "./nav";
import { usePoll, useTick, dur, fmtTime, Chip, STATUS_TAG, enableSound, beep, exportCsv } from "./util";
import { IncidentList, IncidentDetail, LiveOps, Freshness, Loading, ErrorBox } from "./Incidents";
import Handover from "./Handover";

// JAGDAMBA Integrated Safety Command & Control Centre: one web app, role-based menus.
// Every screen is tagged LIVE DATA / PARTIAL / PLANNED so nobody mistakes a plan for a feature.

const num = new Intl.NumberFormat("en-IN");
const SOUND_KEY = "jagdamba_console_sound";
const readSound = () => { try { return localStorage.getItem(SOUND_KEY) === "on"; } catch (e) { return false; } };
const writeSound = (on) => { try { localStorage.setItem(SOUND_KEY, on ? "on" : "off"); } catch (e) { /* noop */ } };
const readHash = () => (typeof window !== "undefined" ? window.location.hash.replace(/^#\/?/, "") : "");

// ---------- Executive dashboard ----------
const Kpi = ({ label, value, sub, tone, onClick }) => (
  <button onClick={onClick} disabled={!onClick}
    className={`text-left rounded-xl border p-4 bg-[#0B1430] min-w-0 ${tone === "alert" ? "border-[#DC2626]/70 bg-[#DC2626]/10" : tone === "warn" ? "border-[#F59E0B]/50" : "border-[#78BEFF]/15"} ${onClick ? "hover:bg-[#101C40]" : ""}`}>
    <p className="text-[12px] text-[#93A3CC]">{label}</p>
    <p className="text-[28px] font-extrabold text-[#EEF4FF] tabular-nums leading-tight mt-0.5">{value}</p>
    {sub && <p className="text-[11px] text-[#7484AE] mt-0.5">{sub}</p>}
  </button>
);

const Dashboard = ({ me, go }) => {
  const { data, error, updatedAt } = usePoll("/admin/overview", 15000);
  if (!data && !error) return <Loading />;
  if (error && !data) return <ErrorBox e={error} />;
  const inc = data.incidents;
  const sys = data.system;
  return (
    <div className="space-y-5">
      <div className="flex justify-end"><Freshness updatedAt={updatedAt} error={error} /></div>
      {inc && (
        <section>
          <h2 className="text-[13px] font-bold text-[#93A3CC] uppercase tracking-wide mb-2">Live operations</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Kpi label="Unacknowledged SOS" value={num.format(inc.unacknowledged)} tone={inc.unacknowledged ? "alert" : null}
              sub={inc.oldest_unacknowledged_s != null ? `Oldest waiting ${dur(inc.oldest_unacknowledged_s)}` : "None waiting"} onClick={() => go("inc-unack")} />
            <Kpi label="Critical alerts" value={num.format(inc.critical)} tone={inc.critical ? "alert" : null} sub="Waiting >2 min, escalated or P0" onClick={() => go("critical")} />
            <Kpi label="Open incidents" value={num.format(inc.open)} sub={`${inc.escalated} escalated`} onClick={() => go("live-ops")} />
            <Kpi label="Sharing live location" value={num.format(inc.live_locations)} onClick={() => go("beacon")} />
            <Kpi label="SOS today" value={num.format(inc.sos_today)} sub={`${inc.by_reason_today.sos} SOS · ${inc.by_reason_today.missed_checkin} missed check-in · ${inc.by_reason_today.crash} crash`} onClick={() => go("inc-history")} />
            <Kpi label="Resolved / closed today" value={num.format(inc.resolved_today)} onClick={() => go("inc-resolved")} />
            <Kpi label="Median time to acknowledge" value={inc.median_ack_s_7d != null ? dur(inc.median_ack_s_7d) : "–"} sub={`Last 7 days · ${inc.acknowledged_7d} acknowledged`} />
            {data.users && <Kpi label="Registered users" value={num.format(data.users.registered)} sub={`${num.format(data.users.active_day)} active today`} onClick={() => go("um-accounts")} />}
          </div>
        </section>
      )}
      {!inc && data.users && (
        <div className="grid grid-cols-2 gap-3">
          <Kpi label="Registered users" value={num.format(data.users.registered)} onClick={() => go("um-accounts")} />
          <Kpi label="Active today" value={num.format(data.users.active_day)} />
        </div>
      )}
      <div className="grid lg:grid-cols-[minmax(0,560px)_1fr] gap-5 items-start">
      {inc && <DailyBars title="SOS alerts per day" series={inc.daily_30d} unit="alerts" unitOne="alert" />}
      <section>
        <h2 className="text-[13px] font-bold text-[#93A3CC] uppercase tracking-wide mb-2">System</h2>
        <div className="flex flex-wrap gap-2">
          <SysChip ok={sys.database} label="Database" />
          <SysChip ok={sys.twilio_sms} label="SMS sending" offText="off" />
          <SysChip ok={sys.twilio_whatsapp} label="WhatsApp sending" offText="off" />
          <SysChip ok={sys.assistant} label="Assistant" offText="off" />
          <button onClick={() => go("system-overview")} className="text-[12px] text-[#56E6FF]">System details →</button>
        </div>
        {(!sys.twilio_sms && !sys.twilio_whatsapp) && (
          <p className="text-[12px] text-[#FCC664] mt-2">⚠ SMS/WhatsApp sending is off: SOS alerts reach this console, but trusted contacts are only messaged if the user taps WhatsApp on their phone.</p>
        )}
      </section>
      </div>
      <p className="text-[11px] text-[#7484AE]">Counts cover the last 30 days. "Today" uses Indian Standard Time. Figures are live from the server, not predictions.</p>
    </div>
  );
};

const SysChip = ({ ok, label, offText = "problem" }) => (
  <Chip cls={ok ? "bg-[#22C55E]/15 text-[#6EE7A0] border-[#22C55E]/40" : "bg-[#F59E0B]/15 text-[#FCC664] border-[#F59E0B]/40"}>{ok ? "●" : "○"} {label}: {ok ? "OK" : offText}</Chip>
);

// ---------- System health ----------
const SystemHealth = () => {
  const { data, error, updatedAt } = usePoll("/admin/system", 30000);
  if (!data && !error) return <Loading />;
  if (error && !data) return <ErrorBox e={error} />;
  const I = data.integrations;
  const rows = [
    ["API server", data.api, `Running for ${dur(data.uptime_s)} (since ${fmtTime(data.server_started_at)})`],
    ["Database", data.database.ok, data.database.ok ? `Responding in ${data.database.latency_ms} ms` : "Not responding"],
    ["SMS sending (Twilio)", I.sms, I.sms ? "Configured" : "Off: no SMS credentials on the server"],
    ["WhatsApp sending (Twilio)", I.whatsapp, I.whatsapp ? "Configured" : "Off"],
    ["Assistant (Gemini)", I.assistant, I.assistant ? "Configured" : "Off"],
    ["Admin Google sign-in", I.google_sign_in, I.google_sign_in ? "Configured" : "Off"],
    ["Map & places data (OpenStreetMap)", I.maps_data, "Public services, not monitored yet"],
  ];
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Freshness updatedAt={updatedAt} error={error} /></div>
      <div className="rounded-xl border border-[#78BEFF]/15 overflow-hidden">
        <table className="w-full text-[14px]">
          <tbody>
            {rows.map(([n, ok, d]) => (
              <tr key={n} className="border-t first:border-t-0 border-[#78BEFF]/10">
                <td className="px-4 py-3 text-[#EEF4FF] font-semibold">{n}</td>
                <td className="px-4 py-3"><Chip cls={ok ? "bg-[#22C55E]/15 text-[#6EE7A0] border-[#22C55E]/40" : "bg-[#F59E0B]/15 text-[#FCC664] border-[#F59E0B]/40"}>{ok ? "OK" : "Off"}</Chip></td>
                <td className="px-4 py-3 text-[#B4C2E6]">{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-[#7484AE]">Not yet monitored: uptime history, backups, disaster recovery, telephony. See the Planned screens in this menu.</p>
    </div>
  );
};

// ---------- Audit log ----------
const ACTION_LABEL = {
  view_incident: "Opened incident", add_admin: "Added admin", update_admin: "Changed admin access", remove_admin: "Removed admin",
  incident_acknowledge: "Acknowledged incident", incident_assign: "Assigned incident", incident_note: "Added note",
  incident_escalate: "Escalated incident", incident_priority: "Changed priority", incident_resolve: "Resolved incident",
  incident_close: "Closed incident", incident_reopen: "Reopened incident",
  export: "Downloaded spreadsheet", handover: "Wrote shift handover",
};
const AuditLog = ({ view }) => {
  const [q, setQ] = useState("");
  const { data, error, updatedAt } = usePoll(`/admin/audit${view ? `?action=${view}` : ""}`, 30000);
  if (!data && !error) return <Loading />;
  if (error && !data) return <ErrorBox e={error} />;
  const rows = data.entries.filter((e) => !q || JSON.stringify(e).toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <label className="relative flex-1 max-w-sm">
          <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-[#7484AE]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by person, action or incident" aria-label="Search the log"
            className="w-full h-9 rounded-lg bg-[#0B1430] border border-[#78BEFF]/20 pl-8 pr-2 text-[13px] text-[#EEF4FF]" />
        </label>
        <button disabled={!rows.length} title="Download as a spreadsheet (opens in Excel)"
          onClick={() => exportCsv(view === "data_access" ? "jagdamba-data-access" : "jagdamba-activity-log", ["When", "Who", "What", "Target", "Details"],
            rows.map((e) => [fmtTime(e.at), e.actor, ACTION_LABEL[e.action] || e.action, e.target, e.detail?.text || (e.detail?.rows != null ? `${e.detail.rows} rows` : "")]), `audit:${view || "all"}`)}
          className="h-9 px-3 rounded-lg bg-white/5 border border-[#78BEFF]/20 text-[12px] font-semibold text-[#B4C2E6] disabled:opacity-40">Excel</button>
        <Freshness updatedAt={updatedAt} error={error} />
      </div>
      <div className="overflow-x-auto rounded-xl border border-[#78BEFF]/15">
        <table className="w-full text-[13px] min-w-[640px]">
          <thead className="bg-[#0B1430] text-[#93A3CC] text-left"><tr>{["When", "Who", "What", "Target", "Details"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-[#93A3CC]">Nothing logged yet.</td></tr>}
            {rows.map((e, i) => (
              <tr key={i} className="border-t border-[#78BEFF]/10">
                <td className="px-3 py-2 text-[#B4C2E6] whitespace-nowrap">{fmtTime(e.at)}</td>
                <td className="px-3 py-2 text-[#EEF4FF]">{e.actor}</td>
                <td className="px-3 py-2 text-[#EEF4FF]">{ACTION_LABEL[e.action] || e.action}</td>
                <td className="px-3 py-2 font-mono text-[12px] text-[#B4C2E6]">{e.target}</td>
                <td className="px-3 py-2 text-[#93A3CC] max-w-[320px] truncate" title={e.detail ? JSON.stringify(e.detail) : ""}>{e.detail?.text || (e.detail?.sections ? `Access: ${e.detail.sections.join(", ")}` : "")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ---------- data screens reused from the first console ----------
const SummaryScreen = ({ path, render }) => {
  const { data, error, updatedAt } = usePoll(path, 60000);
  if (!data && !error) return <Loading />;
  if (error && !data) return <ErrorBox e={error} />;
  return <div className="space-y-3 max-w-[900px]"><div className="flex justify-end"><Freshness updatedAt={updatedAt} error={error} /></div>{render(data)}</div>;
};

// ---------- planned screens ----------
const Planned = ({ item }) => (
  <div className="max-w-[720px] rounded-xl border border-[#78BEFF]/15 bg-[#0B1430] p-6">
    <Chip cls={STATUS_TAG.planned.cls}>{STATUS_TAG.planned.label}</Chip>
    <h2 className="text-[20px] font-bold text-[#EEF4FF] mt-3">{item.label}</h2>
    <p className="text-[14px] text-[#B4C2E6] mt-2">This screen is part of the command-centre plan (SRS, {item.group}) but isn't built yet. No numbers are shown here, so nothing on it can be mistaken for real data.</p>
    <p className="text-[13px] text-[#93A3CC] mt-4 font-semibold">What it needs first</p>
    <p className="text-[14px] text-[#EEF4FF] mt-1">{item.needs}</p>
  </div>
);

// ---------- screen router ----------
const Screen = ({ item, me, go, openIncident }) => {
  if (!item) return null;
  if (!canSee(item, me.sections)) return <ErrorBox e={{ status: 403 }} />;
  if (item.status === "planned") return <Planned item={item} />;
  switch (item.screen) {
    case "dashboard": return <Dashboard me={me} go={go} />;
    case "liveops": return <LiveOps onOpen={openIncident} />;
    case "incidents": return <IncidentList key={`${item.view}-${item.reason || ""}`} view={item.view} reason={item.reason} onOpen={openIncident} title={item.label} />;
    case "handover": return <Handover onOpen={openIncident} />;
    case "system": return <SystemHealth />;
    case "audit": return <AuditLog key={item.view || "all"} view={item.view} />;
    case "users":
    case "regions": return <SummaryScreen path="/admin/users-summary" render={(u) => <UsersPanel u={u} />} />;
    case "payments": return <SummaryScreen path="/admin/payments-summary" render={(p) => <PaymentsPanel p={p} />} />;
    case "team": return <div className="max-w-[720px]"><TeamPanel /></div>;
    default: return <Planned item={item} />;
  }
};

// ---------- sidebar ----------
const Sidebar = ({ me, current, go, counts, onClose }) => {
  const [open, setOpen] = useState(() => new Set([findItem(current)?.groupId || "command", "incidents"]));
  const toggle = (id) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const badge = (item) => {
    if (!counts || item.screen !== "incidents" && item.screen !== "liveops") return null;
    const v = item.screen === "liveops" ? counts.open : item.id === "critical" ? counts.critical :
      { "inc-new": counts.new, "inc-unack": counts.unacknowledged, "inc-escalated": counts.escalated, "beacon": counts.live, "inc-assigned": counts.assigned, "inc-active": counts.active }[item.id];
    if (!v) return null;
    const red = ["critical", "inc-new", "inc-unack"].includes(item.id);
    return <span className={`ml-auto min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center ${red ? "bg-[#DC2626] text-white" : "bg-white/10 text-[#B4C2E6]"}`}>{v}</span>;
  };
  return (
    <nav aria-label="Console menu" className="h-full overflow-y-auto py-3 console-scroll">
      {NAV.map((g) => {
        const items = g.items.filter((i) => canSee(i, me.sections));
        if (!items.length) return null;
        const Icon = g.icon;
        const isOpen = open.has(g.id);
        const liveCount = items.filter((i) => i.status !== "planned").length;
        return (
          <div key={g.id} className="px-2">
            <button onClick={() => toggle(g.id)} aria-expanded={isOpen}
              className="w-full flex items-center gap-2 px-2 py-2 rounded-lg text-[13px] font-semibold text-[#B4C2E6] hover:bg-white/5">
              <Icon className="h-4 w-4 shrink-0 text-[#56E6FF]" />
              <span className="truncate text-left flex-1">{g.label}</span>
              {liveCount === 0 && <span className="text-[10px] text-[#7484AE]">planned</span>}
              {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {isOpen && (
              <ul className="ml-6 mb-1 border-l border-[#78BEFF]/10">
                {items.map((i) => (
                  <li key={i.id}>
                    <button onClick={() => { go(i.id); onClose?.(); }} aria-current={current === i.id ? "page" : undefined}
                      className={`w-full flex items-center gap-2 pl-3 pr-2 py-1.5 text-[13px] text-left rounded-r-lg ${current === i.id ? "bg-[#56E6FF]/10 text-[#EEF4FF] border-l-2 border-[#56E6FF] -ml-px" : i.status === "planned" ? "text-[#5E6E98] hover:text-[#93A3CC]" : "text-[#B4C2E6] hover:bg-white/5"}`}>
                      <span className="truncate">{i.label}</span>
                      {badge(i)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
};

// ---------- console ----------
const AdminConsole = ({ onExit }) => {
  const [stage, setStage] = useState("loading"); // loading | setup | signin | ready | error
  const [config, setConfig] = useState(null);
  const [me, setMe] = useState(null);
  const [message, setMessage] = useState(null);
  const [current, setCurrent] = useState(readHash());
  const [incidentId, setIncidentId] = useState(null);
  const [navOpen, setNavOpen] = useState(false);
  const [sound, setSound] = useState(readSound);
  useTick(5000);

  useEffect(() => { document.title = "Jagdamba Command Centre"; }, []);

  const loadMe = useCallback(async () => {
    try {
      const m = await adminApi("/admin/me");
      setMe(m); setAdminHint(m); setMessage(null);
      setCurrent((c) => (c && findItem(c) && canSee(findItem(c), m.sections) ? c : landingFor(m)));
      setStage("ready");
    } catch (e) {
      if (e.status === 401) { setStage("signin"); return; }
      if (e.status === 403) {
        await adminSignOut();
        setMessage("This Google account isn't an admin. Ask the super admin to add you, then sign in again.");
        setStage("signin"); return;
      }
      setMessage(e.message); setStage("error");
    }
  }, []);

  const start = useCallback(async () => {
    setStage("loading");
    try {
      const cfg = await getAdminConfig();
      setConfig(cfg);
      if (!cfg.configured || !cfg.google_client_id) { setStage("setup"); return; }
      if (getAdminToken()) await loadMe(); else setStage("signin");
    } catch (e) { setMessage(e.message); setStage("error"); }
  }, [loadMe]);
  useEffect(() => { start(); }, [start]);

  const go = useCallback((id) => {
    setCurrent(id);
    try { if (readHash() !== id) window.history.pushState(null, "", `#/${id}`); } catch (e) { /* noop */ }
  }, []);
  // Shared links (#/live-ops) and the browser's Back button
  useEffect(() => {
    const onHash = () => { const h = readHash(); if (h && findItem(h)) setCurrent(h); };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("popstate", onHash); };
  }, []);

  // Incident counts for badges, new-SOS sound and tab title
  const hasIncidents = !!me?.sections.includes("incidents");
  const { data: incData, reload: reloadCounts } = usePoll(hasIncidents ? "/admin/incidents?view=open&limit=1" : null, 10000, { enabled: hasIncidents && stage === "ready" });
  useEffect(() => {
    window.addEventListener("jagdamba:incidents-changed", reloadCounts);
    return () => window.removeEventListener("jagdamba:incidents-changed", reloadCounts);
  }, [reloadCounts]);
  const counts = incData?.counts;
  const lastNew = useRef(null);
  useEffect(() => {
    if (!counts) return;
    if (lastNew.current != null && counts.new > lastNew.current && sound) beep();
    lastNew.current = counts.new;
    document.title = counts.new ? `(${counts.new}) New SOS · Jagdamba Command Centre` : "Jagdamba Command Centre";
  }, [counts, sound]);

  const toggleSound = () => {
    const next = !sound;
    if (next) { enableSound(); beep(); }
    setSound(next); writeSound(next);
  };

  // Next person to sign in lands on their own home screen, not the previous admin's page
  const signOut = async () => {
    await adminSignOut();
    setMe(null); setIncidentId(null); setCurrent("");
    try { window.history.replaceState(null, "", window.location.pathname); } catch (e) { /* noop */ }
    setStage("signin");
  };

  const item = useMemo(() => findItem(current), [current]);

  // ---------- pre-sign-in states ----------
  if (stage !== "ready" || !me) {
    return (
      <div className="min-h-screen bg-[#02050F] text-[#EEF4FF] flex flex-col">
        <header className="h-14 px-4 flex items-center gap-3 border-b border-[#78BEFF]/15">
          {onExit && <button onClick={onExit} aria-label="Back to app" className="h-9 w-9 rounded-full hover:bg-white/10 flex items-center justify-center"><ArrowLeft className="h-5 w-5" /></button>}
          <FlatEmblem size={26} simple />
          <span className="font-bold">Jagdamba Command Centre</span>
        </header>
        <main className="flex-1 flex items-start justify-center p-6">
          <div className="w-full max-w-[420px] mt-10">
            {stage === "loading" && <div className="text-center"><Loader2 className="h-7 w-7 text-[#56E6FF] animate-spin mx-auto" /><p className="text-[13px] text-[#93A3CC] mt-3">Connecting… the server may take up to a minute to wake up.</p></div>}
            {stage === "setup" && <ErrorBox e={{ message: "The admin console isn't switched on yet: the server is missing its admin settings." }} />}
            {stage === "error" && <div><ErrorBox e={{ message: message }} /><button onClick={start} className="mt-3 text-[13px] text-[#56E6FF]">Try again</button></div>}
            {stage === "signin" && config && <SignIn config={config} message={message} onSignedIn={loadMe} />}
          </div>
        </main>
        <Toaster position="top-center" richColors theme="dark" />
      </div>
    );
  }

  const tag = item ? STATUS_TAG[item.status] : null;
  return (
    <div className="min-h-screen bg-[#02050F] text-[#EEF4FF]">
      {/* Top bar */}
      <header className="sticky top-0 z-40 h-14 px-3 lg:px-4 flex items-center gap-2 border-b border-[#78BEFF]/15 bg-[#02050F]/95 backdrop-blur">
        <button onClick={() => setNavOpen(true)} aria-label="Open menu" className="lg:hidden h-9 w-9 rounded-full hover:bg-white/10 flex items-center justify-center"><Menu className="h-5 w-5" /></button>
        <FlatEmblem size={28} simple className="hidden sm:inline-block" />
        <span className="font-bold whitespace-nowrap hidden sm:inline">Jagdamba Command Centre</span>
        {counts?.new > 0 && (
          <button onClick={() => go("inc-unack")} className="ml-2 h-8 px-3 rounded-full bg-[#DC2626] text-white text-[12px] font-bold animate-pulse motion-reduce:animate-none whitespace-nowrap">
            {counts.new} new SOS
          </button>
        )}
        <span className="flex-1" />
        {hasIncidents && (
          <button onClick={toggleSound} aria-pressed={sound} title={sound ? "Sound alerts on" : "Sound alerts off"}
            className={`h-9 px-3 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 ${sound ? "bg-[#56E6FF]/15 text-[#56E6FF]" : "bg-white/5 text-[#93A3CC]"}`}>
            {sound ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}<span className="hidden md:inline">{sound ? "Sound on" : "Sound off"}</span>
          </button>
        )}
        <span className="hidden md:block text-[12px] text-[#93A3CC] max-w-[220px] truncate" title={me.email}>{me.email} · {me.role === "super_admin" ? "Super admin" : "Admin"}</span>
        {onExit && <button onClick={onExit} title="Back to the app" className="h-9 px-3 rounded-full bg-white/5 text-[12px] text-[#B4C2E6] hidden sm:inline-flex items-center gap-1"><ArrowLeft className="h-4 w-4" /> App</button>}
        <button onClick={signOut} aria-label="Sign out" title="Sign out" className="h-9 w-9 rounded-full hover:bg-white/10 flex items-center justify-center text-[#B4C2E6]"><LogOut className="h-4 w-4" /></button>
      </header>

      <div className="flex">
        {/* Sidebar: fixed on large screens, drawer on small */}
        <aside className="hidden lg:block w-[260px] shrink-0 border-r border-[#78BEFF]/15 h-[calc(100vh-56px)] sticky top-14">
          <Sidebar me={me} current={current} go={go} counts={counts} />
        </aside>
        {navOpen && (
          <div className="lg:hidden fixed inset-0 z-50 bg-black/60" onClick={() => setNavOpen(false)}>
            <aside className="w-[290px] max-w-[85vw] h-full bg-[#060B1C] border-r border-[#78BEFF]/20" onClick={(e) => e.stopPropagation()}>
              <div className="h-14 px-3 flex items-center border-b border-[#78BEFF]/15">
                <span className="font-bold">Menu</span>
                <button onClick={() => setNavOpen(false)} aria-label="Close menu" className="ml-auto h-9 w-9 rounded-full hover:bg-white/10 flex items-center justify-center"><X className="h-5 w-5" /></button>
              </div>
              <div className="h-[calc(100%-56px)]"><Sidebar me={me} current={current} go={go} counts={counts} onClose={() => setNavOpen(false)} /></div>
            </aside>
          </div>
        )}

        {/* Content */}
        <main className="flex-1 min-w-0 p-4 lg:p-6">
          {item && (
            <div className="mb-4">
              <p className="text-[12px] text-[#7484AE]">{item.group}</p>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-[22px] font-extrabold">{item.label}</h1>
                {tag && <Chip cls={tag.cls}>{tag.label}</Chip>}
              </div>
              {item.hint && <p className="text-[13px] text-[#93A3CC] mt-1">{item.hint}</p>}
            </div>
          )}
          <Screen item={item} me={me} go={go} openIncident={setIncidentId} />
        </main>
      </div>

      {incidentId && <IncidentDetail id={incidentId} onClose={() => setIncidentId(null)} />}
      <Toaster position="top-center" richColors theme="dark" />
    </div>
  );
};

export default AdminConsole;
export { ALL_ITEMS };
