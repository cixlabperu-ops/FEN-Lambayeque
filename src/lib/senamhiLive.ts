import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

const SERVICIOS_BASE = "https://servicios.senamhi.gob.pe/api";
const INTEROP_BASE = "https://interoperabilidad.senamhi.gob.pe/api";

const NOWCAST_MIN_INTERVAL_SEC = 300; // 5 min (0 cuota API)
const STATIONS_MIN_INTERVAL_SEC = 1200; // 20 min (<= 72 * 6 = 432 req/día << 1,000)
const NOWCAST_LEASE_SEC = 45;
const STATIONS_LEASE_SEC = 60;
const FETCH_TIMEOUT_MS = 14000; // Servidores SENAMHI Perú -> US East pueden tardar 6-11 s bajo tormenta
const REAL_24H_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 15 * 60 * 1000;

export const LAMBAYEQUE_AUTO_STATION_IDS = [
  "105138", // LA ESTANCIA (Olmos)
  "106137", // CHICLAYO
  "106140", // VISTA FLORIDA
  "106142", // EL CHOLOCAL (Motupe)
  "106148", // LAMBAYEQUE (EMA)
  "47201542", // TONGORRAPE (Chóchope / Salas)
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
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

interface NowcastEntry {
  aviso_numero: string;
  corrida_peru: string;
  validez_peru: string;
  vigencia_texto: string;
  nivel_maximo: number;
  categoria: string;
  badge: string;
  porcentaje_territorio: number;
  cobertura_territorio: Array<{
    nivel: number;
    categoria: string;
    badge: string;
    porcentaje: number;
  }>;
  texto_resumen: string;
}

interface StationLivePatch {
  precipitacion_24h_mm: number;
  ultima_actualizacion: string;
  detalle_24h: string;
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

  // Perú es UTC-5 todo el año (sin horario de verano)
  return Date.UTC(year, month - 1, day, hour + 5, minute, 0, 0);
}

interface RawTimeSeriesReading {
  date?: string;
  time?: string;
  values?: Array<{ column?: string; value?: unknown }>;
}

/**
 * Calcula lluvia acumulada estrictamente dentro de las últimas 24 horas reales
 * respecto a `nowMs` (hora actual de Perú), evitando sumar lecturas viejas si
 * una estación automática tuvo cortes de transmisión.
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

  const windowStartMs = nowMs - REAL_24H_MS;
  const windowEndMs = nowMs + CLOCK_SKEW_TOLERANCE_MS;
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
      detalle_24h: `Últimas 24 h (${in24h.length}/24 lecturas horarias · corte ${lastTs})`,
    };
  }

  // Si la estación no reportó en las últimas 24h reales, no arrastrar lluvia vieja
  const latest = validPts[validPts.length - 1];
  const lastTs = `${latest.date} ${latest.time}`.trim();
  return {
    precipitacion_24h_mm: 0.0,
    ultima_actualizacion: lastTs,
    detalle_24h: `Sin lecturas en las últimas 24 h (último corte ${lastTs})`,
  };
}

function parseLevelCode(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw);
  if (raw && typeof raw === "object" && "code" in raw) {
    return parseLevelCode((raw as { code?: unknown }).code);
  }
  const m = String(raw ?? "").match(/\d/);
  return m ? Number(m[0]) : 0;
}

interface NowcastReportForecast {
  validDate?: string;
  affectedZones?: Array<{
    id?: string;
    name?: string;
    provinces?: Array<{
      districts?: Array<{
        id?: string;
        level?: unknown;
        minimumPrecipitation?: number | null;
        maximumPrecipitation?: number | null;
      }>;
    }>;
  }>;
}

function extractLambayequeNowcast(
  forecast: NowcastReportForecast | undefined
): Map<string, { level: number; minPp: number | null; maxPp: number | null }> {
  const map = new Map<
    string,
    { level: number; minPp: number | null; maxPp: number | null }
  >();
  for (const dep of forecast?.affectedZones || []) {
    const depId = String(dep.id || "").trim();
    const depName = String(dep.name || "")
      .trim()
      .toUpperCase();
    if (depId !== "14" && depName !== "LAMBAYEQUE") continue;

    for (const prov of dep.provinces || []) {
      for (const dist of prov.districts || []) {
        const ub = String(dist.id || "").trim();
        const lvl = Math.min(3, Math.max(0, parseLevelCode(dist.level)));
        if (!ub || lvl < 1) continue;
        const prev = map.get(ub);
        if (!prev || lvl > prev.level) {
          map.set(ub, {
            level: lvl,
            minPp:
              typeof dist.minimumPrecipitation === "number"
                ? dist.minimumPrecipitation
                : null,
            maxPp:
              typeof dist.maximumPrecipitation === "number"
                ? dist.maximumPrecipitation
                : null,
          });
        }
      }
    }
  }
  return map;
}

async function fetchLiveNowcastingByUbigeo(
  ubigeos: string[]
): Promise<Record<string, { "1h": NowcastEntry; "2h": NowcastEntry }> | null> {
  try {
    const res = await fetch(`${SERVICIOS_BASE}/risks/nowcasting/report`, {
      headers: {
        Accept: "application/json",
        "User-Agent": "FEN-Lambayeque-Live/2.2",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      data?: {
        emissionDate?: string;
        oneHourForecast?: NowcastReportForecast;
        twoHourForecast?: NowcastReportForecast;
      };
    };
    const rep = json?.data;
    if (!rep || (!rep.oneHourForecast && !rep.twoHourForecast)) return null;

    const emRaw = String(rep.emissionDate || "")
      .replace(" horas", "")
      .trim();
    const runShort =
      emRaw.length >= 16 ? `${emRaw.slice(0, 5)} · ${emRaw.slice(11, 16)} h` : "";
    const startHhmm = emRaw.length >= 16 ? emRaw.slice(11, 16) : "";

    const horizons: Array<{
      key: "1h" | "2h";
      obj: NowcastReportForecast | undefined;
    }> = [
      { key: "1h", obj: rep.oneHourForecast },
      { key: "2h", obj: rep.twoHourForecast },
    ];

    const byHorizon = new Map<
      "1h" | "2h",
      {
        endHhmm: string;
        vigenciaTexto: string;
        affected: Map<
          string,
          { level: number; minPp: number | null; maxPp: number | null }
        >;
      }
    >();

    for (const h of horizons) {
      const vd = String(h.obj?.validDate || "")
        .replace(" horas", "")
        .trim();
      const endHhmm = vd.length >= 16 ? vd.slice(11, 16) : vd;
      const vigenciaTexto =
        startHhmm && endHhmm
          ? `Vigente: ${startHhmm} → ${endHhmm} h`
          : endHhmm
            ? `Válido hasta ${endHhmm} h`
            : "Sin corrida satelital vigente";
      byHorizon.set(h.key, {
        endHhmm,
        vigenciaTexto,
        affected: extractLambayequeNowcast(h.obj),
      });
    }

    const out: Record<string, { "1h": NowcastEntry; "2h": NowcastEntry }> = {};
    for (const ub of ubigeos) {
      const entryPair = {} as { "1h": NowcastEntry; "2h": NowcastEntry };
      for (const key of ["1h", "2h"] as const) {
        const hData = byHorizon.get(key)!;
        const hit = hData.affected.get(ub);
        const maxLvl = hit ? hit.level : 0;
        const meta = NOWCAST_META[maxLvl] || NOWCAST_META[0];
        const ppRange =
          hit && hit.minPp !== null && hit.maxPp !== null
            ? ` (${hit.minPp}–${hit.maxPp} mm)`
            : "";

        entryPair[key] = {
          aviso_numero: runShort ? `Corrida ${runShort}` : "Corrida GOES-19",
          corrida_peru: emRaw,
          validez_peru: hData.endHhmm,
          vigencia_texto: hData.vigenciaTexto,
          nivel_maximo: maxLvl,
          categoria: meta.label,
          badge: meta.badge,
          porcentaje_territorio: maxLvl > 0 ? 100.0 : 0.0,
          cobertura_territorio:
            maxLvl > 0
              ? [
                  {
                    nivel: maxLvl,
                    categoria: meta.label,
                    badge: meta.badge,
                    porcentaje: 100.0,
                  },
                ]
              : [],
          texto_resumen:
            maxLvl > 0
              ? `${meta.label}${ppRange}`
              : "Sin lluvias intensas previstas en el distrito",
        };
      }
      out[ub] = entryPair;
    }

    return out;
  } catch (err) {
    console.error("[senamhiLive] Error consultando Nowcasting en vivo:", err);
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
            "User-Agent": "FEN-Lambayeque-Live/2.2",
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
 * Intenta refrescar Nowcasting (cada 5 min, 0 cuota) y las 6 estaciones automáticas
 * (cada 20 min, <= 432 req/día) usando candados atómicos en PostgreSQL.
 * Ante cualquier fallo o contención devuelve el snapshot existente sin afectar latencia.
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
    gotNowcastLock ? fetchLiveNowcastingByUbigeo(ubigeos) : Promise.resolve(null),
    gotStationsLock
      ? fetchLiveAutoStations(senamhiApiKey)
      : Promise.resolve(null),
  ]);

  // Liberar con enfriamiento (60s) cualquier candado cuya consulta haya fallado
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
