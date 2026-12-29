import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { LAMBAYEQUE_DISTRICT_PATHS } from "@/components/senamhi/lambayeque-map-paths.js";

const IDESEP_BASE = "https://idesep.senamhi.gob.pe/geoserver";
const INTEROP_BASE = "https://interoperabilidad.senamhi.gob.pe/api";

const NOWCAST_MIN_INTERVAL_SEC = 300; // 5 min (0 cuota API, directo desde IDESEP WFS)
const ADVISORIES_MIN_INTERVAL_SEC = 900; // 15 min (0 cuota API, Aviso 24h + Mapa SVG + Quebradas desde IDESEP WFS)
const STATIONS_MIN_INTERVAL_SEC = 1200; // 20 min (<= 72 * 7 = 504 req/día << 1,000)
const NOWCAST_LEASE_SEC = 45;
const ADVISORIES_LEASE_SEC = 45;
const STATIONS_LEASE_SEC = 60;
const FETCH_TIMEOUT_MS = 12000;
const IDESEP_TOTAL_BUDGET_MS = 32000; // Presupuesto estricto total para toda la pista IDESEP (dentro de lease 45s y maxDuration 60s)
const IDESEP_MIN_REMAINING_MS = 2000; // No iniciar otra petición IDESEP si queda menos de 2 s de presupuesto
// Arranque en frío contra 190.119.131.56 (~40-55% de descarte de TCP SYN en puertos efímeros):
// 5 intentos secuenciales rotando socket nuevo (último de 7.5s cubre reintento SYN #3 de RFC 6298 a ~7.2s).
// Una vez abierto el socket keep-alive, el resto de peticiones demora ~100-400 ms c/u.
const IDESEP_COLD_PROBE_TIMEOUTS_MS = [3800, 3800, 3800, 4200, 7500] as const;
const IDESEP_COLD_DATA_TIMEOUTS_MS = [4500, 4500, 4500, 5500, 7500] as const;
const IDESEP_WARM_PROBE_TIMEOUTS_MS = [3800, 4200, 6500] as const;
const IDESEP_WARM_DATA_TIMEOUTS_MS = [5500, 6000, 7500] as const;
const IDESEP_RETRY_DELAY_MS = 250;
const NOWCAST_IMAGE_STALE_SEC = 40 * 60; // 40 min (cubre lag normal 15-28 min de GOES-19 sin falsos positivos)
const MIN_FRESH_GRACE_SEC = 60; // Gracia de 60s tras cualquier escritura reciente en Supabase
const REAL_24H_MS = 24 * 60 * 60 * 1000;
const PERU_OFFSET_MS = 5 * 60 * 60 * 1000;
const NOWCAST_SOURCE_LABEL = "Satélite GOES-19 (SENAMHI)";
const NOWCAST_MIN_AREA_PCT = 0.5;
const AVISO_24H_MIN_AREA_PCT = 0.5;
const QUEBRADA_MIN_AREA_PCT = 0.1;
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

const MONTH_ES: Record<number, string> = {
  1: "ene",
  2: "feb",
  3: "mar",
  4: "abr",
  5: "may",
  6: "jun",
  7: "jul",
  8: "ago",
  9: "set",
  10: "oct",
  11: "nov",
  12: "dic",
};

const AVISO_24H_META: Record<
  number,
  { label: string; short: string; badge: string }
> = {
  1: { label: "Nivel 1 · Sin peligro", short: "Sin peligro", badge: "blanco" },
  2: {
    label: "Nivel 2 · Peligro moderado",
    short: "Peligro moderado",
    badge: "amarillo",
  },
  3: {
    label: "Nivel 3 · Peligro fuerte",
    short: "Peligro fuerte",
    badge: "naranja",
  },
  4: {
    label: "Nivel 4 · Peligro extremo",
    short: "Peligro extremo",
    badge: "rojo",
  },
};

const QUEBRADA_META: Record<
  number,
  { label: string; short: string; badge: string }
> = {
  0: {
    label: "Sin aviso de activación",
    short: "Sin aviso",
    badge: "blanco",
  },
  2: {
    label: "Nivel 2 · Peligro moderado",
    short: "Peligro moderado",
    badge: "amarillo",
  },
  3: {
    label: "Nivel 3 · Peligro fuerte",
    short: "Peligro fuerte",
    badge: "naranja",
  },
  4: {
    label: "Nivel 4 · Peligro extremo",
    short: "Peligro extremo",
    badge: "rojo",
  },
};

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

export interface Aviso24hCoverageItem {
  nivel: number;
  categoria: string;
  categoria_corta: string;
  badge: string;
  porcentaje: number;
}

export interface Aviso24hEntry {
  aviso_numero: string;
  fecha: string;
  fecha_emision: string;
  vigencia_inicio: string;
  vigencia_fin: string;
  vigencia_texto: string;
  nivel_maximo: number;
  categoria_maxima: string;
  badge: string;
  cobertura_territorio: Aviso24hCoverageItem[];
  texto_resumen: string;
}

export interface MapaAviso24h {
  viewBox: string;
  aviso_numero: string;
  fecha: string;
  zonas: Record<string, string>;
}

export interface MapaLluviaActual {
  viewBox: string;
  fuente: string;
  fichero: string;
  fecha_hora_peru: string;
  fecha_ddmm: string;
  hora_peru: string;
  tiene_lluvia_region: boolean;
  nivel_maximo_region: number;
  zonas: Record<string, string>;
}

export interface QuebradaCoverageItem {
  nivel: number;
  categoria: string;
  badge: string;
  porcentaje: number;
}

export interface QuebradaEntry {
  aviso_numero: string;
  fecha: string;
  vigencia_inicio: string;
  vigencia_fin: string;
  vigencia_texto: string;
  nivel_maximo: number;
  categoria: string;
  badge: string;
  cobertura_territorio: QuebradaCoverageItem[];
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
  areaSvg?: number;
  centroid?: Pt2D;
}

interface DistrictPoly2D {
  ubigeo: string;
  rings: Ring2D[];
  bbox: BBox2D;
  samples: Pt2D[];
  areaSvg: number;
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

function shoelaceArea(pts: Pt2D[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    sum += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return Math.abs(sum) * 0.5;
}

function ringCentroid(pts: Pt2D[]): Pt2D {
  const n = pts.length;
  if (n === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of pts) {
    sx += x;
    sy += y;
  }
  return [sx / n, sy / n];
}

function clipRingEdge(
  pts: Pt2D[],
  isInside: (p: Pt2D) => boolean,
  intersect: (a: Pt2D, b: Pt2D) => Pt2D
): Pt2D[] {
  const n = pts.length;
  if (n === 0) return [];
  const out: Pt2D[] = [];
  let prev = pts[n - 1];
  let prevIn = isInside(prev);
  for (let i = 0; i < n; i++) {
    const curr = pts[i];
    const currIn = isInside(curr);
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr));
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevIn = currIn;
  }
  return out;
}

/**
 * Recorta un anillo poligonal 2D al rectángulo [minX, maxX] × [minY, maxY]
 * mediante Sutherland-Hodgman (ideal para recortar polígonos nacionales al viewport de Lambayeque).
 */
