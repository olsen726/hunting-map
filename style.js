// Map style: the look decided in section 3 of the plan.
// buildStyle(src) takes PMTiles URLs for each kind of data (null if unavailable)
// and returns a MapLibre style. Layer groups are toggled by setGroupVisibility().

const USGS = "https://basemap.nationalmap.gov/arcgis/rest/services";
export const ONLINE = {
  imagery: `${USGS}/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}`,
  topo: `${USGS}/USGSTopo/MapServer/tile/{z}/{y}/{x}`,
};

const OWNER_COLORS = [
  "match", ["get", "owner"],
  "usfs", "#2E8B57", "blm", "#FFD700", "state", "#1E90FF", "local", "#9B59B6",
  "nps", "#8B5A2B", "timber", "#FF8C00", "private", "#E53935", "#BDBDBD",
];
export const OWNER_COLOR = {
  usfs: "#2E8B57", blm: "#FFD700", state: "#1E90FF", local: "#9B59B6",
  nps: "#8B5A2B", timber: "#FF8C00", private: "#E53935", other: "#BDBDBD",
};
const ROAD_COLOR = ["match", ["get", "cls"], "ml345", "#FFFFFF", "ml2", "#FFEB3B", "ml1", "#9E9E9E", "#D0D0D0"];
// zoom must be the outermost expression, so the casing gets its own copy (+extra)
const roadWidth = (extra = 0) => ["interpolate", ["linear"], ["zoom"],
  10, ["match", ["get", "cls"], "ml345", 1.6 + extra, "ml2", 1.3 + extra, "ml1", 1.0 + extra, 0.6 + extra],
  16, ["match", ["get", "cls"], "ml345", 5.0 + extra, "ml2", 4.0 + extra, "ml1", 3.0 + extra, 1.8 + extra]];
const ROAD_WIDTH = roadWidth();
const TRAIL_COLOR = ["match", ["get", "cls"], "motorized", "#C080FF", "#FF8000"];
const CONTOUR = "#C8874A";
const FONT = ["Noto Sans Medium"];

// Layer ids belonging to each toggle in the Layers sheet
export const GROUPS = {
  satellite: ["imagery-offline", "imagery-online", "imagery-detail"],
  topo: ["topo-offline", "topo-online", "topo-detail"],
  relief: ["relief"],
  ownership: ["ownership-fill", "ownership-line"],
  wilderness: ["wilderness-line"],
  unit: ["unit-line", "unit-label"],
  roads: ["roads-casing", "roads"],
  trails: ["trails-casing", "trails"],
  contours: ["contours", "contours-index", "contours-label"],
  labels: ["roads-label", "trails-label"],
  mvum: ["mvum-roads", "mvum-trails"],
};

// Layers that answer a tap, in the order the info popup lists them
export const INFO_LAYERS = ["mvum-roads", "mvum-trails", "trails", "roads", "unit-line", "wilderness-fill-hit", "ownership-fill"];

