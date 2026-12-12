// "Jagdamba night" map theme.
// Recolours the free OpenFreeMap "liberty" street map to match the app's dark design:
// calm navy land, deep-blue water, saffron main roads, readable light labels.
// No new map provider or key: the same tiles, just painted differently. If anything here
// fails, the normal daytime map simply stays as it was.

export const MAP_STYLE_URL = process.env.REACT_APP_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/liberty";
export const MAP_BG = "#08122B";

const has = (id, ...words) => words.some((w) => id.includes(w));

function paintFor(layer) {
  const id = (layer.id || "").toLowerCase();
  switch (layer.type) {
    case "background":
      return { "background-color": MAP_BG };
    case "fill":
      if (has(id, "water", "ocean", "lake", "river")) return { "fill-color": "#0E2B52", "fill-opacity": 1 };
      if (has(id, "park", "wood", "forest", "grass", "landcover", "scrub", "wetland", "cemetery", "golf", "pitch")) return { "fill-color": "#0D2A2C", "fill-opacity": 0.55 };
      if (has(id, "building")) return { "fill-color": "#17244A", "fill-outline-color": "#22325F" };
      if (has(id, "hospital", "school", "university", "residential", "industrial", "commercial", "landuse", "aeroway", "airport")) return { "fill-color": "#0C1838", "fill-opacity": 0.8 };
      if (has(id, "road", "bridge", "tunnel", "pier", "area")) return { "fill-color": "#16244A" };
      return { "fill-color": "#0C1838" };
    case "fill-extrusion":
      return {
        "fill-extrusion-color": ["interpolate", ["linear"], ["coalesce", ["get", "render_height"], 0], 0, "#1B2A57", 30, "#24386F", 80, "#2E4A8C"],
        "fill-extrusion-opacity": 0.9,
      };
    case "line":
      if (has(id, "water", "river", "stream", "canal", "ditch", "drain")) return { "line-color": "#1B4878" };
      if (has(id, "boundary", "admin")) return { "line-color": "#5A6A9A" };
      if (has(id, "rail", "transit", "subway", "tram")) return { "line-color": "#34436F" };
      if (has(id, "casing")) return { "line-color": "#050B1E" };
      if (has(id, "motorway", "trunk")) return { "line-color": "#D98A3A" };
      if (has(id, "primary")) return { "line-color": "#B7894F" };
      if (has(id, "secondary", "tertiary")) return { "line-color": "#5D6E9E" };
      if (has(id, "path", "footway", "track", "cycleway", "pedestrian")) return { "line-color": "#2B3A66" };
      if (has(id, "road", "street", "highway", "minor", "service", "bridge", "tunnel", "link")) return { "line-color": "#34477A" };
      if (has(id, "building")) return { "line-color": "#22325F" };
      return null;
    case "symbol": {
      const p = { "text-halo-color": "#050A1C", "text-halo-width": 1.4 };
      if (has(id, "water", "ocean", "sea", "lake", "river")) p["text-color"] = "#6FA8E0";
      else if (has(id, "place", "city", "town", "village", "country", "state", "suburb", "neighbourhood")) p["text-color"] = "#EEF4FF";
      else if (has(id, "road", "highway", "street", "shield")) p["text-color"] = "#9AA9D2";
      else if (has(id, "poi", "airport", "station")) { p["text-color"] = "#BFCBEE"; p["icon-opacity"] = 0.85; }
      else p["text-color"] = "#C9D6F5";
      return p;
    }
    case "hillshade":
      return { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#1B2A57", "hillshade-accent-color": "#0C1838" };
    default:
      return null;
  }
}

// Call right after creating the map: recolours on "style.load", before the first tiles are drawn.
export function applyNightTheme(map) {
  const apply = () => {
    let layers = [];
    try { layers = map.getStyle()?.layers || []; } catch (e) { return; }
    for (const layer of layers) {
      const paint = paintFor(layer);
      if (!paint) continue;
      for (const [k, v] of Object.entries(paint)) {
        try { map.setPaintProperty(layer.id, k, v); } catch (e) { /* property not valid for this layer: skip */ }
      }
    }
  };
  map.on("style.load", apply);
  return apply;
}

export { paintFor as _paintFor };