export function clipRingToRect(
  pts: Pt2D[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Pt2D[] {
  if (pts.length < 3) return [];
  let res = clipRingEdge(
    pts,
    (p) => p[0] >= minX,
    (a, b) => {
      const t = (minX - a[0]) / (b[0] - a[0] || 1e-12);
      return [minX, a[1] + t * (b[1] - a[1])];
    }
  );
  res = clipRingEdge(
    res,
    (p) => p[0] <= maxX,
    (a, b) => {
      const t = (maxX - a[0]) / (b[0] - a[0] || 1e-12);
      return [maxX, a[1] + t * (b[1] - a[1])];
    }
  );
  res = clipRingEdge(
    res,
    (p) => p[1] >= minY,
    (a, b) => {
      const t = (minY - a[1]) / (b[1] - a[1] || 1e-12);
      return [a[0] + t * (b[0] - a[0]), minY];
    }
  );
  res = clipRingEdge(
    res,
    (p) => p[1] <= maxY,
    (a, b) => {
      const t = (maxY - a[1]) / (b[1] - a[1] || 1e-12);
      return [a[0] + t * (b[0] - a[0]), maxY];
    }
  );
  return res.length >= 3 ? res : [];
}

function pointSegmentDistSq(p: Pt2D, a: Pt2D, b: Pt2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const px = p[0] - a[0];
    const py = p[1] - a[1];
    return px * px + py * py;
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const projX = a[0] + t * dx;
  const projY = a[1] + t * dy;
  const ex = p[0] - projX;
  const ey = p[1] - projY;
  return ex * ex + ey * ey;
}

function simplifyPolylineRdp(pts: Pt2D[], epsSq: number): Pt2D[] {
  const n = pts.length;
  if (n <= 2) return pts;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    let maxDistSq = -1;
    let maxIdx = -1;
    const a = pts[start];
    const b = pts[end];
    for (let i = start + 1; i < end; i++) {
      const dSq = pointSegmentDistSq(pts[i], a, b);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > epsSq && maxIdx > start) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }
  const out: Pt2D[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function simplifyClosedRing(pts: Pt2D[], epsilon: number): Pt2D[] {
  const cleaned: Pt2D[] = [];
  for (const p of pts) {
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.abs(p[0] - last[0]) > 1e-6 || Math.abs(p[1] - last[1]) > 1e-6) {
      cleaned.push(p);
    }
  }
  if (
    cleaned.length > 1 &&
    Math.abs(cleaned[0][0] - cleaned[cleaned.length - 1][0]) <= 1e-6 &&
    Math.abs(cleaned[0][1] - cleaned[cleaned.length - 1][1]) <= 1e-6
  ) {
    cleaned.pop();
  }
  if (cleaned.length <= 4) return cleaned;

  // Dividir por el vértice más lejano al primero para aplicar RDP en ambas mitades sin deformar el cierre
  let farIdx = 1;
  let farDistSq = -1;
  const p0 = cleaned[0];
  for (let i = 1; i < cleaned.length; i++) {
    const dx = cleaned[i][0] - p0[0];
    const dy = cleaned[i][1] - p0[1];
    const dSq = dx * dx + dy * dy;
    if (dSq > farDistSq) {
      farDistSq = dSq;
      farIdx = i;
    }
  }
  const epsSq = epsilon * epsilon;
  const firstHalf = simplifyPolylineRdp(cleaned.slice(0, farIdx + 1), epsSq);
  const secondHalf = simplifyPolylineRdp(
    [...cleaned.slice(farIdx), p0],
    epsSq
  );
  const merged = [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)];
  return merged.length >= 3 ? merged : cleaned;
}

function ringPtsToSvgPath(pts: Pt2D[]): string {
  const dedup: Pt2D[] = [];
  for (const [rx, ry] of pts) {
    const x = Math.round(rx * 10) / 10;
    const y = Math.round(ry * 10) / 10;
    const prev = dedup[dedup.length - 1];
    if (!prev || prev[0] !== x || prev[1] !== y) {
      dedup.push([x, y]);
    }
  }
  if (
    dedup.length > 1 &&
    dedup[0][0] === dedup[dedup.length - 1][0] &&
    dedup[0][1] === dedup[dedup.length - 1][1]
  ) {
    dedup.pop();
  }
  if (dedup.length < 3) return "";
  const parts = [`M${dedup[0][0].toFixed(1)} ${dedup[0][1].toFixed(1)}`];
  for (let i = 1; i < dedup.length; i++) {
    parts.push(`L${dedup[i][0].toFixed(1)} ${dedup[i][1].toFixed(1)}`);
  }
  parts.push("Z");
  return parts.join("");
}

function pointInDistrict(px: number, py: number, dPoly: DistrictPoly2D): boolean {
  if (!pointInBBox(px, py, dPoly.bbox)) return false;
  return dPoly.rings.some(
    (r) => pointInBBox(px, py, r.bbox) && pointInRing(px, py, r.pts)
  );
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
      const areaSvg = Math.max(
        0.001,
        rings.reduce((acc, r) => acc + shoelaceArea(r.pts), 0)
      );
      map.set(ubigeo, { ubigeo, rings, bbox, samples, areaSvg });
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
 * Calcula la ventana pluviométrica oficial SENAMHI/OMM de 24 horas en curso
 * (7:00 am → 7:00 am del día siguiente, hora Perú UTC-5) respecto a `nowMs`.
 * Permite capturar lluvia en tiempo real conforme ocurren las lecturas horarias del día actual:
 * - Si son >= 07:00 am hoy (ej. 27/12 22:30): (hoy 07:00, mañana 07:00] -> 27/12 → 28/12 (lecturas 08:00 hoy .. 07:00 mañana).
 * - Si son < 07:00 am hoy (ej. 28/12 02:30):  (ayer 07:00, hoy 07:00]   -> 27/12 → 28/12 (sigue acumulando madrugada hasta las 7:00 am).
 */
export function getActive7amWindowPeru(nowMs: number = Date.now()): {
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
  const startDay = h >= 7 ? d : d - 1;
  const windowStartMs = Date.UTC(y, mo, startDay, 12, 0, 0, 0);
  const windowEndMs = windowStartMs + REAL_24H_MS;

  const startPe = new Date(windowStartMs - PERU_OFFSET_MS);
  const endPe = new Date(windowEndMs - PERU_OFFSET_MS);
  const pad2 = (n: number) => String(n).padStart(2, "0");

  const startDdMm = `${pad2(startPe.getUTCDate())}/${pad2(startPe.getUTCMonth() + 1)}`;
  const endDdMm = `${pad2(endPe.getUTCDate())}/${pad2(endPe.getUTCMonth() + 1)}`;
  const endDateTimeLabel = `${pad2(endPe.getUTCDate())}/${pad2(endPe.getUTCMonth() + 1)}/${endPe.getUTCFullYear()} 07:00`;

  return { windowStartMs, windowEndMs, startDdMm, endDdMm, endDateTimeLabel };
}

/** Alias retrocompatible para la ventana activa 7:00 am → 7:00 am. */
export const getLatest7amWindowPeru = getActive7amWindowPeru;

/**
 * Calcula lluvia acumulada en vivo dentro del día pluviométrico oficial SENAMHI en curso
 * de 7:00 am a 7:00 am del día siguiente (lecturas horarias 08:00 → 07:00 hora Perú).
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
    getActive7amWindowPeru(nowMs);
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
    detalle_24h: `Sin lecturas aún en ventana 7:00 am – 7:00 am (${startDdMm} → ${endDdMm}; último corte ${lastTs})`,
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

export function parseQuebradaLevel(
  props: Record<string, unknown> | undefined
): number {
  if (!props) return 0;
  const lvl = parseLevelInt(props.nivel);
  if (lvl >= 2) return Math.min(4, lvl);
  const desc = String(props.descripcion ?? "").trim().toLowerCase();
  if (
    desc.includes("magnitud extrema") ||
    desc.includes("peligro extremo") ||
    desc.includes("nivel 4") ||
    desc.includes("extrema") ||
    desc.includes("muy alta")
  ) {
    return 4;
  }
  if (
    desc.includes("magnitud fuerte") ||
    desc.includes("peligro fuerte") ||
    desc.includes("magnitud severa") ||
    desc.includes("nivel 3") ||
    desc.includes("fuerte") ||
    desc.includes("severa")
  ) {
    return 3;
  }
  if (
    desc.includes("magnitud moderada") ||
    desc.includes("peligro moderado") ||
    desc.includes("nivel 2") ||
    desc.includes("moderada")
  ) {
    return 2;
  }
  return 0;
}

function fmtDtEsUtc(utcDate: Date, hour: number, minute: number): string {
  const d = String(utcDate.getUTCDate()).padStart(2, "0");
  const mo = MONTH_ES[utcDate.getUTCMonth() + 1] || "ene";
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return `${d} ${mo} · ${hh}:${mm} h`;
}

function getDayOfYearIso(isoDate: string): { doy: number; year: number } | null {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const start = Date.UTC(year, 0, 1);
  const cur = Date.UTC(year, month, day);
  return { doy: Math.floor((cur - start) / 86400000) + 1, year };
}

function getPeruTodayIso(nowMs: number = Date.now()): string {
  const d = new Date(nowMs - PERU_OFFSET_MS);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

function extractClippedPolysWithHoles(
  geom: WfsGeoJsonFeature["geometry"],
  clipRect: [number, number, number, number] | null,
  computeStats: boolean = false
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
    const extRaw = poly[0];
    if (!Array.isArray(extRaw) || extRaw.length < 3) continue;
    let extPts: Pt2D[] = extRaw.map(([lon, lat]) => projectLonLat(lon, lat));
    if (clipRect) {
      extPts = clipRingToRect(
        extPts,
        clipRect[0],
        clipRect[1],
        clipRect[2],
        clipRect[3]
      );
      if (extPts.length < 3) continue;
    }

    const holes: Ring2D[] = [];
    let holesArea = 0;
    for (let h = 1; h < poly.length; h++) {
      const holeRaw = poly[h];
      if (!Array.isArray(holeRaw) || holeRaw.length < 3) continue;
      let holePts: Pt2D[] = holeRaw.map(([lon, lat]) => projectLonLat(lon, lat));
      if (clipRect) {
        holePts = clipRingToRect(
          holePts,
          clipRect[0],
          clipRect[1],
          clipRect[2],
          clipRect[3]
        );
        if (holePts.length < 3) continue;
      }
      if (computeStats) holesArea += shoelaceArea(holePts);
      holes.push({ pts: holePts, bbox: computeBBox(holePts) });
    }

    const item: PolyWithHoles2D = {
      exterior: { pts: extPts, bbox: computeBBox(extPts) },
      holes,
      ppMin: null,
      ppMax: null,
      isUnboundedMax: false,
    };
    if (computeStats) {
      item.areaSvg = Math.max(0, shoelaceArea(extPts) - holesArea);
      item.centroid = ringCentroid(extPts);
    }
    polys.push(item);
  }
  return polys;
}

/**
 * Evalúa Aviso 24h directamente desde features WFS `g_prono_pp_24h:view_aviso24h`:
 * - Calcula cobertura porcentual por distrito (prioridad 4 > 3 > 2 > 1, umbral >= 0.5%)
 * - Genera `mapa_aviso_24h` SVG recortado y simplificado al viewport 320×320 de Lambayeque
 * - Deriva número correlativo oficial (`tm_yday`, ej. Aviso N° 361-2026) o preserva metadatos oficiales previos
 */
export function evaluateAviso24h(
  feats: WfsGeoJsonFeature[],
  ubigeos: string[],
  previousSample?: Record<string, unknown> | null,
  nowMs: number = Date.now()
): { byUbigeo: Record<string, Aviso24hEntry>; mapa: MapaAviso24h } | null {
  if (!Array.isArray(feats) || feats.length === 0) return null;

  let fecha = "";
  const polysByLvl = new Map<number, PolyWithHoles2D[]>();
  const viewportClip: [number, number, number, number] = [
    -2,
    -2,
    MAP_VIEW_W + 2,
    MAP_VIEW_H + 2,
  ];

  for (const f of feats) {
    const props = f.properties || {};
    if (!fecha && props.fecha) {
      fecha = String(props.fecha).replace(/Z$/i, "").slice(0, 10);
    }
    const lvl = Math.min(4, Math.max(0, parseLevelInt(props.nivel)));
    if (lvl < 1 || !f.geometry) continue;
    const clippedPolys = extractClippedPolysWithHoles(f.geometry, viewportClip);
    if (clippedPolys.length === 0) continue;
    const list = polysByLvl.get(lvl) || [];
    list.push(...clippedPolys);
    polysByLvl.set(lvl, list);
  }

  const todayIso = getPeruTodayIso(nowMs);
  if (!fecha) fecha = todayIso;

  const prevOk =
    Boolean(previousSample) &&
    typeof previousSample === "object" &&
    String(previousSample?.fecha ?? "") === fecha &&
    String(previousSample?.aviso_numero ?? "").includes("N°");

  let avisoRef: string;
  if (prevOk) {
    avisoRef = String(previousSample?.aviso_numero);
  } else {
    const doyInfo = getDayOfYearIso(fecha);
    avisoRef = doyInfo
      ? `Aviso N° ${doyInfo.doy}-${doyInfo.year}`
      : `Aviso ${fecha}`;
  }

  let fechaEmision: string;
  let vigenciaInicio: string;
  let vigenciaFin: string;
  let vigenciaTexto: string;

  if (prevOk && String(previousSample?.vigencia_fin ?? "").trim()) {
    vigenciaTexto = String(
      previousSample?.vigencia_texto ?? `Emisión ${fecha} · Vigencia 24 h`
    );
    fechaEmision = String(previousSample?.fecha_emision ?? fecha);
    vigenciaInicio = String(previousSample?.vigencia_inicio ?? "");
    vigenciaFin = String(previousSample?.vigencia_fin ?? "");
  } else {
    const m = fecha.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
      const fromUtc = new Date(
        Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
      );
      const toUtc = new Date(fromUtc.getTime() + REAL_24H_MS);
      const fromStr = fmtDtEsUtc(fromUtc, 12, 0);
      const toStr = fmtDtEsUtc(toUtc, 12, 0);
      fechaEmision = fromStr;
      vigenciaInicio = fromStr;
      vigenciaFin = toStr;
      vigenciaTexto = `Vigente: ${fromStr} → ${toStr} (24 h)`;
    } else {
      fechaEmision = fecha;
      vigenciaInicio = "";
      vigenciaFin = "";
      vigenciaTexto = `Emisión ${fecha} · Vigencia 24 h`;
    }
  }

  // Generar polígonos SVG del Mapa de Intensidad de Lambayeque (niveles 2, 3, 4)
  const zonasSvg: Record<string, string> = {};
  for (const lvl of [2, 3, 4]) {
    const polys = polysByLvl.get(lvl);
    if (!polys || polys.length === 0) continue;
    const pathParts: string[] = [];
    for (const p of polys) {
      if (shoelaceArea(p.exterior.pts) < 0.25) continue;
      const extSimp = simplifyClosedRing(p.exterior.pts, 0.65);
      const extD = ringPtsToSvgPath(extSimp);
      if (!extD) continue;
      pathParts.push(extD);
      for (const h of p.holes) {
        if (shoelaceArea(h.pts) < 0.5) continue;
        const holeSimp = simplifyClosedRing(h.pts, 0.65);
        const holeD = ringPtsToSvgPath(holeSimp);
        if (holeD) pathParts.push(holeD);
      }
    }
    if (pathParts.length > 0) {
      zonasSvg[String(lvl)] = pathParts.join(" ");
    }
  }

  const mapa: MapaAviso24h = {
    viewBox: `0 0 ${Math.round(MAP_VIEW_W)} ${Math.round(MAP_VIEW_H)}`,
    aviso_numero: avisoRef,
    fecha,
    zonas: zonasSvg,
  };

  // Evaluar cobertura territorial por distrito (prioridad exclusiva 4 > 3 > 2 > 1)
  const distPolys = getDistrictPolys();
  const byUbigeo: Record<string, Aviso24hEntry> = {};

  for (const ub of ubigeos) {
    const dPoly = distPolys.get(ub);
    const cov: Aviso24hCoverageItem[] = [];

    if (dPoly && dPoly.samples.length > 0) {
      const candidateLvls: Array<{ lvl: number; polys: PolyWithHoles2D[] }> = [];
      for (const lvl of [4, 3, 2, 1]) {
        const list = polysByLvl.get(lvl);
        if (!list) continue;
        const overlapping = list.filter((p) =>
          bboxesOverlap(dPoly.bbox, p.exterior.bbox)
        );
        if (overlapping.length > 0) {
          candidateLvls.push({ lvl, polys: overlapping });
        }
      }

      const countsByLvl = new Map<number, number>();
      let unmatched = 0;

      if (candidateLvls.length > 0) {
        for (const [px, py] of dPoly.samples) {
          let hit = false;
          for (const { lvl, polys } of candidateLvls) {
            for (const p of polys) {
              if (pointInPolyWithHoles(px, py, p)) {
                countsByLvl.set(lvl, (countsByLvl.get(lvl) || 0) + 1);
                hit = true;
                break;
              }
            }
            if (hit) break;
          }
          if (!hit) unmatched++;
        }
      } else {
        unmatched = dPoly.samples.length;
      }

      const totalSamples = dPoly.samples.length;
      for (const lvl of [4, 3, 2, 1]) {
        const hits =
          (countsByLvl.get(lvl) || 0) + (lvl === 1 ? unmatched : 0);
        if (hits === 0) continue;
        const pct = (hits / totalSamples) * 100.0;
        if (pct >= AVISO_24H_MIN_AREA_PCT) {
          cov.push({
            nivel: lvl,
            categoria: AVISO_24H_META[lvl].label,
            categoria_corta: AVISO_24H_META[lvl].short,
            badge: AVISO_24H_META[lvl].badge,
            porcentaje: Math.round(pct * 10) / 10,
          });
        }
      }
    }

    const totalPct = cov.reduce((acc, c) => acc + c.porcentaje, 0);
    if (totalPct > 0 && cov.length > 0) {
      const scale = 100.0 / totalPct;
      for (const c of cov) {
        c.porcentaje = Math.round(c.porcentaje * scale * 10) / 10;
      }
    }

    const maxLvl = cov.length > 0 ? Math.max(...cov.map((c) => c.nivel)) : 1;
    const meta = AVISO_24H_META[maxLvl] || AVISO_24H_META[1];
    const textoResumen =
      cov.length > 0
        ? cov
            .map(
              (c) =>
                `${c.categoria} (${Math.round(c.porcentaje)}% del territorio)`
            )
            .join(" · ")
        : "Nivel 1 · Sin peligro (100% del territorio)";

    byUbigeo[ub] = {
      aviso_numero: avisoRef,
      fecha,
      fecha_emision: fechaEmision,
      vigencia_inicio: vigenciaInicio,
      vigencia_fin: vigenciaFin,
      vigencia_texto: vigenciaTexto,
      nivel_maximo: maxLvl,
      categoria_maxima: meta.label,
      badge: meta.badge,
      cobertura_territorio: cov,
      texto_resumen: textoResumen,
    };
  }

  return { byUbigeo, mapa };
}

/**
 * Evalúa Activación de Quebradas directamente desde features WFS `g_acti_quebrada:view_av_activ_qdra`:
 * - Soporta respaldo textual en `descripcion` (`extrema`->4, `fuerte`/`severa`->3, `moderada`->2)
 * - Combina malla adaptativa + inclusión exacta de polígonos pequeños (>= 0.1% del distrito)
 * - Protege contra polígonos caducos (> 1 día respecto a la fecha actual de Perú)
 */
export function evaluateQuebradas(
  feats: WfsGeoJsonFeature[],
  ubigeos: string[],
  previousSample?: Record<string, unknown> | null,
  nowMs: number = Date.now()
): Record<string, QuebradaEntry> {
  const todayIso = getPeruTodayIso(nowMs);
  let wfsFecha = "";
  const polysByLvl = new Map<number, PolyWithHoles2D[]>();

  for (const f of feats) {
    const props = (f.properties || {}) as Record<string, unknown>;
    if (!wfsFecha && props.fecha) {
      wfsFecha = String(props.fecha).replace(/Z$/i, "").slice(0, 10);
    }
    const lvl = parseQuebradaLevel(props);
    if (lvl < 2 || !f.geometry) continue;
    const polys = extractClippedPolysWithHoles(f.geometry, null, true);
    if (polys.length === 0) continue;
    const list = polysByLvl.get(lvl) || [];
    list.push(...polys);
    polysByLvl.set(lvl, list);
  }

  const fecha = wfsFecha || todayIso;

  // Limpiar polígonos caducos si tienen más de 1 día de antigüedad respecto a hoy (hora Perú)
  if (wfsFecha) {
    const mW = wfsFecha.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const mT = todayIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (mW && mT) {
      const wMs = Date.UTC(Number(mW[1]), Number(mW[2]) - 1, Number(mW[3]));
      const tMs = Date.UTC(Number(mT[1]), Number(mT[2]) - 1, Number(mT[3]));
      if (tMs - wMs > REAL_24H_MS) {
        polysByLvl.clear();
      }
    }
  }

  const prevOk =
    Boolean(previousSample) &&
    typeof previousSample === "object" &&
    String(previousSample?.fecha ?? "") === fecha;

  const avisoRef =
    prevOk && String(previousSample?.aviso_numero ?? "").includes("N°")
      ? String(previousSample?.aviso_numero)
      : `Aviso ${fecha}`;
  const vigenciaInicio =
    prevOk && String(previousSample?.vigencia_fin ?? "").trim()
      ? String(previousSample?.vigencia_inicio ?? "")
      : "";
  const vigenciaFin =
    prevOk && String(previousSample?.vigencia_fin ?? "").trim()
      ? String(previousSample?.vigencia_fin ?? "")
      : "";
  const vigenciaTexto =
    prevOk && String(previousSample?.vigencia_fin ?? "").trim()
      ? String(
          previousSample?.vigencia_texto ??
            `Emisión diaria SENAMHI (${fecha})`
        )
      : `Emisión diaria SENAMHI (${fecha})`;

  const distPolys = getDistrictPolys();
  const byUbigeo: Record<string, QuebradaEntry> = {};

  for (const ub of ubigeos) {
    const dPoly = distPolys.get(ub);
    const cov: QuebradaCoverageItem[] = [];

    if (dPoly && dPoly.samples.length > 0 && polysByLvl.size > 0) {
      const candidateLvls: Array<{ lvl: number; polys: PolyWithHoles2D[] }> = [];
      for (const lvl of [4, 3, 2]) {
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
        const gridCountsByLvl = new Map<number, number>();
        for (const [px, py] of dPoly.samples) {
          for (const { lvl, polys } of candidateLvls) {
            let hit = false;
            for (const p of polys) {
              if (pointInPolyWithHoles(px, py, p)) {
                gridCountsByLvl.set(lvl, (gridCountsByLvl.get(lvl) || 0) + 1);
                hit = true;
                break;
              }
            }
            if (hit) break;
          }
        }

        const totalSamples = dPoly.samples.length;
        let remainingPct = 100.0;

        for (const { lvl, polys } of candidateLvls) {
          if (remainingPct < QUEBRADA_MIN_AREA_PCT) break;
          const gridPct = ((gridCountsByLvl.get(lvl) || 0) / totalSamples) * 100.0;

          // Complementar con suma exacta de áreas de polígonos pequeños de quebradas dentro del distrito
          let areaInsideSvg = 0;
          for (const p of polys) {
            const pts = p.exterior.pts;
            if (pts.length < 3 || !p.areaSvg) continue;
            let insideCount = 0;
            for (const [vx, vy] of pts) {
              if (pointInDistrict(vx, vy, dPoly)) insideCount++;
            }
            if (insideCount === 0 && p.centroid && pointInDistrict(p.centroid[0], p.centroid[1], dPoly)) {
              insideCount = Math.max(1, Math.round(pts.length * 0.5));
            }
            if (insideCount > 0) {
              areaInsideSvg += p.areaSvg * (insideCount / pts.length);
            }
          }
          const polyPct = (areaInsideSvg / dPoly.areaSvg) * 100.0;
          const pct = Math.min(remainingPct, Math.max(gridPct, polyPct));

          if (pct >= QUEBRADA_MIN_AREA_PCT) {
            const rounded = Math.round(pct * 10) / 10;
            cov.push({
              nivel: lvl,
              categoria: QUEBRADA_META[lvl].label,
              badge: QUEBRADA_META[lvl].badge,
              porcentaje: rounded,
            });
            remainingPct = Math.max(0, remainingPct - rounded);
          }
        }
      }
    }

    const maxLvl = cov.length > 0 ? Math.max(...cov.map((c) => c.nivel)) : 0;
    const meta = QUEBRADA_META[maxLvl] || QUEBRADA_META[0];
    const textoResumen =
      cov.length > 0
        ? cov
            .map((c) => `${c.categoria} (${c.porcentaje.toFixed(1)}% del distrito)`)
            .join(" · ")
        : "Sin aviso de activación de quebradas";

    byUbigeo[ub] = {
      aviso_numero: avisoRef,
      fecha,
      vigencia_inicio: vigenciaInicio,
      vigencia_fin: vigenciaFin,
      vigencia_texto: vigenciaTexto,
      nivel_maximo: maxLvl,
      categoria: meta.label,
      badge: meta.badge,
      cobertura_territorio: cov,
      texto_resumen: textoResumen,
    };
  }

  return byUbigeo;
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

interface IdesepTrackBudget {
  deadlineMs: number;
  unreachable: boolean;
  connectedOnce: boolean;
  consecutiveNetErrors: number;
  timedOutBudget: boolean;
}

function createIdesepBudget(
  totalBudgetMs: number = IDESEP_TOTAL_BUDGET_MS,
  nowMs: number = Date.now()
): IdesepTrackBudget {
  return {
    deadlineMs: nowMs + totalBudgetMs,
    unreachable: false,
    connectedOnce: false,
    consecutiveNetErrors: 0,
    timedOutBudget: false,
  };
}

function remainingIdesepBudgetMs(budget: IdesepTrackBudget): number {
  return Math.max(0, budget.deadlineMs - Date.now());
}

function canStartIdesepRequest(budget: IdesepTrackBudget): boolean {
  if (budget.unreachable) return false;
  if (remainingIdesepBudgetMs(budget) < IDESEP_MIN_REMAINING_MS) {
    budget.timedOutBudget = true;
    return false;
  }
  return true;
}

/**
 * GET JSON secuencial hacia IDESEP WFS reutilizando el socket HTTP keep-alive de Node/undici,
 * con presupuesto global estricto (`budget.deadlineMs`), timeouts graduados para rotar sockets
 * con TCP SYN descartado en frío y cortocircuito ante caída real (nunca reintenta HTTP 4xx).
 */
async function fetchIdesepJsonWithRetry<T>(
  url: string,
  kind: "probe" | "data",
  budget?: IdesepTrackBudget,
  maxAttemptsOverride?: number
): Promise<T> {
  const effectiveBudget = budget ?? createIdesepBudget();
  const schedule = effectiveBudget.connectedOnce
    ? kind === "probe"
      ? IDESEP_WARM_PROBE_TIMEOUTS_MS
      : IDESEP_WARM_DATA_TIMEOUTS_MS
    : kind === "probe"
      ? IDESEP_COLD_PROBE_TIMEOUTS_MS
      : IDESEP_COLD_DATA_TIMEOUTS_MS;
  const maxAttempts = Math.max(
    1,
    Math.min(schedule.length, maxAttemptsOverride ?? schedule.length)
  );
  const circuitThreshold = effectiveBudget.connectedOnce
    ? 3
    : IDESEP_COLD_PROBE_TIMEOUTS_MS.length;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (!canStartIdesepRequest(effectiveBudget)) {
      throw lastErr ?? new Error("IDESEP_BUDGET_OR_CIRCUIT_OPEN");
    }

    const remMs = remainingIdesepBudgetMs(effectiveBudget);
    const plannedTimeoutMs = schedule[attempt - 1] ?? schedule[schedule.length - 1];
    const attemptTimeoutMs = Math.max(1000, Math.min(plannedTimeoutMs, remMs - 150));

    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "FEN-Lambayeque-Live/2.8",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(attemptTimeoutMs),
      });
      if (!res.ok) {
        // Drenar/cancelar cuerpo de error para evitar fugas de socket en keep-alive
        await res.body?.cancel().catch(() => {});
        const err = new Error(`HTTP ${res.status}`);
        if (res.status >= 400 && res.status < 500) {
          effectiveBudget.connectedOnce = true;
          effectiveBudget.consecutiveNetErrors = 0;
          throw err;
        }
        effectiveBudget.consecutiveNetErrors += 1;
        if (effectiveBudget.consecutiveNetErrors >= circuitThreshold) {
          effectiveBudget.unreachable = true;
        }
        lastErr = err;
      } else {
        const json = (await res.json()) as T;
        effectiveBudget.connectedOnce = true;
        effectiveBudget.consecutiveNetErrors = 0;
        return json;
      }
    } catch (err) {
      lastErr = err;
      if (err instanceof Error && /^HTTP 4\d\d$/.test(err.message)) {
        throw err;
      }
      effectiveBudget.consecutiveNetErrors += 1;
      if (effectiveBudget.consecutiveNetErrors >= circuitThreshold) {
        effectiveBudget.unreachable = true;
        break;
      }
    }

    if (attempt < maxAttempts) {
      if (
        effectiveBudget.unreachable ||
        remainingIdesepBudgetMs(effectiveBudget) <
          IDESEP_MIN_REMAINING_MS + IDESEP_RETRY_DELAY_MS
      ) {
        if (!effectiveBudget.unreachable) {
          effectiveBudget.timedOutBudget = true;
        }
        break;
      }
      await sleepMs(IDESEP_RETRY_DELAY_MS);
    }
  }
  throw lastErr ?? new Error("IDESEP_REQUEST_FAILED");
}