export function buildStyle(src, glyphsUrl) {
  const sources = {
    "imagery-online": { type: "raster", tiles: [ONLINE.imagery], tileSize: 256, maxzoom: 16,
      attribution: "Imagery: USDA NAIP / USGS The National Map" },
    "topo-online": { type: "raster", tiles: [ONLINE.topo], tileSize: 256, maxzoom: 16,
      attribution: "Topo: USGS The National Map" },
  };
  const layers = [{ id: "background", type: "background", paint: { "background-color": "#1c2620" } }];

  // Base maps. The offline overview sits under the online tiles, so it shows
  // through wherever the online tiles can't load (no signal). Offline detail
  // imagery sits on top: it's the same imagery, and it's already on the phone.
  if (src.imagery) {
    sources["imagery-offline"] = { type: "raster", url: src.imagery, tileSize: 256 };
    layers.push({ id: "imagery-offline", type: "raster", source: "imagery-offline" });
  }
  layers.push({ id: "imagery-online", type: "raster", source: "imagery-online",
    paint: { "raster-fade-duration": 0 } });
  // full detail (zoom 15-16), in west-to-east strips: one source and layer per file
  const addDetail = (urls, prefix, hidden) => (urls || []).forEach((url, i) => {
    const id = `${prefix}-${i + 1}`;
    sources[id] = { type: "raster", url, tileSize: 256 };
    layers.push({ id, type: "raster", source: id, minzoom: 14, paint: { "raster-fade-duration": 0 },
      ...(hidden ? { layout: { visibility: "none" } } : {}) });
  });
  addDetail(src.imageryDetail, "imagery-detail", false);
  if (src.topo) {
    sources["topo-offline"] = { type: "raster", url: src.topo, tileSize: 256 };
    layers.push({ id: "topo-offline", type: "raster", source: "topo-offline", layout: { visibility: "none" } });
  }
  layers.push({ id: "topo-online", type: "raster", source: "topo-online", layout: { visibility: "none" },
    paint: { "raster-fade-duration": 0 } });
  addDetail(src.topoDetail, "topo-detail", true);

  // lidar shaded relief: black, partly transparent shadows that darken whichever base map is under them
  (src.relief || []).forEach((url, i) => {
    const id = `relief-${i + 1}`;
    sources[id] = { type: "raster", url, tileSize: 256, attribution: "Relief: USGS 3DEP lidar" };
    layers.push({ id, type: "raster", source: id, minzoom: 11,
      paint: { "raster-fade-duration": 0, "raster-opacity": ["interpolate", ["linear"], ["zoom"], 11, 0.6, 14, 0.9] } });
  });

  // 3D terrain: heights for the tilted view. The app turns it on with setTerrain() when the map is tilted.
  if (src.terrain) {
    sources.terrain = { type: "raster-dem", url: src.terrain, tileSize: 512, encoding: "mapbox",
      attribution: "Terrain: USGS 3DEP lidar" };
  }

  if (src.base) {
    sources.base = { type: "vector", url: src.base,
      attribution: "IDFG, BLM, USDA Forest Service, wilderness.net" };
    layers.push(
      { id: "ownership-fill", type: "fill", source: "base", "source-layer": "ownership",
        paint: { "fill-color": OWNER_COLORS, "fill-opacity": 0.3 } },
    );
  }
  if (src.contours) {
    sources.contours = { type: "vector", url: src.contours, attribution: "Contours: USGS 3DEP lidar" };
    layers.push(
      // 40 ft lines from zoom 13: at 12 they merge into a solid sheet in steep country
      { id: "contours", type: "line", source: "contours", "source-layer": "contours", minzoom: 13,
        paint: { "line-color": CONTOUR, "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.55, 15, 0.75],
          "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.5, 16, 1.0] } },
      { id: "contours-index", type: "line", source: "contours", "source-layer": "contours_index", minzoom: 10,
        paint: { "line-color": CONTOUR, "line-opacity": 0.9,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 12, 1.2, 16, 1.8] } },
    );
  }
  if (src.base) {
    layers.push(
      { id: "ownership-line", type: "line", source: "base", "source-layer": "ownership",
        paint: { "line-color": OWNER_COLORS, "line-width": 1, "line-opacity": 0.9 } },
      // invisible fill so a tap anywhere inside wilderness reports it
      { id: "wilderness-fill-hit", type: "fill", source: "base", "source-layer": "wilderness",
        paint: { "fill-color": "#00FFFF", "fill-opacity": 0 } },
      { id: "wilderness-line", type: "line", source: "base", "source-layer": "wilderness",
        paint: { "line-color": "#00FFFF", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 13, 4] } },
      { id: "unit-line", type: "line", source: "base", "source-layer": "unit",
        paint: { "line-color": "#FF00FF", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 13, 5] } },
      { id: "roads-casing", type: "line", source: "base", "source-layer": "roads", minzoom: 11,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#000", "line-opacity": 0.45,
          "line-width": roadWidth(1.5) } },
      { id: "roads", type: "line", source: "base", "source-layer": "roads",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ROAD_COLOR, "line-width": ROAD_WIDTH } },
      { id: "trails-casing", type: "line", source: "base", "source-layer": "trails", minzoom: 11,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#000", "line-opacity": 0.4,
          "line-width": ["interpolate", ["linear"], ["zoom"], 11, 2.5, 16, 4.5] } },
      { id: "trails", type: "line", source: "base", "source-layer": "trails",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": TRAIL_COLOR, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 16, 3] } },
      { id: "mvum-roads", type: "line", source: "base", "source-layer": "mvum_roads", layout: { visibility: "none" },
        paint: { "line-color": "#00E676", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 16, 3.5],
          "line-offset": ["interpolate", ["linear"], ["zoom"], 12, 0, 16, 5] } },
      { id: "mvum-trails", type: "line", source: "base", "source-layer": "mvum_trails", layout: { visibility: "none" },
        paint: { "line-color": "#00E676", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 16, 3],
          "line-dasharray": [2, 1.5], "line-offset": ["interpolate", ["linear"], ["zoom"], 12, 0, 16, 5] } },
    );
  }
  // labels last so they sit on top of everything
  if (src.contours) {
    layers.push({ id: "contours-label", type: "symbol", source: "contours", "source-layer": "contours_index", minzoom: 13,
      layout: { "symbol-placement": "line", "text-field": ["to-string", ["get", "elev_ft"]], "text-font": FONT,
        "text-size": 11, "symbol-spacing": 350, "text-max-angle": 30 },
      paint: { "text-color": "#F3D1A6", "text-halo-color": "rgba(40,25,10,.85)", "text-halo-width": 1.2 } });
  }
  if (src.base) {
    const label = (id, layer, minzoom) => ({
      id, type: "symbol", source: "base", "source-layer": layer, minzoom,
      layout: { "symbol-placement": "line", "text-field": ["get", "label"], "text-font": FONT,
        "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 16, 13.5], "symbol-spacing": 400,
        "text-max-angle": 35, "text-padding": 4 },
      paint: { "text-color": "#fff", "text-halo-color": "rgba(0,0,0,.85)", "text-halo-width": 1.5 },
    });
    layers.push(
      label("roads-label", "roads", 12),
      label("trails-label", "trails", 12),
      { id: "unit-label", type: "symbol", source: "base", "source-layer": "unit", minzoom: 8,
        layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": FONT,
          "text-size": 13, "symbol-spacing": 500, "text-offset": [0, -1] },
        paint: { "text-color": "#FFB3FF", "text-halo-color": "rgba(40,0,40,.9)", "text-halo-width": 1.5 } },
    );
  }
  return {
    version: 8, glyphs: glyphsUrl, sources, layers,
    // sky and haze toward the horizon when tilted
    sky: { "sky-color": "#7fa8d1", "horizon-color": "#d7e3ea", "fog-color": "#c9d6dc",
      "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.85, "atmosphere-blend": 0 },
  };
}

export function setGroupVisibility(map, group, on) {
  const names = GROUPS[group] || [];
  // "imagery-detail" and "topo-detail" also cover their numbered strips: imagery-detail-1, -2, ...
  for (const { id } of map.getStyle().layers) {
    if (names.some((n) => id === n || ((n.endsWith("-detail") || n === "relief") && id.startsWith(`${n}-`)))) {
      map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
  }
}
