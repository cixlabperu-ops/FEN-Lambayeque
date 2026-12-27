import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { LAMBAYEQUE_DISTRICT_PATHS } from "@/components/senamhi/lambayeque-map-paths.js";

const IDESEP_BASE = "https://idesep.senamhi.gob.pe/geoserver";
const INTEROP_BASE = "https://interoperabilidad.senamhi.gob.pe/api";

const NOWCAST_MIN_INTERVAL_SEC = 300; // 5 min (0 cuota API, directo desde IDESEP WFS)
const STATIONS_MIN_INTERVAL_SEC = 1200; // 20 min (<= 72 * 7 = 504 req/día << 1,000)
const NOWCAST_LEASE_SEC = 45;
const STATIONS_LEASE_SEC = 60;
const FETCH_TIMEOUT_MS = 12000;
const REAL_24H_MS = 24 * 60 * 60 * 1000;
const PERU_OFFSET_MS = 5 * 60 * 60 * 1000;
const NOWCAST_SOURCE_LABEL = "Satélite GOES-19 (SENAMHI)";
const NOWCAST_MIN_AREA_PCT = 0.5;
const DISTRICT_SAMPLE_GRID_BASE = 52;
const DISTRICT_SAMPLE_MIN_INSIDE = 250;
const DISTRICT_SAMPLE_GRID_MAX = 84;

// Proyección compartida con lambayeque-map-paths.js (viewBox 0 0 320 320)
const MAP_VIEW_W = 320.0;
const MAP_VIEW_H = 320.0;
const MAP_LON_MIN = -80.82;
const MAP_LON_MAX = -78.93;
const MAP_LAT_MIN = -7.27;
const MAP_LAT_MAX = -5.39;

export const LAMBAYEQUE_AUTO_STATION_IDS = [
  "105138", // LA ESTANCIA (Olmos)
  "106137", // CHICLAYO
  "106140", // VISTA FLORIDA
  "106142", // MOTUPE (EAMA · Motupe / Salas)
  "106147", // REQUE (EMA · Reque / Etén / Etén Puerto / Monsefú / Santa Rosa)
  "106148", // LAMBAYEQUE (EMA · Lambayeque / Mochumí / Mórrope / San José)
  "47201542", // TONGORRAPE (EMA · Chóchope)
] as const;

const NOWCAST_META: Record<
  number,
  { label: string; short: string; badge: string }
> = {
  0: { label: "Sin lluvias intensas", short: "Sin aviso", badge: "blanco" },
  1: {
    label: "Lluvia moderada (Nivel 1)",
    short: "Lluvia moderada",
    badge: "amarillo",
  },
  2: {
    label: "Lluvia fuerte (Nivel 2)",
    short: "Lluvia fuerte",
    badge: "naranja",
  },
  3: {
    label: "Lluvia extrema (Nivel 3)",
    short: "Lluvia extrema",
    badge: "rojo",
  },
};