/**
 * Determina si el snapshot servido por `/api/senamhi` está vencido y disparará un refresco
 * en segundo plano (`after()`), usando únicamente columnas públicas (`updated_at` y `payload`).
 */
export function isSenamhiSnapshotStale(
  updatedAtIso: string | null | undefined,
  payload: SenamhiPayloadLike | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    return false;
  }

  let ageMs = Infinity;
  if (updatedAtIso) {
    const updatedMs = Date.parse(updatedAtIso);
    if (Number.isFinite(updatedMs)) {
      ageMs = Math.max(0, nowMs - updatedMs);
    }
  }

  // Si se acaba de escribir en Supabase (< 60s), el candado de 5 min impedirá otro refresco: mantener caché normal
  if (ageMs < MIN_FRESH_GRACE_SEC * 1000) {
    return false;
  }

  // 1) Si han pasado >= 5 min desde la última escritura del snapshot (candado nowcast libre)
  if (ageMs >= NOWCAST_MIN_INTERVAL_SEC * 1000) {
    return true;
  }

  // 2) O si estaciones actualizaron recientemente pero la imagen satelital GOES-19 quedó rezagada (> 40 min)
  const mapaActual = payload?.mapa_lluvia_actual as
    | { fecha_hora_peru?: string }
    | undefined;
  const imgDtStr = String(mapaActual?.fecha_hora_peru || "").trim();
  if (!imgDtStr) return true;
  const parts = imgDtStr.split(/\s+/);
  if (parts.length >= 2) {
    const imgMs = parsePeruReadingEpochMs(parts[0], parts[1]);
    if (imgMs !== null && nowMs - imgMs >= NOWCAST_IMAGE_STALE_SEC * 1000) {
      return true;
    }
  }

  return false;
}

