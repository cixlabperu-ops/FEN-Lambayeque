import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  DISTRICTS_LAMBAYEQUE,
  findNearestDistrict,
} from "@/data/mockGeoData";

export const runtime = "nodejs";

// Bounding box estricto del departamento de Lambayeque
const LAMBAYEQUE_BBOX = {
  minLng: -80.72,
  minLat: -7.26,
  maxLng: -79.08,
  maxLat: -5.44,
};

const PHOTON_URL = "https://photon.komoot.io/api/";
const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const UPSTREAM_TIMEOUT_MS = 4800;

const geocodeQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(2, "Ingresa al menos 2 caracteres.")
    .max(100, "Consulta demasiado larga."),
  lat: z.coerce.number().finite().optional(),
  lng: z.coerce.number().finite().optional(),
});

export interface GeocodeResultItem {
  id: string;
  name: string;
  subtitle: string;
  category: string;
  kind: "poi" | "street" | "area";
  districtId: string;
  districtName: string;
  coordinates: [number, number]; // [lng, lat]
  zoom: number;
}

function normalizeText(value: string): string {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isInsideLambayequeBbox(lng: number, lat: number): boolean {
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= LAMBAYEQUE_BBOX.minLng &&
    lng <= LAMBAYEQUE_BBOX.maxLng &&
    lat >= LAMBAYEQUE_BBOX.minLat &&
    lat <= LAMBAYEQUE_BBOX.maxLat
  );
}

function isLambayequeState(rawState?: string | null): boolean {
  if (!rawState) return true; // Si el proveedor no envía state, confiamos en bbox + verificación
  const norm = normalizeText(rawState);
  return norm === "" || norm.includes("lambayeque");
}

function detectMentionedDistrict(normalizedQuery: string) {
  // Ordenar por nombre más largo primero para evitar coincidencias parciales antes que nombres compuestos
  const sorted = [...DISTRICTS_LAMBAYEQUE].sort(
    (a, b) => b.name.length - a.name.length
  );
  for (const d of sorted) {
    const normName = normalizeText(d.name);
    if (normName.length >= 4 && normalizedQuery.includes(normName)) {
      return d;
    }
  }
  return null;
}

function classifyOsmPlace(
  osmKey?: string,
  osmValue?: string,
  photonType?: string
): { category: string; kind: "poi" | "street" | "area"; zoom: number } {
  const k = normalizeText(osmKey || "");
  const v = normalizeText(osmValue || "");
  const pt = normalizeText(photonType || "");

  if (v === "mall" || v === "department_store" || v === "shopping_centre") {
    return { category: "Centro comercial", kind: "poi", zoom: 16.5 };
  }
  if (v === "supermarket" || v === "marketplace") {
    return { category: "Mercado / Comercio", kind: "poi", zoom: 16.5 };
  }
  if (v === "hospital" || v === "clinic" || v === "doctors" || v === "pharmacy") {
    return { category: "Salud", kind: "poi", zoom: 16.5 };
  }
  if (v === "school" || v === "college" || v === "university" || v === "kindergarten") {
    return { category: "Educación", kind: "poi", zoom: 16.5 };
  }
  if (v === "park" || v === "square" || v === "plaza" || v === "stadium" || v === "pitch") {
    return { category: "Parque / Plaza", kind: "poi", zoom: 16.2 };
  }
  if (v === "bus_station" || v === "aerodrome" || v === "terminal") {
    return { category: "Transporte", kind: "poi", zoom: 16.0 };
  }
  if (v === "place_of_worship" || v === "townhall" || v === "police" || v === "fire_station") {
    return { category: "Institución", kind: "poi", zoom: 16.5 };
  }
  if (
    pt === "street" ||
    k === "highway" ||
    ["residential", "tertiary", "secondary", "primary", "trunk", "unclassified", "pedestrian", "service", "living_street"].includes(v)
  ) {
    return { category: "Calle / Avenida", kind: "street", zoom: 16.0 };
  }
  if (
    ["neighbourhood", "suburb", "quarter", "residential", "allotments", "hamlet", "isolated_dwelling"].includes(v) ||
    pt === "district" ||
    pt === "locality"
  ) {
    return { category: "Urbanización / Sector", kind: "area", zoom: 15.2 };
  }
  if (["village", "town", "city"].includes(v) || pt === "city") {
    return { category: "Localidad", kind: "area", zoom: 14.5 };
  }
  if (pt === "house") {
    return { category: "Dirección", kind: "poi", zoom: 17.0 };
  }
  if (k === "shop" || k === "amenity" || k === "tourism" || k === "leisure" || k === "building") {
    return { category: "Lugar de interés", kind: "poi", zoom: 16.5 };
  }
  return { category: "Ubicación", kind: "poi", zoom: 15.8 };
}