export interface SenamhiPayloadLike {
  actualizado_en: string;
  distritos: Array<{
    ubigeo?: string;
    centroide?: [number, number];
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface NowcastCoverageItem {
  nivel: number;
  categoria: string;
  badge: string;
  porcentaje: number;
  pp_min_mm?: number | null;
  pp_max_mm?: number | null;
}

export interface NowcastEntry {
  aviso_numero: string;
  fuente: string;
  corrida_peru: string;
  validez_peru: string;
  vigencia_texto: string;
  nivel_maximo: number;
  categoria: string;
  badge: string;
  porcentaje_territorio: number;
  pp_min_mm: number | null;
  pp_max_mm: number | null;
  cobertura_territorio: NowcastCoverageItem[];
  texto_resumen: string;
}

interface StationLivePatch {
  precipitacion_24h_mm: number;
  ultima_actualizacion: string;
  detalle_24h: string;
}

type Pt2D = [number, number];
type BBox2D = [number, number, number, number]; // minX, minY, maxX, maxY

interface Ring2D {
  pts: Pt2D[];
  bbox: BBox2D;
}

interface PolyWithHoles2D {
  exterior: Ring2D;
  holes: Ring2D[];
  ppMin: number | null;
  ppMax: number | null;
  isUnboundedMax: boolean;
}

interface DistrictPoly2D {
  ubigeo: string;
  rings: Ring2D[];
  bbox: BBox2D;
  samples: Pt2D[];
}

function projectLonLat(lon: number, lat: number): Pt2D {
  const x = ((lon - MAP_LON_MIN) / (MAP_LON_MAX - MAP_LON_MIN)) * MAP_VIEW_W;
  const y = ((MAP_LAT_MAX - lat) / (MAP_LAT_MAX - MAP_LAT_MIN)) * MAP_VIEW_H;
  return [x, y];
}

function computeBBox(pts: Pt2D[]): BBox2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function bboxesOverlap(a: BBox2D, b: BBox2D): boolean {
  return !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
}

function pointInRing(px: number, py: number, ring: Pt2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInBBox(px: number, py: number, bbox: BBox2D): boolean {
  return px >= bbox[0] && px <= bbox[2] && py >= bbox[1] && py <= bbox[3];
}

function pointInPolyWithHoles(
  px: number,
  py: number,
  poly: PolyWithHoles2D
): boolean {
  if (!pointInBBox(px, py, poly.exterior.bbox)) return false;
  if (!pointInRing(px, py, poly.exterior.pts)) return false;
  for (const hole of poly.holes) {
    if (pointInBBox(px, py, hole.bbox) && pointInRing(px, py, hole.pts)) {
      return false;
    }
  }
  return true;
}

function buildDistrictSamples(rings: Ring2D[], bbox: BBox2D): Pt2D[] {
  const [minX, minY, maxX, maxY] = bbox;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX <= 0 || spanY <= 0) {
    return rings[0]?.pts.slice(0, 1) || [];
  }

  let samples: Pt2D[] = [];
  for (
    let gridN = DISTRICT_SAMPLE_GRID_BASE;
    gridN <= DISTRICT_SAMPLE_GRID_MAX;
    gridN += 16
  ) {
    const pts: Pt2D[] = [];
    for (let ix = 0; ix < gridN; ix++) {
      const px = minX + ((ix + 0.5) / gridN) * spanX;
      for (let iy = 0; iy < gridN; iy++) {
        const py = minY + ((iy + 0.5) / gridN) * spanY;
        const inDistrict = rings.some(
          (r) => pointInBBox(px, py, r.bbox) && pointInRing(px, py, r.pts)
        );
        if (inDistrict) pts.push([px, py]);
      }
    }
    samples = pts;
    if (samples.length >= DISTRICT_SAMPLE_MIN_INSIDE) break;
  }

  if (samples.length === 0) {
    return [[(minX + maxX) / 2, (minY + maxY) / 2]];
  }
  return samples;
}

let cachedDistrictPolys: Map<string, DistrictPoly2D> | null = null;

function getDistrictPolys(): Map<string, DistrictPoly2D> {
  if (cachedDistrictPolys) return cachedDistrictPolys;
  const map = new Map<string, DistrictPoly2D>();
  const rawPaths = LAMBAYEQUE_DISTRICT_PATHS as Record<string, string>;

  for (const [ubigeo, pathStr] of Object.entries(rawPaths)) {
    const rings: Ring2D[] = [];
    const subpaths = String(pathStr || "").split("Z");
    for (const sp of subpaths) {
      const nums = sp.match(/-?\d+(?:\.\d+)?/g);
      if (!nums || nums.length < 6) continue;
      const pts: Pt2D[] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push([Number(nums[i]), Number(nums[i + 1])]);
      }
      if (pts.length >= 3) {
        rings.push({ pts, bbox: computeBBox(pts) });
      }
    }
    if (rings.length > 0) {
      const allPts = rings.flatMap((r) => r.pts);
      const bbox = computeBBox(allPts);
      const samples = buildDistrictSamples(rings, bbox);
      map.set(ubigeo, { ubigeo, rings, bbox, samples });
    }
  }
  cachedDistrictPolys = map;
  return map;
}

function formatPeruNow(nowMs: number = Date.now()): string {
  const peruDate = new Date(nowMs - 5 * 60 * 60 * 1000);
  const y = peruDate.getUTCFullYear();
  const mo = String(peruDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(peruDate.getUTCDate()).padStart(2, "0");
  const h = String(peruDate.getUTCHours()).padStart(2, "0");
  const mi = String(peruDate.getUTCMinutes()).padStart(2, "0");
  const s = String(peruDate.getUTCSeconds()).padStart(2, "0");
  return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

export function parseRainValue(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  let num: number;
  if (typeof raw === "string") {
    const s = raw.trim().toUpperCase();
    if (s === "T") return 0.0;
    if (
      s === "" ||
      s === "S/D" ||
      s === "SD" ||
      s === "NULL" ||
      s === "-999" ||
      s === "-999.0" ||
      s === "NA" ||
      s === "N/A"
    ) {
      return null;
    }
    num = Number(s);
    if (!Number.isFinite(num)) return null;
  } else if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    num = raw;
  } else {
    return null;
  }
  if (num <= -900) return null;
  if (num >= -890 && num < 0) return Math.max(0, num + 888);
  return Math.max(0, num);
}

/**
 * Parsea fecha/hora local de Perú (UTC-5) devuelta por SENAMHI (`DD/MM/YYYY` + `HH:MM`
 * o `YYYY-MM-DD` + `HH:MM`) a timestamp Unix en milisegundos.
 */
export function parsePeruReadingEpochMs(
  dateStr: string,
  timeStr: string
): number | null {
  const d = String(dateStr || "").trim();
  const t = String(timeStr || "").trim();
  if (!d) return null;

  let year: number;
  let month: number;
  let day: number;

  const dmy = d.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const ymd = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
  } else if (ymd) {
    year = Number(ymd[1]);
    month = Number(ymd[2]);
    day = Number(ymd[3]);
  } else {
    return null;
  }

  let hour = 0;
  let minute = 0;
  const hm = t.match(/^(\d{1,2}):(\d{2})/);
  if (hm) {
    hour = Number(hm[1]);
    minute = Number(hm[2]);
  }

  return Date.UTC(year, month - 1, day, hour + 5, minute, 0, 0);
}

interface RawTimeSeriesReading {
  date?: string;
  time?: string;
  values?: Array<{ column?: string; value?: unknown }>;
}

/**
 * Calcula la ventana meteorológica oficial SENAMHI/OMM de 24 horas (7:00 am → 7:00 am hora Perú, UTC-5)
 * más reciente ya cerrada respecto a `nowMs`.
 * - Si son >= 07:00 am hoy: (ayer 07:00, hoy 07:00]  -> lecturas horarias 08:00 (ayer) .. 07:00 (hoy).
 * - Si son < 07:00 am hoy:  (anteayer 07:00, ayer 07:00] -> ciclo completo anterior.
 */
export function getLatest7amWindowPeru(nowMs: number = Date.now()): {
  windowStartMs: number;
  windowEndMs: number;
  startDdMm: string;
  endDdMm: string;
  endDateTimeLabel: string;
} {
  const peruNow = new Date(nowMs - PERU_OFFSET_MS);
  const y = peruNow.getUTCFullYear();
  const mo = peruNow.getUTCMonth();
  const d = peruNow.getUTCDate();
  const h = peruNow.getUTCHours();

  // 07:00 hora Perú (UTC-5) equivale a 12:00 UTC
  const endDay = h >= 7 ? d : d - 1;
  const windowEndMs = Date.UTC(y, mo, endDay, 12, 0, 0, 0);
  const windowStartMs = windowEndMs - REAL_24H_MS;

  const startPe = new Date(windowStartMs - PERU_OFFSET_MS);
  const endPe = new Date(windowEndMs - PERU_OFFSET_MS);
  const pad2 = (n: number) => String(n).padStart(2, "0");

  const startDdMm = `${pad2(startPe.getUTCDate())}/${pad2(startPe.getUTCMonth() + 1)}`;
  const endDdMm = `${pad2(endPe.getUTCDate())}/${pad2(endPe.getUTCMonth() + 1)}`;
  const endDateTimeLabel = `${pad2(endPe.getUTCDate())}/${pad2(endPe.getUTCMonth() + 1)}/${endPe.getUTCFullYear()} 07:00`;

  return { windowStartMs, windowEndMs, startDdMm, endDdMm, endDateTimeLabel };
}

/**
 * Calcula lluvia acumulada estrictamente en el día pluviométrico oficial SENAMHI
 * de 7:00 am a 7:00 am del día siguiente (24 lecturas horarias: 08:00 → 07:00 hora Perú).
 */
export function computeStrict24hAutoPatch(
  readings: RawTimeSeriesReading[],
  nowMs: number = Date.now()
): StationLivePatch | null {
  const validPts: Array<{
    date: string;
    time: string;
    epochMs: number;
    val: number;
  }> = [];

  for (const r of readings) {
    const rainEntry = (r.values || []).find((v) => v.column === "N_LLUVIA");
    const val = parseRainValue(rainEntry?.value);
    if (val === null) continue;
    const dateStr = String(r.date || "").trim();
    const timeStr = String(r.time || "").trim();
    const epochMs = parsePeruReadingEpochMs(dateStr, timeStr);
    if (epochMs === null) continue;
    validPts.push({ date: dateStr, time: timeStr, epochMs, val });
  }

  if (validPts.length === 0) return null;
  validPts.sort((a, b) => a.epochMs - b.epochMs);

  const { windowStartMs, windowEndMs, startDdMm, endDdMm } =
    getLatest7amWindowPeru(nowMs);
  const in24h = validPts.filter(
    (p) => p.epochMs > windowStartMs && p.epochMs <= windowEndMs
  );

  if (in24h.length > 0) {
    const sum = in24h.reduce((acc, p) => acc + p.val, 0);
    const last = in24h[in24h.length - 1];
    const lastTs = `${last.date} ${last.time}`.trim();
    return {
      precipitacion_24h_mm: Math.round(sum * 10) / 10,
      ultima_actualizacion: lastTs,
      detalle_24h: `7:00 am – 7:00 am (${startDdMm} → ${endDdMm} · ${in24h.length}/24 lecturas)`,
    };
  }

  const latest = validPts[validPts.length - 1];
  const lastTs = `${latest.date} ${latest.time}`.trim();
  return {
    precipitacion_24h_mm: 0.0,
    ultima_actualizacion: lastTs,
    detalle_24h: `Sin lecturas en ventana 7:00 am – 7:00 am (${startDdMm} → ${endDdMm}; último corte ${lastTs})`,
  };
}

function fmtCodePeru(ms: number): string {
  const d = new Date(ms - 5 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const h = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${y}${mo}${day}-${h}${mi}`;
}

function fmtHhmmPeru(ms: number): string {
  const d = new Date(ms - 5 * 60 * 60 * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function fmtDdMmYyyyHhmmPeru(ms: number): { full: string; ddmm: string; hhmm: string } {
  const d = new Date(ms - 5 * 60 * 60 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const y = d.getUTCFullYear();
  const hhmm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  return { full: `${dd}/${mo}/${y} ${hhmm}`, ddmm: `${dd}/${mo}`, hhmm };
}

export interface WfsGeoJsonFeature {
  properties?: {
    nivel?: unknown;
    ppmin?: unknown;
    ppmax?: unknown;
    [k: string]: unknown;
  };
  geometry?: { type?: string; coordinates?: unknown };
}

function parsePrecipBound(
  raw: unknown,
  isMax: boolean
): { value: number | null; isUnbounded: boolean } {
  if (raw === null || raw === undefined || raw === "") {
    return { value: null, isUnbounded: false };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return { value: null, isUnbounded: false };
  }
  // SENAMHI utiliza 999 en ppmax para umbrales abiertos (ej. > 30 mm en Nivel 3)
  if (isMax && num >= 900) {
    return { value: null, isUnbounded: true };
  }
  return { value: Math.round(num * 10) / 10, isUnbounded: false };
}

function extractProjectedPolysWithHoles(
  geom: WfsGeoJsonFeature["geometry"],
  ppMin: number | null,
  ppMax: number | null,
  isUnboundedMax: boolean
): PolyWithHoles2D[] {
  if (!geom || !geom.coordinates) return [];
  const rawPolys: number[][][][] =
    geom.type === "Polygon"
      ? [geom.coordinates as number[][][]]
      : geom.type === "MultiPolygon"
        ? (geom.coordinates as number[][][][])
        : [];
  const polys: PolyWithHoles2D[] = [];
  for (const poly of rawPolys) {
    const ext = poly[0];
    if (!Array.isArray(ext) || ext.length < 3) continue;
    const extPts: Pt2D[] = ext.map(([lon, lat]) => projectLonLat(lon, lat));
    const holes: Ring2D[] = [];
    for (let h = 1; h < poly.length; h++) {
      const rawHole = poly[h];
      if (!Array.isArray(rawHole) || rawHole.length < 3) continue;
      const holePts: Pt2D[] = rawHole.map(([lon, lat]) =>
        projectLonLat(lon, lat)
      );
      holes.push({ pts: holePts, bbox: computeBBox(holePts) });
    }
    polys.push({
      exterior: { pts: extPts, bbox: computeBBox(extPts) },
      holes,
      ppMin,
      ppMax,
      isUnboundedMax,
    });
  }
  return polys;
}

function parseLevelInt(raw: unknown): number {
  const m = String(raw ?? "").match(/\d/);
  return m ? Number(m[0]) : 0;
}

/**
 * Evalúa la intersección real (respetando huecos interiores y umbral mínimo >= 0.5% del área)
 * de los polígonos WFS GOES-19 contra los distritos solicitados, extrayendo además el rango
 * estimado de precipitación (ppmin / ppmax en mm) reportado por SENAMHI.
 */
export function evaluateNowcastHorizon(
  feats: WfsGeoJsonFeature[],
  ubigeos: string[],
  metaTime: {
    runShort: string;
    emFull: string;
    emHhmm: string;
    endHhmm: string;
  }
): Map<string, NowcastEntry> {
  const polysByLvl = new Map<number, PolyWithHoles2D[]>();
  for (const f of feats) {
    const lvl = Math.min(3, Math.max(0, parseLevelInt(f.properties?.nivel)));
    if (lvl < 1) continue;
    const minBound = parsePrecipBound(f.properties?.ppmin, false);
    const maxBound = parsePrecipBound(f.properties?.ppmax, true);
    const polys = extractProjectedPolysWithHoles(
      f.geometry,
      minBound.value,
      maxBound.value,
      maxBound.isUnbounded
    );
    if (polys.length === 0) continue;
    const list = polysByLvl.get(lvl) || [];
    list.push(...polys);
    polysByLvl.set(lvl, list);
  }

  const distPolys = getDistrictPolys();
  const vigTxt = `Vigente: ${metaTime.emHhmm} → ${metaTime.endHhmm} h`;
  const resMap = new Map<string, NowcastEntry>();

  for (const ub of ubigeos) {
    const dPoly = distPolys.get(ub);
    const cov: NowcastCoverageItem[] = [];
    const ppStatsByLvl = new Map<
      number,
      { min: number | null; max: number | null; unbounded: boolean }
    >();

    if (dPoly && dPoly.samples.length > 0) {
      // Filtrar por bbox qué polígonos pueden tocar este distrito
      const candidateLvls: Array<{ lvl: number; polys: PolyWithHoles2D[] }> = [];
      for (const lvl of [3, 2, 1]) {
        const list = polysByLvl.get(lvl);
        if (!list) continue;
        const overlapping = list.filter((p) =>
          bboxesOverlap(dPoly.bbox, p.exterior.bbox)
        );
        if (overlapping.length > 0) {
          candidateLvls.push({ lvl, polys: overlapping });
        }
      }

      if (candidateLvls.length > 0) {
        const countsByLvl = new Map<number, number>();

        for (const [px, py] of dPoly.samples) {
          for (const { lvl, polys } of candidateLvls) {
            let hitLevel = false;
            for (const p of polys) {
              if (pointInPolyWithHoles(px, py, p)) {
                hitLevel = true;
                let st = ppStatsByLvl.get(lvl);
                if (!st) {
                  st = { min: null, max: null, unbounded: false };
                  ppStatsByLvl.set(lvl, st);
                }
                if (p.ppMin !== null) {
                  st.min = st.min === null ? p.ppMin : Math.min(st.min, p.ppMin);
                }
                if (p.isUnboundedMax) {
                  st.unbounded = true;
                } else if (p.ppMax !== null) {
                  st.max = st.max === null ? p.ppMax : Math.max(st.max, p.ppMax);
                }
              }
            }
            if (hitLevel) {
              countsByLvl.set(lvl, (countsByLvl.get(lvl) || 0) + 1);
              // Prioridad exclusiva 3 > 2 > 1 (equivalente a remaining.difference en Shapely)
              break;
            }
          }
        }

        const totalSamples = dPoly.samples.length;
        for (const lvl of [3, 2, 1]) {
          const hits = countsByLvl.get(lvl) || 0;
          if (hits === 0) continue;
          const pct = (hits / totalSamples) * 100.0;
          if (pct >= NOWCAST_MIN_AREA_PCT) {
            const st = ppStatsByLvl.get(lvl);
            cov.push({
              nivel: lvl,
              categoria: NOWCAST_META[lvl].label,
              badge: NOWCAST_META[lvl].badge,
              porcentaje: Math.round(pct * 10) / 10,
              pp_min_mm: st?.min ?? null,
              pp_max_mm: st?.unbounded ? null : (st?.max ?? null),
            });
          }
        }
      }
    }

    let maxLvl = 0;
    let covTot = 0.0;
    let ppMinMm: number | null = null;
    let ppMaxMm: number | null = null;
    let textoResumen = "Sin lluvias intensas previstas en el distrito";

    if (cov.length > 0) {
      maxLvl = Math.max(...cov.map((c) => c.nivel));
      covTot =
        Math.round(
          Math.min(
            100.0,
            cov.reduce((acc, c) => acc + c.porcentaje, 0)
          ) * 10
        ) / 10;

      const topStats = ppStatsByLvl.get(maxLvl);
      if (topStats?.unbounded) {
        ppMinMm = topStats.min;
        ppMaxMm = null;
      } else {
        const mins = cov
          .map((c) => c.pp_min_mm)
          .filter((v): v is number => typeof v === "number");
        const maxs = cov
          .map((c) => c.pp_max_mm)
          .filter((v): v is number => typeof v === "number");
        ppMinMm = mins.length > 0 ? Math.min(...mins) : null;
        ppMaxMm = maxs.length > 0 ? Math.max(...maxs) : null;
      }

      textoResumen = cov
        .map((c) => `${c.categoria} (${Math.round(c.porcentaje)}% del territorio)`)
        .join(" · ");
    }

    const meta = NOWCAST_META[maxLvl] || NOWCAST_META[0];
    resMap.set(ub, {
      aviso_numero: `Corrida ${metaTime.runShort}`,
      fuente: NOWCAST_SOURCE_LABEL,
      corrida_peru: metaTime.emFull,
      validez_peru: metaTime.endHhmm,
      vigencia_texto: vigTxt,
      nivel_maximo: maxLvl,
      categoria: meta.label,
      badge: meta.badge,
      porcentaje_territorio: covTot,
      pp_min_mm: ppMinMm,
      pp_max_mm: ppMaxMm,
      cobertura_territorio: cov,
      texto_resumen: textoResumen,
    });
  }

  return resMap;
}

/**
 * Obtiene Nowcasting 1h y 2h directamente desde `idesep.senamhi.gob.pe` (accesible
 * desde Vercel `iad1`, 0 consumo de cuota) probando en paralelo los bloques recientes
 * de 10 minutos e intersectando los polígonos reales con los 38 distritos de Lambayeque.
 */
async function fetchLiveNowcastingFromIdesep(
  ubigeos: string[]
): Promise<Record<string, { "1h": NowcastEntry; "2h": NowcastEntry }> | null> {
  try {
    const nowMs = Date.now();
    const tenMinMs = 10 * 60 * 1000;
    const floorMs = Math.floor(nowMs / tenMinMs) * tenMinMs;

    // Probar en paralelo los últimos 6 bloques de 10 min (última hora)
    const candidates = [0, 1, 2, 3, 4, 5].map((step) => {
      const emMs = floorMs - step * tenMinMs;
      const v1Ms = emMs + 60 * 60 * 1000;
      const v2Ms = emMs + 2 * 60 * 60 * 1000;
      const emCode = fmtCodePeru(emMs);
      return {
        emMs,
        v1Ms,
        v2Ms,
        fich1h: `nowcasting_${emCode}_forecast_${fmtCodePeru(v1Ms)}_web`,
        fich2h: `nowcasting_${emCode}_forecast_${fmtCodePeru(v2Ms)}_web`,
      };
    });

    const probeResults = await Promise.allSettled(
      candidates.map(async (c) => {
        const probeUrl =
          `${IDESEP_BASE}/g_nowcasting/ows?service=WFS&version=1.0.0&request=GetFeature` +
          `&typeName=g_nowcasting:view_nowcasting&outputFormat=application/json` +
          `&propertyName=fichero&maxFeatures=1&viewparams=fichero:${encodeURIComponent(c.fich1h)}`;
        const res = await fetch(probeUrl, {
          headers: { Accept: "application/json", "User-Agent": "FEN-Lambayeque-Live/2.3" },
          cache: "no-store",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const gj = (await res.json()) as { features?: unknown[] };
        return Array.isArray(gj.features) && gj.features.length > 0 ? c : null;
      })
    );

    let winner: (typeof candidates)[number] | null = null;
    for (const r of probeResults) {
      if (r.status === "fulfilled" && r.value) {
        winner = r.value;
        break; // candidates está ordenado del más reciente al más antiguo
      }
    }

    if (!winner) {
      console.warn("[senamhiLive] No se encontró corrida GOES-19 en los últimos 60 min en IDESEP.");
      return null;
    }

    // Descargar en paralelo los polígonos reales de 1h y 2h en bbox Lambayeque
    const fetchHorizon = async (fich: string): Promise<WfsGeoJsonFeature[] | null> => {
      const url =
        `${IDESEP_BASE}/g_nowcasting/ows?service=WFS&version=1.0.0&request=GetFeature` +
        `&typeName=g_nowcasting:view_nowcasting&outputFormat=application/json&srsName=EPSG:4326` +
        `&bbox=-80.7,-7.3,-79.0,-5.4,EPSG:4326&viewparams=fichero:${encodeURIComponent(fich)}`;
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "FEN-Lambayeque-Live/2.3" },
        cache: "no-store",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const gj = (await res.json()) as { features?: WfsGeoJsonFeature[] };
      return Array.isArray(gj.features) ? gj.features : [];
    };

    const [feats1h, feats2h] = await Promise.all([
      fetchHorizon(winner.fich1h),
      fetchHorizon(winner.fich2h),
    ]);
    if (feats1h === null || feats2h === null) return null;

    const emFmt = fmtDdMmYyyyHhmmPeru(winner.emMs);
    const end1 = fmtHhmmPeru(winner.v1Ms);
    const end2 = fmtHhmmPeru(winner.v2Ms);
    const runShort = `${emFmt.ddmm} · ${emFmt.hhmm} h`;

    const map1h = evaluateNowcastHorizon(feats1h, ubigeos, {
      runShort,
      emFull: emFmt.full,
      emHhmm: emFmt.hhmm,
      endHhmm: end1,
    });
    const map2h = evaluateNowcastHorizon(feats2h, ubigeos, {
      runShort,
      emFull: emFmt.full,
      emHhmm: emFmt.hhmm,
      endHhmm: end2,
    });

    const out: Record<string, { "1h": NowcastEntry; "2h": NowcastEntry }> = {};
    for (const ub of ubigeos) {
      out[ub] = { "1h": map1h.get(ub)!, "2h": map2h.get(ub)! };
    }
    return out;
  } catch (err) {
    console.error("[senamhiLive] Error consultando Nowcasting IDESEP:", err);
    return null;
  }
}

async function fetchLiveAutoStations(
  apiKey: string
): Promise<Record<string, StationLivePatch> | null> {
  const nowMs = Date.now();
  const results = await Promise.allSettled(
    LAMBAYEQUE_AUTO_STATION_IDS.map(async (sid) => {
      const res = await fetch(
        `${INTEROP_BASE}/stations/${encodeURIComponent(sid)}/time-series`,
        {
          headers: {
            Accept: "application/json",
            apikey: apiKey,
            "User-Agent": "FEN-Lambayeque-Live/2.3",
          },
          cache: "no-store",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for station ${sid}`);
      }
      const json = (await res.json()) as {
        data?: { readings?: RawTimeSeriesReading[] };
      };
      const patch = computeStrict24hAutoPatch(json?.data?.readings || [], nowMs);
      return { sid, patch };
    })
  );

  const updates: Record<string, StationLivePatch> = {};
  for (const r of results) {
    if (r.status === "fulfilled" && r.value.patch) {
      updates[r.value.sid] = r.value.patch;
    } else if (r.status === "rejected") {
      console.error("[senamhiLive] Error estación automática:", r.reason);
    }
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * Intenta refrescar Nowcasting (cada 5 min desde IDESEP WFS, 0 cuota) y las 6
 * estaciones automáticas (cada 20 min desde Interoperabilidad, <= 432 req/día)
 * usando candados atómicos en PostgreSQL.
 */
export async function maybeRefreshSenamhiLive(
  currentPayload: SenamhiPayloadLike
): Promise<{ payload: SenamhiPayloadLike; refreshed: string[] }> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    return { payload: currentPayload, refreshed: [] };
  }

  const senamhiApiKey = process.env.SENAMHI_API_KEY?.trim() || "";
  const admin = createSupabaseAdminClient();

  const [nowcastLockRes, stationsLockRes] = await Promise.all([
    admin.rpc("try_acquire_senamhi_refresh_lock", {
      p_kind: "nowcast",
      p_min_interval_seconds: NOWCAST_MIN_INTERVAL_SEC,
      p_lock_lease_seconds: NOWCAST_LEASE_SEC,
    }),
    senamhiApiKey
      ? admin.rpc("try_acquire_senamhi_refresh_lock", {
          p_kind: "stations",
          p_min_interval_seconds: STATIONS_MIN_INTERVAL_SEC,
          p_lock_lease_seconds: STATIONS_LEASE_SEC,
        })
      : Promise.resolve({ data: false, error: null }),
  ]);

  const gotNowcastLock = !nowcastLockRes.error && nowcastLockRes.data === true;
  const gotStationsLock =
    !stationsLockRes.error && stationsLockRes.data === true;

  if (!gotNowcastLock && !gotStationsLock) {
    return { payload: currentPayload, refreshed: [] };
  }

  const ubigeos = currentPayload.distritos
    .map((d) => String(d.ubigeo || "").trim())
    .filter(Boolean);

  const [nowcastPatch, stationsPatch] = await Promise.all([
    gotNowcastLock
      ? fetchLiveNowcastingFromIdesep(ubigeos)
      : Promise.resolve(null),
    gotStationsLock
      ? fetchLiveAutoStations(senamhiApiKey)
      : Promise.resolve(null),
  ]);

  const releaseCalls: PromiseLike<unknown>[] = [];
  if (gotNowcastLock && !nowcastPatch) {
    releaseCalls.push(
      admin.rpc("release_senamhi_refresh_lock", {
        p_kind: "nowcast",
        p_cooldown_seconds: 60,
      })
    );
  }
  if (gotStationsLock && !stationsPatch) {
    releaseCalls.push(
      admin.rpc("release_senamhi_refresh_lock", {
        p_kind: "stations",
        p_cooldown_seconds: 60,
      })
    );
  }
  if (releaseCalls.length > 0) {
    await Promise.allSettled(releaseCalls);
  }

  if (!nowcastPatch && !stationsPatch) {
    return { payload: currentPayload, refreshed: [] };
  }

  const { data: mergedPayload, error: patchError } = await admin.rpc(
    "apply_senamhi_live_patch",
    {
      p_nowcast_by_ubigeo: nowcastPatch,
      p_stations_by_id: stationsPatch,
      p_actualizado_en: formatPeruNow(),
    }
  );

  if (
    patchError ||
    !mergedPayload ||
    typeof mergedPayload !== "object" ||
    !Array.isArray((mergedPayload as SenamhiPayloadLike).distritos)
  ) {
    console.error("[senamhiLive] Error aplicando parche atómico:", patchError);
    return { payload: currentPayload, refreshed: [] };
  }

  const refreshed: string[] = [];
  if (nowcastPatch) refreshed.push("nowcast");
  if (stationsPatch) refreshed.push("stations");

  console.info(
    `[senamhiLive] Refresco en vivo OK (${refreshed.join("+")}) -> actualizado_en=${(mergedPayload as SenamhiPayloadLike).actualizado_en}`
  );

  return {
    payload: mergedPayload as SenamhiPayloadLike,
    refreshed,
  };
}