/**
 * Descarga de forma secuencial (1 solo socket HTTP keep-alive) Aviso 24h (`g_prono_pp_24h:view_aviso24h`)
 * y Activación de Quebradas (`g_acti_quebrada:view_av_activ_qdra`) desde IDESEP WFS (0 cuota API),
 * respetando el presupuesto de tiempo y el cortocircuito de la invocación.
 */
async function fetchLiveAdvisoriesFromIdesep(
  ubigeos: string[],
  prevAviso24hSample?: Record<string, unknown> | null,
  prevQuebradasSample?: Record<string, unknown> | null,
  budget?: IdesepTrackBudget
): Promise<{
  aviso24hByUbigeo: Record<string, Aviso24hEntry> | null;
  mapaAviso24h: MapaAviso24h | null;
  quebradasByUbigeo: Record<string, QuebradaEntry> | null;
} | null> {
  const effectiveBudget = budget ?? createIdesepBudget();
  if (!canStartIdesepRequest(effectiveBudget)) {
    return null;
  }

  const aviso24hUrl =
    `${IDESEP_BASE}/g_prono_pp_24h/ows?service=WFS&version=1.0.0&request=GetFeature` +
    `&typeName=g_prono_pp_24h:view_aviso24h&outputFormat=application/json&srsName=EPSG:4326` +
    `&bbox=-80.85,-7.30,-78.90,-5.35,EPSG:4326`;
  const quebradasUrl =
    `${IDESEP_BASE}/g_acti_quebrada/ows?service=WFS&version=1.0.0&request=GetFeature` +
    `&typeName=g_acti_quebrada:view_av_activ_qdra&outputFormat=application/json&srsName=EPSG:4326` +
    `&CQL_FILTER=${encodeURIComponent("nombdep='LAMBAYEQUE'")}`;

  const fetchWfs = async (url: string): Promise<WfsGeoJsonFeature[]> => {
    const gj = await fetchIdesepJsonWithRetry<{ features?: WfsGeoJsonFeature[] }>(
      url,
      "data",
      effectiveBudget
    );
    return Array.isArray(gj.features) ? gj.features : [];
  };

  let aviso24hByUbigeo: Record<string, Aviso24hEntry> | null = null;
  let mapaAviso24h: MapaAviso24h | null = null;
  let quebradasByUbigeo: Record<string, QuebradaEntry> | null = null;

  try {
    const feats24h = await fetchWfs(aviso24hUrl);
    const evaluated = evaluateAviso24h(
      feats24h,
      ubigeos,
      prevAviso24hSample
    );
    if (evaluated) {
      aviso24hByUbigeo = evaluated.byUbigeo;
      mapaAviso24h = evaluated.mapa;
    }
  } catch (err) {
    console.error("[senamhiLive] Error consultando Aviso 24h IDESEP:", err);
  }

  // Solo consultar Quebradas si el cortocircuito sigue cerrado y queda presupuesto
  if (canStartIdesepRequest(effectiveBudget)) {
    try {
      const featsQbr = await fetchWfs(quebradasUrl);
      quebradasByUbigeo = evaluateQuebradas(
        featsQbr,
        ubigeos,
        prevQuebradasSample
      );
    } catch (err) {
      console.error("[senamhiLive] Error consultando Quebradas IDESEP:", err);
    }
  }

  if (!aviso24hByUbigeo && !quebradasByUbigeo) {
    return null;
  }

  return { aviso24hByUbigeo, mapaAviso24h, quebradasByUbigeo };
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
 * Construye el mapa estático SVG de lluvia satelital en tiempo actual (GOES-19 `analysis`)
 * recortado al viewport 320×320 de Lambayeque, conservando únicamente niveles activos (1=Moderada,
 * 2=Fuerte, 3=Extrema) y evaluando si existe señal de lluvia dentro del departamento.
 */
export function buildMapaLluviaActual(
  feats: WfsGeoJsonFeature[],
  ubigeos: string[],
  meta: {
    fichero: string;
    emFull: string;
    emDdMm: string;
    emHhmm: string;
  }
): MapaLluviaActual {
  const polysByLvl = new Map<number, PolyWithHoles2D[]>();
  const viewportClip: [number, number, number, number] = [
    -2,
    -2,
    MAP_VIEW_W + 2,
    MAP_VIEW_H + 2,
  ];

  for (const f of feats) {
    const lvl = parseLevelInt(f.properties?.nivel);
    if (lvl < 1 || lvl > 3 || !f.geometry) continue;
    const clippedPolys = extractClippedPolysWithHoles(
      f.geometry,
      viewportClip,
      true
    );
    if (clippedPolys.length === 0) continue;
    const list = polysByLvl.get(lvl) || [];
    list.push(...clippedPolys);
    polysByLvl.set(lvl, list);
  }

  const zonasSvg: Record<string, string> = {};
  for (const lvl of [1, 2, 3]) {
    const polys = polysByLvl.get(lvl);
    if (!polys || polys.length === 0) continue;
    const pathParts: string[] = [];
    for (const p of polys) {
      if (shoelaceArea(p.exterior.pts) < 0.15) continue;
      const extSimp = simplifyClosedRing(p.exterior.pts, 0.55);
      const extD = ringPtsToSvgPath(extSimp);
      if (!extD) continue;
      pathParts.push(extD);
      for (const h of p.holes) {
        if (shoelaceArea(h.pts) < 0.35) continue;
        const holeSimp = simplifyClosedRing(h.pts, 0.55);
        const holeD = ringPtsToSvgPath(holeSimp);
        if (holeD) pathParts.push(holeD);
      }
    }
    if (pathParts.length > 0) {
      zonasSvg[String(lvl)] = pathParts.join(" ");
    }
  }

  // Verificar si alguna zona con señal activa (niveles 3, 2, 1) cae dentro de Lambayeque
  const distPolys = getDistrictPolys();
  let nivelMaximoRegion = 0;

  outerLvl: for (const lvl of [3, 2, 1]) {
    const polys = polysByLvl.get(lvl);
    if (!polys || polys.length === 0) continue;

    for (const ub of ubigeos) {
      const dPoly = distPolys.get(ub);
      if (!dPoly) continue;
      const overlapping = polys.filter((p) =>
        bboxesOverlap(dPoly.bbox, p.exterior.bbox)
      );
      if (overlapping.length === 0) continue;

      for (const [px, py] of dPoly.samples) {
        for (const p of overlapping) {
          if (pointInPolyWithHoles(px, py, p)) {
            nivelMaximoRegion = lvl;
            break outerLvl;
          }
        }
      }
      for (const p of overlapping) {
        if (p.centroid && pointInDistrict(p.centroid[0], p.centroid[1], dPoly)) {
          nivelMaximoRegion = lvl;
          break outerLvl;
        }
      }
    }
  }

  return {
    viewBox: `0 0 ${Math.round(MAP_VIEW_W)} ${Math.round(MAP_VIEW_H)}`,
    fuente: NOWCAST_SOURCE_LABEL,
    fichero: meta.fichero,
    fecha_hora_peru: meta.emFull,
    fecha_ddmm: meta.emDdMm,
    hora_peru: meta.emHhmm,
    tiene_lluvia_region: nivelMaximoRegion >= 1,
    nivel_maximo_region: nivelMaximoRegion,
    zonas: zonasSvg,
  };
}

/**
 * Obtiene Tiempo actual (`analysis`) + Nowcasting 1h y 2h directamente desde `idesep.senamhi.gob.pe`
 * (accesible desde Vercel, 0 consumo de cuota) de forma estrictamente secuencial sobre 1 solo socket
 * HTTP keep-alive para evitar el tarpit/rate-limit de conexiones TCP paralelas de GeoServer,
 * protegido por presupuesto de tiempo y cortocircuito ante caída de red.
 */
async function fetchLiveNowcastingFromIdesep(
  ubigeos: string[],
  budget?: IdesepTrackBudget
): Promise<{
  nowcastByUbigeo: Record<string, { "1h": NowcastEntry; "2h": NowcastEntry }>;
  mapaLluviaActual: MapaLluviaActual | null;
} | null> {
  const effectiveBudget = budget ?? createIdesepBudget();
  if (!canStartIdesepRequest(effectiveBudget)) {
    return null;
  }

  try {
    const nowMs = Date.now();
    const tenMinMs = 10 * 60 * 1000;
    const floorMs = Math.floor(nowMs / tenMinMs) * tenMinMs;

    const candidates = [0, 1, 2, 3, 4, 5].map((step) => {
      const emMs = floorMs - step * tenMinMs;
      const v1Ms = emMs + 60 * 60 * 1000;
      const v2Ms = emMs + 2 * 60 * 60 * 1000;
      const emCode = fmtCodePeru(emMs);
      return {
        step,
        emMs,
        v1Ms,
        v2Ms,
        fichActual: `nowcasting_${emCode}_analysis_${emCode}_web`,
        fich1h: `nowcasting_${emCode}_forecast_${fmtCodePeru(v1Ms)}_web`,
        fich2h: `nowcasting_${emCode}_forecast_${fmtCodePeru(v2Ms)}_web`,
      };
    });

    type Candidate = (typeof candidates)[number];

    const probeCandidate = async (
      c: Candidate,
      maxAttemptsOverride?: number
    ): Promise<{ candidate: Candidate; hit: boolean; netErr: boolean }> => {
      if (!canStartIdesepRequest(effectiveBudget)) {
        return { candidate: c, hit: false, netErr: true };
      }
      const probeUrl =
        `${IDESEP_BASE}/g_nowcasting/ows?service=WFS&version=1.0.0&request=GetFeature` +
        `&typeName=g_nowcasting:view_nowcasting&outputFormat=application/json` +
        `&propertyName=fichero&maxFeatures=1&viewparams=fichero:${encodeURIComponent(c.fich1h)}`;
      try {
        const gj = await fetchIdesepJsonWithRetry<{ features?: unknown[] }>(
          probeUrl,
          "probe",
          effectiveBudget,
          maxAttemptsOverride
        );
        return {
          candidate: c,
          hit: Array.isArray(gj.features) && gj.features.length > 0,
          netErr: false,
        };
      } catch {
        return { candidate: c, hit: false, netErr: true };
      }
    };

    let winner: Candidate | null = null;

    // 1. Sonda primaria (-10 min): usa hasta 5 intentos graduados en frío para sortear descartes
    //    de TCP SYN en 190.119.131.56; si falla todos, abre el cortocircuito sin probar el resto.
    const probe10 = await probeCandidate(candidates[1]);
    if (probe10.hit) {
      winner = candidates[1];
      // Reutilizar el socket keep-alive ya abierto para comprobar si ya salió el bloque 0 min
      if (canStartIdesepRequest(effectiveBudget)) {
        const probe0 = await probeCandidate(candidates[0], 1);
        if (probe0.hit) winner = candidates[0];
      }
    } else if (!effectiveBudget.unreachable && canStartIdesepRequest(effectiveBudget)) {
      // 2. Respaldo secuencial en el mismo socket (-20, -30, -40, -50 min y 0 min)
      const fallbackOrder: Candidate[] = [
        candidates[2],
        candidates[3],
        candidates[4],
        candidates[5],
        candidates[0],
      ];
      for (const c of fallbackOrder) {
        if (!canStartIdesepRequest(effectiveBudget)) break;
        const res = await probeCandidate(c);
        if (res.hit) {
          winner = res.candidate;
          break;
        }
        if (effectiveBudget.unreachable) break;
      }
    }

    if (!winner) {
      if (effectiveBudget.unreachable) {
        console.warn(
          "[senamhiLive] Cortocircuito IDESEP activo: se aborta sondeo GOES-19 sin agotar presupuesto."
        );
      } else if (effectiveBudget.timedOutBudget) {
        console.warn(
          "[senamhiLive] Presupuesto de tiempo IDESEP agotado durante sondeo GOES-19."
        );
      } else {
        console.warn(
          "[senamhiLive] No se encontró corrida GOES-19 en los últimos 60 min en IDESEP."
        );
      }
      return null;
    }

    // Descargar secuencialmente sobre el mismo socket keep-alive: 1h -> 2h -> Tiempo actual (`analysis`)
    const fetchHorizon = async (fich: string): Promise<WfsGeoJsonFeature[] | null> => {
      if (!canStartIdesepRequest(effectiveBudget)) return null;
      const url =
        `${IDESEP_BASE}/g_nowcasting/ows?service=WFS&version=1.0.0&request=GetFeature` +
        `&typeName=g_nowcasting:view_nowcasting&outputFormat=application/json&srsName=EPSG:4326` +
        `&bbox=-80.85,-7.30,-78.90,-5.35,EPSG:4326&viewparams=fichero:${encodeURIComponent(fich)}`;
      try {
        const gj = await fetchIdesepJsonWithRetry<{ features?: WfsGeoJsonFeature[] }>(
          url,
          "data",
          effectiveBudget
        );
        return Array.isArray(gj.features) ? gj.features : [];
      } catch {
        return null;
      }
    };

    const feats1h = await fetchHorizon(winner.fich1h);
    if (feats1h === null) return null;

    const feats2h = await fetchHorizon(winner.fich2h);
    if (feats2h === null) return null;

    const featsActual = canStartIdesepRequest(effectiveBudget)
      ? await fetchHorizon(winner.fichActual)
      : null;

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

    const mapaLluviaActual =
      featsActual !== null
        ? buildMapaLluviaActual(featsActual, ubigeos, {
            fichero: winner.fichActual,
            emFull: emFmt.full,
            emDdMm: emFmt.ddmm,
            emHhmm: emFmt.hhmm,
          })
        : null;

    return { nowcastByUbigeo: out, mapaLluviaActual };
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
 * Intenta refrescar en tiempo real con candados atómicos en PostgreSQL:
 * - Nowcasting GOES-19 (cada 5 min desde IDESEP WFS, 0 cuota)
 * - Aviso 24h + Mapa SVG + Quebradas (cada 15 min desde IDESEP WFS, 0 cuota)
 * - 7 estaciones automáticas (cada 20 min desde Interoperabilidad, <= 504 req/día)
 */
export async function maybeRefreshSenamhiLive(
  currentPayload: SenamhiPayloadLike
): Promise<{ payload: SenamhiPayloadLike; refreshed: string[] }> {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    return { payload: currentPayload, refreshed: [] };
  }

  const senamhiApiKey = process.env.SENAMHI_API_KEY?.trim() || "";
  const admin = createSupabaseAdminClient();

  const [nowcastLockRes, advisoriesLockRes, stationsLockRes] =
    await Promise.all([
      admin.rpc("try_acquire_senamhi_refresh_lock", {
        p_kind: "nowcast",
        p_min_interval_seconds: NOWCAST_MIN_INTERVAL_SEC,
        p_lock_lease_seconds: NOWCAST_LEASE_SEC,
      }),
      admin.rpc("try_acquire_senamhi_refresh_lock", {
        p_kind: "advisories",
        p_min_interval_seconds: ADVISORIES_MIN_INTERVAL_SEC,
        p_lock_lease_seconds: ADVISORIES_LEASE_SEC,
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
  const gotAdvisoriesLock =
    !advisoriesLockRes.error && advisoriesLockRes.data === true;
  const gotStationsLock =
    !stationsLockRes.error && stationsLockRes.data === true;

  if (!gotNowcastLock && !gotAdvisoriesLock && !gotStationsLock) {
    return { payload: currentPayload, refreshed: [] };
  }

  const startedAtMs = Date.now();
  const ubigeos = currentPayload.distritos
    .map((d) => String(d.ubigeo || "").trim())
    .filter(Boolean);

  const firstDistAvisos = (currentPayload.distritos[0]?.avisos ?? null) as
    | Record<string, unknown>
    | null;
  const prevAviso24hSample =
    (firstDistAvisos?.lluvias_24h as Record<string, unknown> | undefined) ??
    null;
  const prevQuebradasSample =
    (firstDistAvisos?.activacion_quebradas as
      | Record<string, unknown>
      | undefined) ?? null;

  const applyAtomicPatch = async (params: {
    nowcastByUbigeo?: Record<string, { "1h": NowcastEntry; "2h": NowcastEntry }> | null;
    stationsById?: Record<string, StationLivePatch> | null;
    aviso24hByUbigeo?: Record<string, Aviso24hEntry> | null;
    mapaAviso24h?: MapaAviso24h | null;
    quebradasByUbigeo?: Record<string, QuebradaEntry> | null;
    mapaLluviaActual?: MapaLluviaActual | null;
  }): Promise<SenamhiPayloadLike | null> => {
    const { data: mergedPayload, error: patchError } = await admin.rpc(
      "apply_senamhi_live_patch",
      {
        p_nowcast_by_ubigeo: params.nowcastByUbigeo ?? null,
        p_stations_by_id: params.stationsById ?? null,
        p_actualizado_en: formatPeruNow(),
        p_aviso_24h_by_ubigeo: params.aviso24hByUbigeo ?? null,
        p_mapa_aviso_24h: params.mapaAviso24h ?? null,
        p_quebradas_by_ubigeo: params.quebradasByUbigeo ?? null,
        p_mapa_lluvia_actual: params.mapaLluviaActual ?? null,
      }
    );

    if (
      patchError ||
      !mergedPayload ||
      typeof mergedPayload !== "object" ||
      !Array.isArray((mergedPayload as SenamhiPayloadLike).distritos)
    ) {
      console.error("[senamhiLive] Error aplicando parche atómico:", patchError);
      return null;
    }

    return mergedPayload as SenamhiPayloadLike;
  };

  // Ejecutar 2 pistas desacopladas por host (cada pista persiste su propio parche atómico
  // o libera su candado de inmediato, evitando que una caída de IDESEP descarte las 7 estaciones):
  // - Pista A (`idesep.senamhi.gob.pe`): 1 solo socket secuencial keep-alive con deadline 20 s y cortocircuito
  // - Pista B (`interoperabilidad.senamhi.gob.pe`): 7 estaciones automáticas en paralelo (persistencia inmediata)
  const runIdesepTrack = async (): Promise<{
    payload: SenamhiPayloadLike | null;
    refreshed: string[];
    committedAtMs: number;
  }> => {
    if (!gotNowcastLock && !gotAdvisoriesLock) {
      return { payload: null, refreshed: [], committedAtMs: 0 };
    }

    const budget = createIdesepBudget(IDESEP_TOTAL_BUDGET_MS);

    const nowcastPatch = gotNowcastLock
      ? await fetchLiveNowcastingFromIdesep(ubigeos, budget)
      : null;

    // Si IDESEP abrió cortocircuito o agotó presupuesto en Nowcasting, saltar Advisories de inmediato
    const advisoriesPatch =
      gotAdvisoriesLock && canStartIdesepRequest(budget)
        ? await fetchLiveAdvisoriesFromIdesep(
            ubigeos,
            prevAviso24hSample,
            prevQuebradasSample,
            budget
          )
        : null;

    const releaseCalls: PromiseLike<unknown>[] = [];
    if (gotNowcastLock && !nowcastPatch) {
      releaseCalls.push(
        admin.rpc("release_senamhi_refresh_lock", {
          p_kind: "nowcast",
          p_cooldown_seconds: 60,
        })
      );
    }
    if (gotAdvisoriesLock && !advisoriesPatch) {
      releaseCalls.push(
        admin.rpc("release_senamhi_refresh_lock", {
          p_kind: "advisories",
          p_cooldown_seconds: 60,
        })
      );
    }
    if (releaseCalls.length > 0) {
      await Promise.allSettled(releaseCalls);
    }

    if (!nowcastPatch && !advisoriesPatch) {
      return { payload: null, refreshed: [], committedAtMs: 0 };
    }

    const merged = await applyAtomicPatch({
      nowcastByUbigeo: nowcastPatch?.nowcastByUbigeo ?? null,
      aviso24hByUbigeo: advisoriesPatch?.aviso24hByUbigeo ?? null,
      mapaAviso24h: advisoriesPatch?.mapaAviso24h ?? null,
      quebradasByUbigeo: advisoriesPatch?.quebradasByUbigeo ?? null,
      mapaLluviaActual: nowcastPatch?.mapaLluviaActual ?? null,
    });

    if (!merged) {
      return { payload: null, refreshed: [], committedAtMs: 0 };
    }

    const refreshed: string[] = [];
    if (nowcastPatch?.nowcastByUbigeo) refreshed.push("nowcast");
    if (nowcastPatch?.mapaLluviaActual) refreshed.push("nowcast_map");
    if (advisoriesPatch?.aviso24hByUbigeo) refreshed.push("aviso24h");
    if (advisoriesPatch?.quebradasByUbigeo) refreshed.push("quebradas");
    return { payload: merged, refreshed, committedAtMs: Date.now() };
  };

  const runStationsTrack = async (): Promise<{
    payload: SenamhiPayloadLike | null;
    refreshed: string[];
    committedAtMs: number;
  }> => {
    if (!gotStationsLock) {
      return { payload: null, refreshed: [], committedAtMs: 0 };
    }

    const stationsPatch = await fetchLiveAutoStations(senamhiApiKey);
    if (!stationsPatch) {
      await Promise.allSettled([
        admin.rpc("release_senamhi_refresh_lock", {
          p_kind: "stations",
          p_cooldown_seconds: 60,
        }),
      ]);
      return { payload: null, refreshed: [], committedAtMs: 0 };
    }

    const merged = await applyAtomicPatch({ stationsById: stationsPatch });
    if (!merged) {
      return { payload: null, refreshed: [], committedAtMs: 0 };
    }

    return { payload: merged, refreshed: ["stations"], committedAtMs: Date.now() };
  };

  const [idesepResult, stationsResult] = await Promise.all([
    runIdesepTrack(),
    runStationsTrack(),
  ]);

  const refreshed = [...idesepResult.refreshed, ...stationsResult.refreshed];
  const latestPayload =
    idesepResult.committedAtMs >= stationsResult.committedAtMs
      ? (idesepResult.payload ?? stationsResult.payload ?? currentPayload)
      : (stationsResult.payload ?? idesepResult.payload ?? currentPayload);

  if (refreshed.length > 0) {
    console.info(
      `[senamhiLive] Refresco en vivo OK (${refreshed.join("+")}) en ${Date.now() - startedAtMs} ms -> actualizado_en=${latestPayload.actualizado_en}`
    );
  } else {
    console.warn(
      `[senamhiLive] Refresco sin cambios tras ${Date.now() - startedAtMs} ms (candados liberados con cooldown 60 s).`
    );
  }

  return {
    payload: latestPayload,
    refreshed,
  };
}