function deduplicateAndRank(
  items: GeocodeResultItem[],
  mentionedDistrictId: string | null,
  normalizedQuery: string
): GeocodeResultItem[] {
  const seen = new Map<string, GeocodeResultItem>();

  for (const item of items) {
    const key = `${normalizeText(item.name)}::${item.districtId}`;
    if (!seen.has(key)) {
      seen.set(key, item);
      continue;
    }
    // Preferir POI sobre área/calle si comparten el mismo nombre en el mismo distrito
    const existing = seen.get(key)!;
    if (existing.kind !== "poi" && item.kind === "poi") {
      seen.set(key, item);
    }
  }

  const unique = Array.from(seen.values());

  // Ordenar: coincidencia en distrito mencionado > coincidencia exacta/prefijo > POIs y calles
  unique.sort((a, b) => {
    const score = (x: GeocodeResultItem) => {
      let s = 0;
      const nn = normalizeText(x.name);
      if (mentionedDistrictId && x.districtId === mentionedDistrictId) s += 40;
      if (nn === normalizedQuery) s += 30;
      else if (nn.startsWith(normalizedQuery)) s += 18;
      else if (nn.includes(normalizedQuery)) s += 10;
      if (x.kind === "poi") s += 5;
      else if (x.kind === "street") s += 3;
      return s;
    };
    return score(b) - score(a);
  });

  return unique.slice(0, 7);
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_id?: number;
    osm_type?: string;
    osm_key?: string;
    osm_value?: string;
    type?: string;
    name?: string;
    street?: string;
    housenumber?: string;
    locality?: string;
    district?: string;
    city?: string;
    county?: string;
    state?: string;
    countrycode?: string;
  };
}

async function searchPhoton(
  query: string,
  biasLat: number,
  biasLng: number
): Promise<GeocodeResultItem[]> {
  const params = new URLSearchParams({
    q: query,
    bbox: `${LAMBAYEQUE_BBOX.minLng},${LAMBAYEQUE_BBOX.minLat},${LAMBAYEQUE_BBOX.maxLng},${LAMBAYEQUE_BBOX.maxLat}`,
    lat: biasLat.toFixed(4),
    lon: biasLng.toFixed(4),
    location_bias_scale: "0.2",
    limit: "14",
  });

  const res = await fetch(`${PHOTON_URL}?${params.toString()}`, {
    headers: {
      Accept: "application/json",
      "User-Agent": "FEN-Lambayeque-Geocode/1.0 (https://fen-lambayeque.vercel.app)",
    },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Photon HTTP ${res.status}`);
  }

  const json = (await res.json()) as { features?: PhotonFeature[] };
  const features = Array.isArray(json.features) ? json.features : [];
  const results: GeocodeResultItem[] = [];

  for (const f of features) {
    const coords = f.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!isInsideLambayequeBbox(lng, lat)) continue;

    const p = f.properties || {};
    if (p.countrycode && p.countrycode.toUpperCase() !== "PE") continue;
    if (!isLambayequeState(p.state)) continue;

    const rawName = (p.name || p.street || "").trim();
    if (!rawName) continue;

    const fullStreet =
      p.street && p.housenumber
        ? `${p.street} ${p.housenumber}`
        : p.street || "";

    const displayName = p.name
      ? p.name.trim()
      : fullStreet || rawName;

    const district = findNearestDistrict(lng, lat);
    const meta = classifyOsmPlace(p.osm_key, p.osm_value, p.type);

    const subParts: string[] = [meta.category];
    if (fullStreet && normalizeText(fullStreet) !== normalizeText(displayName)) {
      subParts.push(fullStreet);
    } else if (
      p.locality &&
      normalizeText(p.locality) !== normalizeText(displayName) &&
      normalizeText(p.locality) !== normalizeText(district.name)
    ) {
      subParts.push(p.locality);
    }
    subParts.push(district.name);

    results.push({
      id: `osm-p-${p.osm_type || "n"}-${p.osm_id || `${lng.toFixed(4)}_${lat.toFixed(4)}`}`,
      name: displayName,
      subtitle: subParts.join(" · "),
      category: meta.category,
      kind: meta.kind,
      districtId: district.id,
      districtName: district.name,
      coordinates: [Number(lng.toFixed(5)), Number(lat.toFixed(5))],
      zoom: meta.zoom,
    });
  }

  return results;
}

interface NominatimItem {
  place_id?: number;
  osm_id?: number;
  osm_type?: string;
  lat?: string;
  lon?: string;
  class?: string;
  type?: string;
  name?: string;
  display_name?: string;
  address?: {
    road?: string;
    house_number?: string;
    neighbourhood?: string;
    suburb?: string;
    city_district?: string;
    town?: string;
    city?: string;
    state?: string;
    region?: string;
  };
}

async function searchNominatim(query: string): Promise<GeocodeResultItem[]> {
  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    addressdetails: "1",
    countrycodes: "pe",
    viewbox: `${LAMBAYEQUE_BBOX.minLng},${LAMBAYEQUE_BBOX.maxLat},${LAMBAYEQUE_BBOX.maxLng},${LAMBAYEQUE_BBOX.minLat}`,
    bounded: "1",
    limit: "10",
  });

  const res = await fetch(`${NOMINATIM_URL}?${params.toString()}`, {
    headers: {
      Accept: "application/json",
      "Accept-Language": "es-PE,es;q=0.9",
      "User-Agent": "FEN-Lambayeque-Geocode/1.0 (cix.labperu@gmail.com)",
    },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Nominatim HTTP ${res.status}`);
  }

  const rows = (await res.json()) as NominatimItem[];
  if (!Array.isArray(rows)) return [];

  const results: GeocodeResultItem[] = [];
  for (const row of rows) {
    const lng = Number(row.lon);
    const lat = Number(row.lat);
    if (!isInsideLambayequeBbox(lng, lat)) continue;

    const addr = row.address || {};
    if (!isLambayequeState(addr.state || addr.region)) continue;

    const primaryName = (
      row.name ||
      addr.road ||
      (row.display_name ? row.display_name.split(",")[0] : "")
    ).trim();
    if (!primaryName) continue;

    const fullRoad =
      addr.road && addr.house_number
        ? `${addr.road} ${addr.house_number}`
        : addr.road || "";

    const displayName = row.name?.trim()
      ? row.name.trim()
      : fullRoad || primaryName;

    const district = findNearestDistrict(lng, lat);
    const meta = classifyOsmPlace(row.class, row.type);

    const subParts: string[] = [meta.category];
    if (fullRoad && normalizeText(fullRoad) !== normalizeText(displayName)) {
      subParts.push(fullRoad);
    } else if (
      addr.neighbourhood &&
      normalizeText(addr.neighbourhood) !== normalizeText(displayName) &&
      normalizeText(addr.neighbourhood) !== normalizeText(district.name)
    ) {
      subParts.push(addr.neighbourhood);
    }
    subParts.push(district.name);

    results.push({
      id: `osm-n-${row.place_id || row.osm_id || `${lng.toFixed(4)}_${lat.toFixed(4)}`}`,
      name: displayName,
      subtitle: subParts.join(" · "),
      category: meta.category,
      kind: meta.kind,
      districtId: district.id,
      districtName: district.name,
      coordinates: [Number(lng.toFixed(5)), Number(lat.toFixed(5))],
      zoom: meta.zoom,
    });
  }

  return results;
}

