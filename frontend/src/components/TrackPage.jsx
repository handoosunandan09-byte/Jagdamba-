import React, { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Phone, Navigation, ShieldAlert, Loader2, BatteryMedium, MapPin } from "lucide-react";
import { getTrack } from "../lib/api";

// Public live-location page for trusted contacts: jgdmba.netlify.app/t/<token>
// Works in any browser, no app or account needed. Shows nothing once sharing has ended.

const STYLE_URL = process.env.REACT_APP_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/liberty";
const POLL_MS = 10000;
const EMPTY_LINE = { type: "Feature", geometry: { type: "LineString", coordinates: [] } };

const agoText = (iso) => {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} seconds ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

const pulseMarker = () => {
  const el = document.createElement("div");
  el.style.cssText = "position:relative;width:22px;height:22px";
  el.innerHTML =
    '<span style="position:absolute;inset:-14px;border-radius:50%;background:rgba(220,38,38,.25);animation:jtrk 1.6s ease-out infinite"></span>' +
    '<span style="position:absolute;inset:0;border-radius:50%;background:#DC2626;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.4)"></span>';
  return el;
};

const TrackPage = ({ token }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [mapFailed, setMapFailed] = useState(false);
  const [, tick] = useState(0);
  const mapEl = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const follow = useRef(true);

  // Page basics: title, never indexed by search engines
  useEffect(() => {
    document.title = "Live location · Jagdamba";
    const m = document.createElement("meta");
    m.name = "robots"; m.content = "noindex, nofollow";
    document.head.appendChild(m);
    const style = document.createElement("style");
    style.textContent = "@keyframes jtrk{0%{transform:scale(.4);opacity:1}100%{transform:scale(1.6);opacity:0}}";
    document.head.appendChild(style);
    return () => { m.remove(); style.remove(); };
  }, []);

  // Poll the server
  useEffect(() => {
    let stop = false;
    let timer;
    const load = async () => {
      try {
        const d = await getTrack(token);
        if (stop) return;
        setData(d); setError(null);
        if (d.live) timer = setTimeout(load, POLL_MS);
      } catch (e) {
        if (stop) return;
        if (e.response?.status === 404) { setError("invalid"); return; }
        setError("network");
        timer = setTimeout(load, POLL_MS);
      }
    };
    load();
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => { stop = true; clearTimeout(timer); clearInterval(t); };
  }, [token]);

  // Map: created once there's a position, then updated on every poll
  const last = data?.live ? data.last : null;
  useEffect(() => {
    if (!last || !mapEl.current) return;
    const ll = [last.lng, last.lat];
    if (!map.current) {
      map.current = new maplibregl.Map({ container: mapEl.current, style: STYLE_URL, center: ll, zoom: 16, attributionControl: { compact: true } });
      map.current.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
      map.current.on("dragstart", () => { follow.current = false; });
      // If map tiles can't load, fall back to coordinates + "Open in Maps" so the contact still has the location
      const failTimer = setTimeout(() => { if (!map.current?.isStyleLoaded()) setMapFailed(true); }, 12000);
      map.current.on("error", (e) => { if (!map.current?.isStyleLoaded()) setMapFailed(true); console.warn("Map error", e?.error?.message); });
      map.current.on("load", () => { clearTimeout(failTimer); setMapFailed(false); });
      map.current.on("load", () => {
        map.current.addSource("trail", { type: "geojson", data: EMPTY_LINE });
        map.current.addLayer({ id: "trail", type: "line", source: "trail", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#DC2626", "line-width": 4, "line-opacity": 0.6 } });
        map.current.getSource("trail").setData({ type: "Feature", geometry: { type: "LineString", coordinates: (data.trail || []).map((p) => [p.lng, p.lat]) } });
      });
      marker.current = new maplibregl.Marker({ element: pulseMarker() }).setLngLat(ll).addTo(map.current);
    } else {
      marker.current.setLngLat(ll);
      if (follow.current) map.current.easeTo({ center: ll, duration: 800 });
      const src = map.current.getSource && map.current.getSource("trail");
      if (src) src.setData({ type: "Feature", geometry: { type: "LineString", coordinates: (data.trail || []).map((p) => [p.lng, p.lat]) } });
    }
  }, [last, data]);
  useEffect(() => () => { map.current?.remove(); map.current = null; }, []);

  const name = data?.name || "Your contact";
  const stale = last && Date.now() - new Date(last.at).getTime() > 2 * 60 * 1000;

  return (
    <div className="min-h-screen w-full bg-[#02050F] text-[#EEF4FF] flex flex-col">
      <header className="px-4 pt-4 pb-3 bg-[#DC2626] text-white">
        <div className="flex items-center gap-2 text-[13px] font-bold tracking-wide"><ShieldAlert className="h-4 w-4" /> JAGDAMBA SOS</div>
        <h1 className="text-[20px] font-extrabold mt-1">{data ? `${name}'s live location` : "Live location"}</h1>
        {data?.live && last && (
          <p className="text-[13px] mt-0.5 text-white/90">
            {stale ? "⚠️ " : "● "}Updated {agoText(last.at)}{data.battery != null && <> · <BatteryMedium className="inline h-3.5 w-3.5 -mt-0.5" /> {data.battery}%</>}
          </p>
        )}
      </header>

      <main className="flex-1 relative">
        {!data && !error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8">
            <Loader2 className="h-8 w-8 text-[#56E6FF] animate-spin" />
            <p className="text-[14px] text-[#93A3CC] mt-3">Loading the location… this can take up to a minute.</p>
          </div>
        )}
        {error === "invalid" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8">
            <p className="text-[17px] font-bold">This link isn't valid</p>
            <p className="text-[14px] text-[#93A3CC] mt-2">Check you opened the full link from the message. If you think someone is in danger, call 112.</p>
          </div>
        )}
        {error === "network" && !data && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8">
            <p className="text-[17px] font-bold">Can't load the location</p>
            <p className="text-[14px] text-[#93A3CC] mt-2">Check your internet connection. Retrying automatically…</p>
          </div>
        )}
        {data && !data.live && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8">
            <MapPin className="h-9 w-9 text-[#93A3CC]" />
            <p className="text-[18px] font-bold mt-3">{name} has stopped sharing their location</p>
            <p className="text-[14px] text-[#93A3CC] mt-2">This usually means they marked themselves safe. If you haven't heard from them and are worried, call them or call 112.</p>
          </div>
        )}
        {data?.live && !last && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8">
            <Loader2 className="h-8 w-8 text-[#56E6FF] animate-spin" />
            <p className="text-[16px] font-bold mt-3">{name} triggered SOS</p>
            <p className="text-[14px] text-[#93A3CC] mt-2">Waiting for their phone to send a location. This page updates by itself.</p>
          </div>
        )}
        <div ref={mapEl} className={`absolute inset-0 ${last && !mapFailed ? "" : "invisible"}`} />
        {last && mapFailed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8">
            <MapPin className="h-9 w-9 text-[#DC2626]" />
            <p className="text-[16px] font-bold mt-3">The map couldn't load here</p>
            <p className="text-[14px] text-[#93A3CC] mt-1">{name}'s latest position:</p>
            <p className="text-[18px] font-bold tabular-nums mt-1 select-all">{last.lat.toFixed(5)}, {last.lng.toFixed(5)}</p>
            {data.landmark && <p className="text-[13px] text-[#93A3CC] mt-1">Near {data.landmark} (when SOS started)</p>}
            <a href={`https://www.google.com/maps/search/?api=1&query=${last.lat},${last.lng}`} target="_blank" rel="noreferrer"
              className="mt-5 h-12 px-6 rounded-xl bg-[#56E6FF] text-[#02050F] text-[15px] font-bold inline-flex items-center gap-2"><Navigation className="h-4 w-4" /> Open in Google Maps</a>
          </div>
        )}
        {error === "network" && data && (
          <div className="absolute top-3 left-3 right-14 rounded-lg bg-black/70 text-[12px] px-3 py-2">Connection problem — showing the last known location. Retrying…</div>
        )}
      </main>

      <footer className="p-3 bg-[#0B1430] border-t border-[#78BEFF]/20 space-y-2">
        {last && (
          <p className="text-[12px] text-[#93A3CC] text-center">
            Accuracy about {Math.round(last.accuracy || 0)} m{stale && " · their phone may be locked, off or offline"}
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <a href="tel:112" className="h-12 rounded-xl bg-[#DC2626] text-white text-[15px] font-bold flex items-center justify-center gap-2"><Phone className="h-4 w-4" /> Call 112</a>
          {last ? (
            <a href={`https://www.google.com/maps/search/?api=1&query=${last.lat},${last.lng}`} target="_blank" rel="noreferrer"
              className="h-12 rounded-xl bg-white/10 text-white text-[14px] font-bold flex items-center justify-center gap-2"><Navigation className="h-4 w-4" /> Open in Maps</a>
          ) : (
            <a href="tel:100" className="h-12 rounded-xl bg-white/10 text-white text-[14px] font-bold flex items-center justify-center gap-2"><Phone className="h-4 w-4" /> Call 100</a>
          )}
        </div>
      </footer>
    </div>
  );
};

export default TrackPage;
