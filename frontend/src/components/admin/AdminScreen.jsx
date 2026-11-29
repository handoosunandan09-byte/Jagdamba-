import React, { useCallback, useEffect, useRef, useState } from "react";
import { ShieldCheck, LogOut, RefreshCw, UserPlus, Trash2, Loader2 } from "lucide-react";
import ScreenHeader from "../ScreenHeader";
import {
  adminApi, getAdminConfig, getAdminToken, renderWebSignIn, nativeSignIn, adminSignOut,
  setAdminHint, isNative,
} from "../../lib/adminAuth";
import { toast } from "sonner";

// In-app admin console. Only people the server recognises as admins get past sign-in, and each
// one only sees the sections their role allows. Shows counts and totals, never personal details.

const num = new Intl.NumberFormat("en-IN");
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const dayLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
export const SECTION_LABEL = { users: "Users", payments: "Payments", incidents: "Incidents", team: "Team" };

export const Card = ({ children, className = "" }) => (
  <div className={`bg-[#0E1A3A] rounded-2xl border border-[#78BEFF]/20 p-4 ${className}`}>{children}</div>
);
export const Tile = ({ label, value, hint, big }) => (
  <Card className="min-w-0">
    <p className="text-[12px] text-[#93A3CC]">{label}</p>
    <p className={`${big ? "text-[30px]" : "text-[22px]"} font-extrabold text-[#EEF4FF] tabular-nums leading-tight mt-0.5`}>{value}</p>
    {hint && <p className="text-[11px] text-[#7484AE] mt-0.5">{hint}</p>}
  </Card>
);
export const Note = ({ children }) => <p className="text-[12px] text-[#7484AE] leading-snug mt-2">{children}</p>;

// ---------- 30-day bar chart (single series, so the heading names it; tap a bar for its value) ----------
const niceMax = (v) => {
  if (v <= 4) return 4;
  const rough = v / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) * 4;
};

