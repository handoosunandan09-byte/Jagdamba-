import React, { useState } from "react";
import { toast } from "sonner";
import { ClipboardCheck } from "lucide-react";
import { adminApi } from "../../../lib/adminAuth";
import { usePoll, fmtTime, Chip } from "./util";
import { PriorityChip, StatusChip, Freshness, Loading, ErrorBox } from "./Incidents";

// Shift handover: the outgoing operator writes what the next shift must know.
// Each note is saved with a snapshot of the open cases at that moment.
const Handover = ({ onOpen }) => {
  const { data, error, updatedAt, reload } = usePoll("/admin/handover", 30000);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (!data && !error) return <Loading />;
  if (error && !data) return <ErrorBox e={error} />;
  const cur = data.current;

  const save = async () => {
    if (text.trim().length < 3) return;
    setBusy(true);
    try {
      await adminApi("/admin/handover", { method: "POST", body: { text } });
      setText("");
      toast.success("Handover saved");
      reload();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="grid xl:grid-cols-[minmax(0,1fr)_420px] gap-5 items-start max-w-[1200px]">
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-bold">Open right now</h2>
          <Freshness updatedAt={updatedAt} error={error} />
        </div>
        <p className="text-[13px] text-[#B4C2E6]">{cur.open} open · <span className={cur.unacknowledged ? "text-[#FF8A8C] font-bold" : ""}>{cur.unacknowledged} unacknowledged</span> · {cur.escalated} escalated</p>
        {cur.cases.length > 0 && (
          <ul className="rounded-xl border border-[#78BEFF]/15 divide-y divide-[#78BEFF]/10">
            {cur.cases.map((c) => (
              <li key={c.id}>
                <button onClick={() => onOpen(c.id)} className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-[#101C40]">
                  <PriorityChip p={c.priority} /><StatusChip s={c.status} />
                  <span className="text-[13px] text-[#EEF4FF] font-semibold truncate">{c.name}</span>
                  <span className="text-[12px] text-[#7484AE] font-mono">{c.ref}</span>
                  <span className="ml-auto text-[12px] text-[#93A3CC] truncate max-w-[180px]">{c.assigned_to || "Unassigned"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="rounded-xl border border-[#78BEFF]/15 bg-[#0B1430] p-3 space-y-2">
          <label htmlFor="handover" className="text-[13px] font-semibold">Write the handover</label>
          <textarea id="handover" value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={4000}
            placeholder="What the next shift must know: cases to follow up, calls promised, anything unusual."
            className="w-full rounded-lg bg-[#02050F] border border-[#78BEFF]/25 p-2 text-[14px] text-[#EEF4FF] focus:outline-none focus:border-[#56E6FF]" />
          <div className="flex items-center gap-2">
            <button onClick={save} disabled={busy || text.trim().length < 3}
              className="h-9 px-4 rounded-lg bg-[#56E6FF] text-[#02050F] text-[13px] font-bold inline-flex items-center gap-1.5 disabled:opacity-40">
              <ClipboardCheck className="h-4 w-4" /> Save handover
            </button>
            <span className="text-[11px] text-[#7484AE]">Saved with a snapshot of the open cases above.</span>
          </div>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-[15px] font-bold">Previous handovers</h2>
        {data.handovers.length === 0 && <p className="text-[13px] text-[#93A3CC]">None yet.</p>}
        {data.handovers.map((h) => (
          <article key={h.id} className="rounded-xl border border-[#78BEFF]/15 bg-[#0B1430] p-3">
            <div className="flex items-center gap-2 flex-wrap text-[12px] text-[#93A3CC]">
              <span className="font-semibold text-[#EEF4FF]">{fmtTime(h.at)}</span>
              <span className="truncate">{h.by}</span>
              <Chip cls="bg-white/5 text-[#B4C2E6] border-white/15 ml-auto">{h.open} open{h.unacknowledged ? ` · ${h.unacknowledged} new` : ""}</Chip>
            </div>
            <p className="text-[14px] text-[#EEF4FF] mt-1.5 whitespace-pre-wrap break-words">{h.text}</p>
          </article>
        ))}
      </section>
    </div>
  );
};

export default Handover;
