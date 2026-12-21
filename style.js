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

// Fires and timber harvests are coloured by how many years ago they happened
const THIS_YEAR = new Date().getFullYear();
const AGE = ["-", THIS_YEAR, ["get", "year"]];
export const FIRE_AGES = [[5, "#FF1744", "0–5 years"], [15, "#FF9100", "6–15 years"], [25, "#FFD54F", "16–25 years"],
  [999, "#BCAAA4", "older"]];
export const HARVEST_AGES = [[15, "#F48FB1", "0–15 years"], [30, "#CE93D8", "16–30 years"], [999, "#B0BEC5", "older"]];
// Forest loss from satellites (2001 on): newest cuts are the brush and feed of the next few years
export const LOSS_AGES = [[5, "#76FF03", "0–5 years: fresh cut, open"], [10, "#FFEA00", "6–10 years: brush, best feed"],
  [15, "#FFAB40", "11–15 years: closing in"], [999, "#A1887F", "16+ years: young timber"]];
const byAge = (ages) => ["step", AGE, ages[0][1], ...ages.slice(0, -1).flatMap(([max], i) => [max + 1, ages[i + 1][1]])];
const WATER = "#29B6F6";

// Layer ids belonging to each toggle in the Layers sheet
export const GROUPS = {
  satellite: ["imagery-offline", "imagery-online", "imagery-detail", "photos"],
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
  slope: ["slope"],
  aspect: ["aspect"],
  saddles: ["saddles", "saddles-label"],
  water: ["waterbodies", "streams", "streams-intermittent", "streams-label", "springs", "springs-label"],
  fires: ["fires-fill", "fires-line", "fires-label"],
  harvests: ["harvests-fill", "harvests-line", "harvests-label"],
  parcels: ["parcels-line", "parcels-label"],
  remote: ["remote-fill", "remote-line"],
  elk: ["elk-fill", "elk-line"],
  loss: ["loss-fill", "loss-line", "loss-label"],
  tma: ["tma-fill-hit", "tma-line", "tma-label"],
  places: ["places", "places-label", "names-peak", "names-label"],
};
// Toggles whose layers come in numbered parts: relief-1, relief-2, ...
const MULTI_PREFIXES = new Set(["relief", "photos", "slope", "aspect"]);