export const DailyBars = ({ title, series, unit, unitOne }) => {
  const [sel, setSel] = useState(null);
  const [table, setTable] = useState(false);
  const W = 400, H = 170, padL = 26, padR = 4, padT = 8, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const max = niceMax(Math.max(0, ...series.map((d) => d.value)));
  const slot = plotW / series.length;
  const barW = Math.max(2, slot - 2);
  const empty = series.every((d) => d.value === 0);
  const shown = sel != null ? series[sel] : null;
  return (
    <Card>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-[14px] font-bold text-[#EEF4FF]">{title}</p>
        <p className="text-[12px] text-[#93A3CC] tabular-nums">
          {shown ? `${num.format(shown.value)} ${shown.value === 1 ? unitOne : unit} · ${dayLabel(shown.date)}` : "last 30 days"}
        </p>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto mt-2" role="img" aria-label={`${unit} per day, last 30 days`}>
        {[0, 1, 2, 3, 4].map((i) => {
          const v = (max / 4) * i;
          const y = padT + plotH - (v / max) * plotH;
          return (
            <g key={i}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke="rgba(180,194,230,0.12)" />
              <text x={padL - 5} y={y + 3.5} textAnchor="end" fontSize="10" fill="#7484AE">{num.format(v)}</text>
            </g>
          );
        })}
        {series.map((d, i) => {
          const x = padL + i * slot + 1;
          const h = d.value > 0 ? Math.max(2, (d.value / max) * plotH) : 0;
          const y = padT + plotH - h;
          const r = Math.min(3, barW / 2, h);
          const active = sel === i;
          return (
            <g key={d.date} onMouseEnter={() => setSel(i)} onMouseLeave={() => setSel(null)} onClick={() => setSel(active ? null : i)}>
              {h > 0 && (
                <path
                  d={`M${x},${padT + plotH} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${padT + plotH} Z`}
                  fill={active ? "#5AA6F0" : "#3A8FE0"}
                />
              )}
              <rect x={padL + i * slot} y={padT} width={slot} height={plotH} fill="transparent" />
              {(series.length - 1 - i) % 7 === 0 && (
                <text x={x + barW / 2} y={H - 6} textAnchor="middle" fontSize="10" fill="#7484AE">{dayLabel(d.date)}</text>
              )}
            </g>
          );
        })}
        {empty && <text x={padL + plotW / 2} y={padT + plotH / 2} textAnchor="middle" fontSize="12" fill="#7484AE">No {unit} in the last 30 days</text>}
      </svg>
      <button onClick={() => setTable((t) => !t)} className="text-[12px] text-[#56E6FF] mt-1">{table ? "Hide table" : "Show as table"}</button>
      {table && (
        <table className="w-full mt-2 text-[13px] tabular-nums">
          <thead><tr className="text-[#93A3CC]"><th className="text-left font-semibold py-1">Date</th><th className="text-right font-semibold py-1">{unit[0].toUpperCase() + unit.slice(1)}</th></tr></thead>
          <tbody>
            {[...series].reverse().map((d) => (
              <tr key={d.date} className="border-t border-[#78BEFF]/10 text-[#EEF4FF]"><td className="py-1">{dayLabel(d.date)}</td><td className="py-1 text-right">{num.format(d.value)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
};

// ---------- sections ----------
export const UsersPanel = ({ u }) => {
  const r = u.regions || { by_state: [], by_city: [], unknown: 0 };
  const maxState = Math.max(1, ...r.by_state.map((s) => s.users));
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Tile big label="Registered users" value={num.format(u.registered)} hint="Completed setup" />
        <Tile big label="Active today" value={num.format(u.active.day)} hint="Opened in last 24 h" />
        <Tile label="Active this week" value={num.format(u.active.week)} />
        <Tile label="Active this month" value={num.format(u.active.month)} />
        <Tile label="New this week" value={num.format(u.new.week)} />
        <Tile label="New this month" value={num.format(u.new.month)} />
      </div>
      <Tile label="Users with trusted contacts" value={num.format(u.with_trusted_contacts)} />
      <DailyBars title="New registrations" series={u.signups_daily} unit="registrations" unitOne="registration" />
      <Card>
        <p className="text-[14px] font-bold text-[#EEF4FF] mb-3">Users by state</p>
        {r.by_state.length === 0 ? (
          <p className="text-[13px] text-[#93A3CC]">No locations yet. A user's state and city appear here after they open the app with location switched on.</p>
        ) : (
          <div className="space-y-2">
            {r.by_state.slice(0, 15).map((s) => (
              <div key={s.state} className="grid grid-cols-[minmax(0,40%)_1fr_auto] items-center gap-2" title={`${s.state}: ${s.users} users, ${s.active_30d} active in 30 days`}>
                <span className="text-[13px] text-[#B4C2E6] truncate">{s.state}</span>
                <span className="h-3"><span className="block h-full bg-[#3A8FE0] rounded-r" style={{ width: `${(s.users / maxState) * 100}%`, minWidth: 2 }} /></span>
                <span className="text-[13px] text-[#EEF4FF] tabular-nums">{num.format(s.users)}</span>
              </div>
            ))}
          </div>
        )}
        <Note>{num.format(r.unknown || 0)} users haven't shared a location yet. Only state and city are stored, never exact locations.</Note>
        <p className="text-[14px] font-bold text-[#EEF4FF] mt-4 mb-1">Top cities</p>
        <table className="w-full text-[13px] tabular-nums">
          <thead><tr className="text-[#93A3CC]">
            <th className="text-left font-semibold py-1">City</th><th className="text-left font-semibold py-1">State</th>
            <th className="text-right font-semibold py-1">Users</th><th className="text-right font-semibold py-1">Active 30d</th>
          </tr></thead>
          <tbody>
            {r.by_city.length === 0 && <tr><td colSpan={4} className="py-2 text-[#93A3CC]">No cities yet.</td></tr>}
            {r.by_city.map((c) => (
              <tr key={`${c.city}-${c.state}`} className="border-t border-[#78BEFF]/10 text-[#EEF4FF]">
                <td className="py-1.5 pr-2">{c.city || "–"}</td><td className="py-1.5 pr-2 text-[#B4C2E6]">{c.state || "–"}</td>
                <td className="py-1.5 text-right">{num.format(c.users)}</td><td className="py-1.5 text-right">{num.format(c.active_30d)}</td>
              </tr>
            ))}
            {r.by_state.slice(15).map((s) => (
              <tr key={`more-${s.state}`} className="border-t border-[#78BEFF]/10 text-[#B4C2E6]">
                <td className="py-1.5">(all cities)</td><td className="py-1.5">{s.state}</td>
                <td className="py-1.5 text-right">{num.format(s.users)}</td><td className="py-1.5 text-right">{num.format(s.active_30d)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Note>
        Counts are per phone until account sign-in launches. {u.registered_before_tracking > 0 && `${num.format(u.registered_before_tracking)} users registered before tracking started, so they aren't in "New" counts or the chart.`}
      </Note>
    </div>
  );
};

export const PaymentsPanel = ({ p }) => (
  <div className="space-y-3">
    {!p.billing_live && (
      <div className="rounded-2xl border border-[#FF9933]/45 bg-[#FF9933]/10 p-3 text-[13px] text-[#EEF4FF]">
        Google Play billing isn't live yet, so everything here shows zero. It fills in automatically once the ₹99 subscription launches.
      </div>
    )}
    <div className="grid grid-cols-2 gap-3">
      <Tile big label="Active subscriptions" value={num.format(p.subscriptions.active)} hint="Incl. grace period" />
      <Tile big label="Net, last 30 days" value={inr.format(p.last_30_days.net_inr)} hint="Before Google's fee & GST" />
      <Tile label="Payments, all time" value={num.format(p.all_time.new_payments)} />
      <Tile label="Renewals, all time" value={num.format(p.all_time.renewals)} />
      <Tile label="Cancelling" value={num.format(p.subscriptions.cancelling)} hint="Renewal off, still active" />
      <Tile label="Expired" value={num.format(p.subscriptions.expired)} />
      <Tile label="Refunds, all time" value={num.format(p.all_time.refunds)} />
      <Tile label="Net, all time" value={inr.format(p.all_time.net_inr)} />
    </div>
    <DailyBars title="Payments per day" series={p.payments_daily} unit="payments" unitOne="payment" />
  </div>
);

export const SectionToggles = ({ value, onChange, disabled }) => (
  <div className="flex gap-2 flex-wrap">
    {["incidents", "users", "payments"].map((s) => {
      const on = value.includes(s);
      return (
        <button
          key={s}
          type="button"
          disabled={disabled}
          onClick={() => onChange(on ? value.filter((x) => x !== s) : [...value, s])}
          aria-pressed={on}
          className={`px-3 h-8 rounded-full text-[12px] font-semibold border transition-colors ${on ? "bg-[#56E6FF]/15 border-[#56E6FF]/60 text-[#56E6FF]" : "border-[#78BEFF]/25 text-[#93A3CC]"} disabled:opacity-50`}
        >
          {on ? "✓ " : ""}{SECTION_LABEL[s]}
        </button>
      );
    })}
  </div>
);

export const TeamPanel = () => {
  const [team, setTeam] = useState(null);
  const [error, setError] = useState(null);
  const [email, setEmail] = useState("");
  const [sections, setSections] = useState(["users"]);
  const [busy, setBusy] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try { setTeam(await adminApi("/admin/team")); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (addr, secs) => {
    setBusy(addr);
    try {
      await adminApi("/admin/team", { method: "PUT", body: { email: addr, sections: secs } });
      await load();
      return true;
    } catch (e) { toast.error(e.message); return false; } finally { setBusy(null); }
  };
  const add = async (e) => {
    e.preventDefault();
    if (await save(email.trim(), sections)) {
      toast.success("Admin added", { description: `${email.trim()} can now sign in to the admin console.` });
      setEmail(""); setSections(["users"]);
    }
  };
  const remove = async (addr) => {
    setBusy(addr);
    try {
      await adminApi(`/admin/team/${encodeURIComponent(addr)}`, { method: "DELETE" });
      toast("Admin removed", { description: `${addr} no longer has access.` });
      setConfirmRemove(null);
      await load();
    } catch (e) { toast.error(e.message); } finally { setBusy(null); }
  };

  if (error) return <Card><p className="text-[13px] text-[#FF9C9C]">{error}</p><button onClick={load} className="text-[13px] text-[#56E6FF] mt-2">Try again</button></Card>;
  if (!team) return <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 text-[#56E6FF] animate-spin" /></div>;

  return (
    <div className="space-y-3">
      <Card>
        <p className="text-[14px] font-bold text-[#EEF4FF]">Add an admin</p>
        <p className="text-[12px] text-[#93A3CC] mt-0.5 mb-3">Enter their Google (Gmail) address and choose what they can see.</p>
        <form onSubmit={add} className="space-y-3">
          <input
            type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@gmail.com"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="Admin's Google email"
            className="w-full h-11 rounded-xl bg-[#02050F] border border-[#78BEFF]/25 px-3 text-[14px] text-[#EEF4FF] placeholder:text-[#7484AE] focus:outline-none focus:border-[#56E6FF]"
          />
          <SectionToggles value={sections} onChange={setSections} />
          <button
            type="submit" disabled={!email.trim() || sections.length === 0 || busy === email.trim()}
            className="w-full h-11 rounded-xl bg-[#56E6FF] text-[#02050F] text-[14px] font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
          >
            <UserPlus className="h-4 w-4" /> Add admin
          </button>
        </form>
      </Card>

      <Card className="p-0">
        <p className="text-[14px] font-bold text-[#EEF4FF] px-4 pt-4 pb-2">Team</p>
        <ul className="divide-y divide-[#78BEFF]/12">
          {team.members.map((m) => (
            <li key={m.email} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="flex-1 min-w-0 text-[14px] text-[#EEF4FF] truncate">{m.email}{m.email === team.me ? " (you)" : ""}</span>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${m.role === "super_admin" ? "bg-[#FF9933]/15 text-[#FFB066]" : "bg-[#56E6FF]/10 text-[#56E6FF]"}`}>
                  {m.role === "super_admin" ? "Super admin" : "Admin"}
                </span>
              </div>
              {m.role === "super_admin" ? (
                <p className="text-[12px] text-[#7484AE] mt-1">Sees everything and manages the team. Changed only in the server settings.</p>
              ) : (
                <div className="mt-2 flex items-center justify-between gap-2 flex-wrap">
                  <SectionToggles
                    value={m.sections} disabled={busy === m.email}
                    onChange={(secs) => {
                      if (secs.length === 0) { toast("Keep at least one section, or remove the admin."); return; }
                      save(m.email, secs);
                    }}
                  />
                  {confirmRemove === m.email ? (
                    <span className="flex items-center gap-2">
                      <button onClick={() => remove(m.email)} disabled={busy === m.email} className="h-8 px-3 rounded-full bg-[#DC2626] text-white text-[12px] font-bold">Remove</button>
                      <button onClick={() => setConfirmRemove(null)} className="h-8 px-3 rounded-full border border-[#78BEFF]/25 text-[#93A3CC] text-[12px] font-semibold">Cancel</button>
                    </span>
                  ) : (
                    <button onClick={() => setConfirmRemove(m.email)} className="h-8 px-3 rounded-full border border-[#78BEFF]/25 text-[#93A3CC] text-[12px] font-semibold inline-flex items-center gap-1" aria-label={`Remove ${m.email}`}>
                      <Trash2 className="h-3.5 w-3.5" /> Remove
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Note>Changes apply straight away. Removed admins lose access on their next action. Admins can't see or change this Team list.</Note>
    </div>
  );
};

// ---------- sign-in ----------
export const SignIn = ({ config, onSignedIn, message }) => {
  const btnRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    if (isNative() || !btnRef.current) return;
    renderWebSignIn(btnRef.current, config.google_client_id, onSignedIn).catch((e) => setErr(e.message));
  }, [config, onSignedIn]);

  const native = async () => {
    setBusy(true); setErr(null);
    try { await onSignedIn(await nativeSignIn(config.google_client_id)); } catch (e) {
      setErr(/cancel/i.test(String(e?.message)) ? null : (e?.message || "Sign-in failed"));
    } finally { setBusy(false); }
  };

  return (
    <Card className="text-center py-8">
      <ShieldCheck className="h-10 w-10 text-[#56E6FF] mx-auto" />
      <p className="text-[18px] font-bold text-[#EEF4FF] mt-3">Admin sign-in</p>
      <p className="text-[13px] text-[#93A3CC] mt-1 mb-5">Only approved admin accounts can continue.</p>
      {isNative() ? (
        <button onClick={native} disabled={busy} className="h-11 px-6 rounded-full bg-white text-[#1F1F1F] text-[14px] font-semibold inline-flex items-center gap-2 disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <span className="font-bold text-[#4285F4]">G</span>} Sign in with Google
        </button>
      ) : (
        <div ref={btnRef} className="flex justify-center min-h-[44px]" />
      )}
      {(err || message) && <p className="text-[13px] text-[#FF9C9C] mt-4">{err || message}</p>}
    </Card>
  );
};

// ---------- screen ----------
const AdminScreen = ({ onBack }) => {
  const [config, setConfig] = useState(null);
  const [me, setMe] = useState(null);
  const [stage, setStage] = useState("loading"); // loading | setup | signin | ready | error
  const [message, setMessage] = useState(null);
  const [tab, setTab] = useState(null);
  const [data, setData] = useState({});
  const [refreshing, setRefreshing] = useState(false);

  const loadMe = useCallback(async () => {
    try {
      const m = await adminApi("/admin/me");
      setMe(m);
      setAdminHint(m);
      setTab((t) => (t && m.sections.includes(t) ? t : m.sections[0] || null));
      setMessage(null);
      setStage("ready");
    } catch (e) {
      if (e.status === 401) { setStage("signin"); return; }
      if (e.status === 403) {
        await adminSignOut();
        setMessage("This Google account isn't an admin. Ask the super admin to add you, then sign in again.");
        setStage("signin");
        return;
      }
      setMessage(e.message);
      setStage("error");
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

  const loadSection = useCallback(async (section) => {
    if (!section || section === "team") return;
    setRefreshing(true);
    try {
      const path = section === "users" ? "/admin/users-summary" : "/admin/payments-summary";
      const d = await adminApi(path);
      setData((old) => ({ ...old, [section]: d }));
    } catch (e) {
      if (e.status === 401) setStage("signin");
      else toast.error(e.message);
    } finally { setRefreshing(false); }
  }, []);
  useEffect(() => { if (stage === "ready") loadSection(tab); }, [stage, tab, loadSection]);

  const signOut = async () => {
    await adminSignOut();
    setMe(null); setData({}); setTab(null);
    setStage("signin");
  };

  return (
    <div className="flex flex-col h-full">
      <ScreenHeader title="Admin console" subtitle={me ? `${me.email} · ${me.role === "super_admin" ? "Super admin" : "Admin"}` : "Private"} onBack={onBack} />
      <div className="flex-1 overflow-y-auto no-scrollbar px-4 pb-8">
        {stage === "loading" && (
          <div className="flex flex-col items-center py-16 text-center">
            <Loader2 className="h-7 w-7 text-[#56E6FF] animate-spin" />
            <p className="text-[13px] text-[#93A3CC] mt-3">Connecting… the server may take up to a minute to wake up.</p>
          </div>
        )}
        {stage === "setup" && <Card><p className="text-[14px] text-[#EEF4FF] font-semibold">The admin console isn't switched on yet.</p><p className="text-[13px] text-[#93A3CC] mt-1">The server is missing its admin settings.</p></Card>}
        {stage === "error" && (
          <Card>
            <p className="text-[14px] text-[#EEF4FF] font-semibold">Couldn't open the admin console</p>
            <p className="text-[13px] text-[#93A3CC] mt-1">{message}</p>
            <button onClick={start} className="text-[13px] text-[#56E6FF] mt-3">Try again</button>
          </Card>
        )}
        {stage === "signin" && config && <SignIn config={config} message={message} onSignedIn={loadMe} />}
        {stage === "ready" && me && (
          <>
            <div className="flex items-center gap-1 border-b border-[#78BEFF]/15 mb-4" role="tablist" aria-label="Sections">
              {me.sections.map((s) => (
                <button key={s} role="tab" aria-selected={tab === s} onClick={() => setTab(s)}
                  className={`px-3 py-2.5 text-[14px] font-semibold -mb-px border-b-2 ${tab === s ? "text-[#EEF4FF] border-[#56E6FF]" : "text-[#7484AE] border-transparent"}`}>
                  {SECTION_LABEL[s]}
                </button>
              ))}
              <span className="flex-1" />
              {tab !== "team" && (
                <button onClick={() => loadSection(tab)} aria-label="Refresh" className="h-9 w-9 rounded-full flex items-center justify-center text-[#93A3CC]">
                  <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
                </button>
              )}
              <button onClick={signOut} aria-label="Sign out of admin" className="h-9 w-9 rounded-full flex items-center justify-center text-[#93A3CC]"><LogOut className="h-4 w-4" /></button>
            </div>
            {me.sections.length === 0 && <Card><p className="text-[13px] text-[#93A3CC]">You don't have access to any sections yet.</p></Card>}
            {tab === "users" && (data.users ? <UsersPanel u={data.users} /> : <Spinner />)}
            {tab === "payments" && (data.payments ? <PaymentsPanel p={data.payments} /> : <Spinner />)}
            {tab === "team" && <TeamPanel />}
          </>
        )}
      </div>
    </div>
  );
};

export const Spinner = () => <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 text-[#56E6FF] animate-spin" /></div>;

export default AdminScreen;