/**
 * GET /api/geocode?q=...&lat=...&lng=...
 * Geocodificador híbrido restringido estrictamente al departamento de Lambayeque:
 * - Primario: Photon (Komoot/OSM) para autocompletado rápido de calles, urbanizaciones y lugares.
 * - Respaldo automático: Nominatim (OpenStreetMap) si Photon falla o no devuelve coincidencias.
 * - Cacheado 24 h en Vercel Edge CDN para respuestas instantáneas sin sobrecargar OSM.
 */
export async function GET(request: NextRequest) {
  const parsed = geocodeQuerySchema.safeParse({
    q: request.nextUrl.searchParams.get("q") ?? "",
    lat: request.nextUrl.searchParams.get("lat") ?? undefined,
    lng: request.nextUrl.searchParams.get("lng") ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { results: [], error: parsed.error.issues[0]?.message ?? "Consulta inválida." },
      { status: 400 }
    );
  }

  const { q, lat, lng } = parsed.data;
  const normalizedQuery = normalizeText(q);
  const mentionedDistrict = detectMentionedDistrict(normalizedQuery);

  let biasLng = -79.8409; // Chiclayo por defecto
  let biasLat = -6.7714;
  if (mentionedDistrict) {
    biasLng = mentionedDistrict.coordinates[0];
    biasLat = mentionedDistrict.coordinates[1];
  } else if (
    typeof lng === "number" &&
    typeof lat === "number" &&
    isInsideLambayequeBbox(lng, lat)
  ) {
    biasLng = lng;
    biasLat = lat;
  }

  let rawResults: GeocodeResultItem[] = [];
  let source = "photon";

  try {
    rawResults = await searchPhoton(q, biasLat, biasLng);
  } catch (err) {
    console.warn("[GET /api/geocode] Photon falló, usando respaldo Nominatim:", err);
  }

  // Si Photon no devolvió resultados (o si mencionó un distrito que Photon omitió), consultar Nominatim
  const needsFallback =
    rawResults.length === 0 ||
    (mentionedDistrict !== null &&
      !rawResults.some((r) => r.districtId === mentionedDistrict.id));

  if (needsFallback) {
    try {
      const nomResults = await searchNominatim(q);
      if (nomResults.length > 0) {
        rawResults = [...rawResults, ...nomResults];
        source = rawResults.length === nomResults.length ? "nominatim" : "photon+nominatim";
      }
    } catch (nomErr) {
      console.warn("[GET /api/geocode] Nominatim falló:", nomErr);
    }
  }

  const results = deduplicateAndRank(
    rawResults,
    mentionedDistrict?.id ?? null,
    normalizedQuery
  );

  return NextResponse.json(
    { results, source },
    {
      headers: {
        "Cache-Control":
          "public, max-age=300, s-maxage=86400, stale-while-revalidate=604800",
      },
    }
  );
}