// Layers that answer a tap, in the order the info popup lists them
export const INFO_LAYERS = ["marks-pins", "marks-tracks", "saddles", "springs", "streams", "streams-intermittent",
  "waterbodies",
  "mvum-roads", "mvum-trails", "trails", "roads", "names-peak", "unit-line", "wilderness-fill-hit", "tma-fill-hit",
  "elk-fill", "harvests-fill", "loss-fill", "fires-fill", "remote-fill", "parcels-hit", "ownership-fill"];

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
  const addDetail = (urls, prefix, hidden, attribution) => (urls || []).forEach((url, i) => {
    const id = `${prefix}-${i + 1}`;
    sources[id] = { type: "raster", url, tileSize: 256, ...(attribution ? { attribution } : {}) };
    layers.push({ id, type: "raster", source: id, minzoom: 14, paint: { "raster-fade-duration": 0 },
      ...(hidden ? { layout: { visibility: "none" } } : {}) });
  });
  addDetail(src.imageryDetail, "imagery-detail", false);
  // NAIP aerial photos (zoom 15-18 in Idaho, 15-17 in Oregon): the sharpest imagery, on top
  addDetail(src.photos, "photos", false, src.photoAttribution || "Aerial photos: USDA NAIP 2025");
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
  // lidar slope classes and north/south-facing slopes: coloured, partly transparent; off until turned on
  for (const [kind, attribution] of [["aspect", "Aspect: USGS 3DEP lidar"], ["slope", "Slope: USGS 3DEP lidar"]]) {
    (src[kind] || []).forEach((url, i) => {
      const id = `${kind}-${i + 1}`;
      sources[id] = { type: "raster", url, tileSize: 256, attribution };
      layers.push({ id, type: "raster", source: id, minzoom: 11, layout: { visibility: "none" },
        paint: { "raster-fade-duration": 0, "raster-resampling": "nearest" } });
    });
  }

  // 3D terrain: heights for the tilted view. The app turns it on with setTerrain() when the map is tilted.
  if (src.terrain) {
    sources.terrain = { type: "raster-dem", url: src.terrain, tileSize: 512, encoding: "mapbox",
      attribution: "Terrain: USGS 3DEP lidar" };
  }

  if (src.base) {
    sources.base = { type: "vector", url: src.base,
      attribution: src.baseAttribution || "IDFG, BLM, USDA Forest Service, wilderness.net" };
    layers.push(
      { id: "ownership-fill", type: "fill", source: "base", "source-layer": "ownership",
        paint: { "fill-color": OWNER_COLORS, "fill-opacity": 0.3 } },
    );
  }
  if (src.hunt) {
    sources.hunt = { type: "vector", url: src.hunt,
      attribution: "Water: USGS NHD | Fires: NIFC | Harvests: USDA Forest Service FACTS | Parcels: county assessors | " +
        "Forest loss: Hansen/UMD/Google/USGS/NASA | Place names: USGS GNIS | Travel Management Areas: ODFW" };
    layers.push(
      { id: "fires-fill", type: "fill", source: "hunt", "source-layer": "fires", layout: { visibility: "none" },
        paint: { "fill-color": byAge(FIRE_AGES), "fill-opacity": 0.16 } },
      { id: "fires-line", type: "line", source: "hunt", "source-layer": "fires", layout: { visibility: "none" },
        paint: { "line-color": byAge(FIRE_AGES), "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1, 14, 2.5],
          "line-dasharray": [3, 1.5] } },
      { id: "harvests-fill", type: "fill", source: "hunt", "source-layer": "harvests", layout: { visibility: "none" },
        paint: { "fill-color": byAge(HARVEST_AGES), "fill-opacity": 0.22 } },
      { id: "harvests-line", type: "line", source: "hunt", "source-layer": "harvests", layout: { visibility: "none" },
        paint: { "line-color": byAge(HARVEST_AGES), "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1, 15, 2] } },
      // hike-in zones: ground far from roads open to vehicles
      { id: "remote-fill", type: "fill", source: "hunt", "source-layer": "remote", layout: { visibility: "none" },
        paint: { "fill-color": ["match", ["get", "kind"], "far", "#D500F9", "#EA80FC"],
          "fill-opacity": ["match", ["get", "kind"], "far", 0.3, 0.16] } },
      { id: "remote-line", type: "line", source: "hunt", "source-layer": "remote", layout: { visibility: "none" },
        paint: { "line-color": "#E040FB", "line-opacity": 0.7,
          "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.5, 14, 1.5] } },
      // likely elk spots (scouting guide): bedding cover and feeding openings
      { id: "elk-fill", type: "fill", source: "hunt", "source-layer": "elk", layout: { visibility: "none" },
        paint: { "fill-color": ["match", ["get", "kind"], "bed", "#00897B", "#C0CA33"], "fill-opacity": 0.38 } },
      { id: "elk-line", type: "line", source: "hunt", "source-layer": "elk", layout: { visibility: "none" },
        paint: { "line-color": ["match", ["get", "kind"], "bed", "#80CBC4", "#E6EE9C"],
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 15, 1.8] } },
      { id: "loss-fill", type: "fill", source: "hunt", "source-layer": "loss", layout: { visibility: "none" },
        paint: { "fill-color": byAge(LOSS_AGES), "fill-opacity": 0.25 } },
      { id: "loss-line", type: "line", source: "hunt", "source-layer": "loss", layout: { visibility: "none" },
        paint: { "line-color": byAge(LOSS_AGES), "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 15, 2] } },
      { id: "tma-fill-hit", type: "fill", source: "hunt", "source-layer": "tma",
        paint: { "fill-color": "#00C853", "fill-opacity": 0 } },
      { id: "tma-line", type: "line", source: "hunt", "source-layer": "tma",
        paint: { "line-color": "#00E676", "line-dasharray": [3, 2],
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.5, 13, 3] } },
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
  if (src.hunt) {
    layers.push(
      { id: "waterbodies", type: "fill", source: "hunt", "source-layer": "waterbodies",
        paint: { "fill-color": ["match", ["get", "kind"], "marsh", "#4DD0C1", WATER], "fill-opacity": 0.55,
          "fill-outline-color": "#B3E5FC" } },
      // intermittent: dashed and thinner; perennial: solid, on top
      { id: "streams-intermittent", type: "line", source: "hunt", "source-layer": "streams",
        filter: ["!=", ["get", "kind"], "perennial"],
        paint: { "line-color": WATER, "line-opacity": 0.85, "line-dasharray": [2, 1.5],
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 16, 1.6] } },
      { id: "streams", type: "line", source: "hunt", "source-layer": "streams",
        filter: ["==", ["get", "kind"], "perennial"], layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": WATER, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 16, 3] } },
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
      ...(src.hunt ? [
        // private parcels with owner names (county assessor data), from zoom 12
        { id: "parcels-hit", type: "fill", source: "hunt", "source-layer": "parcels", minzoom: 12,
          paint: { "fill-color": "#000", "fill-opacity": 0 } },
        { id: "parcels-line", type: "line", source: "hunt", "source-layer": "parcels", minzoom: 12,
          paint: { "line-color": "#FFF59D", "line-opacity": 0.85,
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 16, 1.6], "line-dasharray": [4, 2] } },
      ] : []),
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
  if (src.hunt) {
    const halo = { "text-halo-color": "rgba(0,0,0,.85)", "text-halo-width": 1.4 };
    layers.push(
      { id: "fires-label", type: "symbol", source: "hunt", "source-layer": "fires", minzoom: 10,
        layout: { visibility: "none", "text-field": ["concat", ["get", "name"], " ", ["to-string", ["get", "year"]]],
          "text-font": FONT, "text-size": 12, "symbol-placement": "point", "text-max-width": 8 },
        paint: { "text-color": byAge(FIRE_AGES), ...halo } },
      { id: "harvests-label", type: "symbol", source: "hunt", "source-layer": "harvests", minzoom: 14,
        layout: { visibility: "none", "text-field": ["concat", ["get", "kind"], "\n", ["to-string", ["get", "year"]]],
          "text-font": FONT, "text-size": 11, "text-max-width": 8 },
        paint: { "text-color": byAge(HARVEST_AGES), ...halo } },
      { id: "streams-label", type: "symbol", source: "hunt", "source-layer": "streams", minzoom: 13,
        filter: ["!=", ["get", "name"], ""],
        layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": FONT, "text-size": 11.5,
          "symbol-spacing": 400, "text-max-angle": 30 },
        paint: { "text-color": "#B3E5FC", "text-halo-color": "rgba(0,20,40,.9)", "text-halo-width": 1.4 } },
      { id: "springs", type: "circle", source: "hunt", "source-layer": "springs",
        paint: { "circle-color": "#00E5FF", "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3.5, 16, 7],
          "circle-stroke-color": "#003944", "circle-stroke-width": 1.5 } },
      { id: "springs-label", type: "symbol", source: "hunt", "source-layer": "springs", minzoom: 13,
        layout: { "text-field": ["case", ["==", ["get", "name"], ""], "Spring", ["get", "name"]], "text-font": FONT,
          "text-size": 11.5, "text-offset": [0, 1.1], "text-anchor": "top" },
        paint: { "text-color": "#B2F5FF", ...halo } },
      { id: "parcels-label", type: "symbol", source: "hunt", "source-layer": "parcels", minzoom: 14,
        layout: { "text-field": ["get", "owner"], "text-font": FONT, "text-size": 11, "text-max-width": 9,
          "symbol-placement": "point", "text-padding": 6 },
        paint: { "text-color": "#FFF59D", ...halo } },
      // saddles: hourglass-shaped low points on ridges
      { id: "saddles", type: "circle", source: "hunt", "source-layer": "saddles", minzoom: 12,
        layout: { visibility: "none" },
        paint: { "circle-color": "#FFFFFF", "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3, 16, 6],
          "circle-stroke-color": "#6A1B9A", "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 12, 2, 16, 3] } },
      { id: "saddles-label", type: "symbol", source: "hunt", "source-layer": "saddles", minzoom: 14,
        layout: { visibility: "none", "text-field": ["concat", "Saddle ", ["to-string", ["get", "elev_ft"]], " ft"],
          "text-font": FONT, "text-size": 11, "text-offset": [0, 1], "text-anchor": "top" },
        paint: { "text-color": "#F3E5F5", ...halo } },
      { id: "loss-label", type: "symbol", source: "hunt", "source-layer": "loss", minzoom: 14,
        layout: { visibility: "none", "text-field": ["concat", "Cut ", ["to-string", ["get", "year"]]],
          "text-font": FONT, "text-size": 11, "text-padding": 8 },
        paint: { "text-color": byAge(LOSS_AGES), ...halo } },
      { id: "tma-label", type: "symbol", source: "hunt", "source-layer": "tma", minzoom: 8,
        layout: { "symbol-placement": "line", "text-field": ["concat", ["get", "name"], " (TMA)"], "text-font": FONT,
          "text-size": 11.5, "symbol-spacing": 600 },
        paint: { "text-color": "#B9F6CA", ...halo } },
      // USGS place names: peaks get a small triangle-ish dot; the rest are text only
      { id: "names-peak", type: "circle", source: "hunt", "source-layer": "places", minzoom: 11,
        filter: ["all", ["!", ["has", "own"]], ["==", ["get", "kind"], "peak"]],
        paint: { "circle-color": "#FFE0B2", "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 2.5, 16, 4.5],
          "circle-stroke-color": "#4E342E", "circle-stroke-width": 1.2 } },
      { id: "names-label", type: "symbol", source: "hunt", "source-layer": "places", minzoom: 9,
        filter: ["all", ["!", ["has", "own"]], ["!=", ["get", "kind"], "spring"],
          ["any", ["==", ["get", "kind"], "town"], [">=", ["zoom"], ["match", ["get", "kind"], "peak", 11, "ridge", 12, 13]]]],
        layout: {
          "text-field": ["case", ["all", ["==", ["get", "kind"], "peak"], [">", ["get", "elev_ft"], 0]],
            ["concat", ["get", "name"], "\n", ["to-string", ["get", "elev_ft"]], " ft"], ["get", "name"]],
          "text-font": FONT, "text-size": ["match", ["get", "kind"], "town", 13, "peak", 12, 11.5],
          "text-offset": ["match", ["get", "kind"], "peak", ["literal", [0, 0.7]], ["literal", [0, 0]]],
          "text-anchor": ["match", ["get", "kind"], "peak", "top", "center"],
          "text-letter-spacing": ["match", ["get", "kind"], "ridge", 0.15, "basin", 0.1, 0], "text-padding": 4,
          "text-max-width": 8 },
        paint: { "text-color": ["match", ["get", "kind"], "town", "#FFFFFF", "peak", "#FFE0B2", "gap", "#E1BEE7",
          "falls", "#B3E5FC", "#F5F5DC"], ...halo } },
      // named spots set per area, always shown
      { id: "places", type: "circle", source: "hunt", "source-layer": "places", filter: ["has", "own"],
        paint: { "circle-color": "#FFD54F", "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 16, 7],
          "circle-stroke-color": "#3E2723", "circle-stroke-width": 2 } },
      { id: "places-label", type: "symbol", source: "hunt", "source-layer": "places", filter: ["has", "own"],
        layout: { "text-field": ["case", [">", ["get", "elev_ft"], 0],
            ["concat", ["get", "name"], "\n", ["to-string", ["get", "elev_ft"]], " ft"], ["get", "name"]],
          "text-font": FONT, "text-size": ["interpolate", ["linear"], ["zoom"], 8, 12, 14, 15],
          "text-offset": [0, 0.9], "text-anchor": "top", "text-allow-overlap": true, "text-ignore-placement": true },
        paint: { "text-color": "#FFE082", "text-halo-color": "rgba(0,0,0,.9)", "text-halo-width": 1.6 } },
    );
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
    if (names.some((n) => id === n || ((n.endsWith("-detail") || MULTI_PREFIXES.has(n))
        && /^\d+$/.test(id.slice(n.length + 1)) && id.startsWith(`${n}-`)))) {
      map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
  }
}
