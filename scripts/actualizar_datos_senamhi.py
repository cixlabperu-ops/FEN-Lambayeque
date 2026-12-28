#!/usr/bin/env python3
"""
Actualizador oficial de datos SENAMHI -> Supabase (`public.senamhi_snapshots`)
Ejecutado cada 30 min en GitHub Actions (cron 7,37 * * * *).

Fuentes reales combinadas:
1. Aviso 24h (WFS `g_prono_pp_24h:view_aviso24h` + `servicios.senamhi.gob.pe`)  -> 0 llamadas de cuota API
   + Generación de polígonos SVG del Mapa de Intensidad de Lambayeque (`mapa_aviso_24h`)
2. Nowcasting 1h y 2h (WFS `g_nowcasting:view_nowcasting` + respaldo `nowcasting/report`) -> 0 llamadas de cuota API
3. Activación de Quebradas (WFS `g_acti_quebrada:view_av_activ_qdra` + `ravines/current`) -> 0 llamadas de cuota API
   + Parser resiliente de severidad (columna `nivel` o respaldo textual desde `descripcion`)
4. Estaciones en tiempo real (`interoperabilidad.senamhi.gob.pe/api` con apikey):
   - En corridas normales: consulta directamente las 6 estaciones automáticas de Lambayeque (6 req/corrida)
   - Cada >= 6 horas (basado en timestamp persistido, o con REFRESH_MONTHLY=1):
     refresca todas las 14 estaciones (incluyendo convencionales) + acumulado mensual del mes/año actual (28 req)
   -> Consumo típico: ~288-376 req/día << límite 1,000/día.

Variables de entorno requeridas (GitHub Secrets):
  - SENAMHI_API_KEY
  - SUPABASE_URL
  - SUPABASE_SERVICE_ROLE_KEY

Opcional:
  - DRY_RUN=1 (no escribe en Supabase)
  - REFRESH_MONTHLY=1 (fuerza actualización completa de 14 estaciones + acumulado mensual)
"""

from __future__ import annotations

import copy
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from pyproj import Transformer
from shapely.geometry import MultiPolygon, Polygon, box, shape
from shapely.ops import transform as shapely_transform
from shapely.ops import unary_union

INTEROP_BASE = "https://interoperabilidad.senamhi.gob.pe/api"
SERVICIOS_BASE = "https://servicios.senamhi.gob.pe/api"
IDESEP_BASE = "https://idesep.senamhi.gob.pe/geoserver"

MAX_API_CALLS_PER_RUN = 12  # Corrida normal: 6 automáticas; sube a 32 en refresco completo (>= 6 h)
FULL_REFRESH_INTERVAL_HOURS = 6.0
REQUEST_TIMEOUT_SEC = 24
PERU_TZ = dt.timezone(dt.timedelta(hours=-5))

# Proyección fija compartida con src/components/senamhi/lambayeque-map-paths.js (viewBox 0 0 320 320)
MAP_VIEW_W = 320.0
MAP_VIEW_H = 320.0
MAP_LON_MIN = -80.82
MAP_LON_MAX = -78.93
MAP_LAT_MIN = -7.27
MAP_LAT_MAX = -5.39
MAP_VIEWPORT_BOX = box(MAP_LON_MIN, MAP_LAT_MIN, MAP_LON_MAX, MAP_LAT_MAX)

REPO_ROOT = Path(__file__).resolve().parent.parent
BASE_JSON_PATH = REPO_ROOT / "public" / "data" / "senamhi_lambayeque_distritos.json"
DISTRICTS_GEOJSON_PATH = REPO_ROOT / "scripts" / "data" / "distritos_lambayeque_inei.geojson"

TO_UTM17S = Transformer.from_crs("EPSG:4326", "EPSG:32717", always_xy=True).transform

MONTH_ES = {
    1: "ene", 2: "feb", 3: "mar", 4: "abr", 5: "may", 6: "jun",
    7: "jul", 8: "ago", 9: "set", 10: "oct", 11: "nov", 12: "dic",
}

AVISO_24H_META = {
    1: {"label": "Nivel 1 · Sin peligro", "short": "Sin peligro", "badge": "blanco"},
    2: {"label": "Nivel 2 · Peligro moderado", "short": "Peligro moderado", "badge": "amarillo"},
    3: {"label": "Nivel 3 · Peligro fuerte", "short": "Peligro fuerte", "badge": "naranja"},
    4: {"label": "Nivel 4 · Peligro extremo", "short": "Peligro extremo", "badge": "rojo"},
}

NOWCAST_SOURCE_LABEL = "Satélite GOES-19 (SENAMHI)"

NOWCAST_META = {
    0: {"label": "Sin lluvias intensas", "short": "Sin aviso", "badge": "blanco"},
    1: {"label": "Lluvia moderada (Nivel 1)", "short": "Lluvia moderada", "badge": "amarillo"},
    2: {"label": "Lluvia fuerte (Nivel 2)", "short": "Lluvia fuerte", "badge": "naranja"},
    3: {"label": "Lluvia extrema (Nivel 3)", "short": "Lluvia extrema", "badge": "rojo"},
}

QUEBRADA_META = {
    0: {"label": "Sin aviso de activación", "short": "Sin aviso", "badge": "blanco"},
    2: {"label": "Nivel 2 · Peligro moderado", "short": "Peligro moderado", "badge": "amarillo"},
    3: {"label": "Nivel 3 · Peligro fuerte", "short": "Peligro fuerte", "badge": "naranja"},
    4: {"label": "Nivel 4 · Peligro extremo", "short": "Peligro extremo", "badge": "rojo"},
}

api_calls_count = 0
last_rate_limit_remaining: str | None = None


def http_get_json(
    url: str,
    headers: dict[str, str] | None = None,
    timeout: int = REQUEST_TIMEOUT_SEC,
    retries: int = 3,
) -> Any:
    """GET JSON con reintentos y backoff exponencial ante micro-cortes de SENAMHI/IDESEP."""
    hdrs = {
        "Accept": "application/json",
        "User-Agent": "FEN-Lambayeque-Sync/2.1",
    }
    if headers:
        hdrs.update(headers)

    last_exc: Exception | None = None
    for attempt in range(1, max(1, retries) + 1):
        req = urllib.request.Request(url, headers=hdrs, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as exc:
            last_exc = exc
            # No reintentar errores de cliente (400/401/403/404)
            if exc.code in (400, 401, 403, 404):
                raise
            if attempt < retries:
                time.sleep(1.5 * attempt)
        except Exception as exc:
            last_exc = exc
            if attempt < retries:
                time.sleep(1.5 * attempt)
    assert last_exc is not None
    raise last_exc


def interop_get_json(path: str, api_key: str) -> Any | None:
    """GET controlado contra la API de Interoperabilidad SENAMHI (cuota 1,000 req/día)."""
    global api_calls_count, last_rate_limit_remaining

    if api_calls_count >= MAX_API_CALLS_PER_RUN:
        print(
            f"[INTEROP] Tope de {MAX_API_CALLS_PER_RUN} llamadas alcanzado; omitiendo {path}",
            file=sys.stderr,
        )
        return None

    url = f"{INTEROP_BASE}{path}"
    for attempt in (1, 2):
        if api_calls_count >= MAX_API_CALLS_PER_RUN:
            return None
        req = urllib.request.Request(
            url,
            headers={
                "Accept": "application/json",
                "apikey": api_key,
                "User-Agent": "FEN-Lambayeque-Sync/2.1",
            },
            method="GET",
        )
        api_calls_count += 1
        try:
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
                rem = resp.headers.get("x-ratelimit-remaining")
                lim = resp.headers.get("x-ratelimit-limit")
                if rem is not None:
                    last_rate_limit_remaining = f"{rem}/{lim or '?'}"
                raw = resp.read().decode("utf-8", errors="replace")
                print(
                    f"[INTEROP] #{api_calls_count} GET {path} -> {resp.status} "
                    f"(cuota restante: {last_rate_limit_remaining or 'n/d'})"
                )
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            print(f"[INTEROP] #{api_calls_count} GET {path} -> HTTP {exc.code}", file=sys.stderr)
            if exc.code in (400, 401, 403, 404, 429) or attempt >= 2:
                return None
            time.sleep(1.5)
        except Exception as exc:
            print(f"[INTEROP] #{api_calls_count} GET {path} -> Error: {exc}", file=sys.stderr)
            if attempt >= 2:
                return None
            time.sleep(1.5)
    return None


def parse_nivel_int(val: Any) -> int:
    if val is None:
        return 0
    for ch in str(val).strip().upper():
        if ch.isdigit():
            return int(ch)
    return 0


def parse_quebrada_nivel(props: dict[str, Any]) -> int:
    """
    Extrae el nivel de peligro de activación de quebradas (2=moderada, 3=fuerte, 4=extrema).
    Soporta tanto el atributo numérico `nivel` como respaldo textual desde `descripcion`
    (SENAMHI eliminó la columna `nivel` de `g_acti_quebrada:view_av_activ_qdra`).
    """
    lvl = parse_nivel_int(props.get("nivel"))
    if lvl >= 2:
        return min(4, lvl)

    desc = str(props.get("descripcion") or "").strip().lower()
    if any(k in desc for k in ("magnitud extrema", "peligro extremo", "nivel 4", "extrema", "muy alta")):
        return 4
    if any(k in desc for k in ("magnitud fuerte", "peligro fuerte", "magnitud severa", "nivel 3", "fuerte", "severa")):
        return 3
    if any(k in desc for k in ("magnitud moderada", "peligro moderado", "nivel 2", "moderada")):
        return 2
    return 0


def parse_rain_val(v: Any) -> float | None:
    """Decodifica valor de precipitación SENAMHI: T=0.0, -999/null=None, -888+x=x."""
    if v is None:
        return None
    if isinstance(v, str):
        s = v.strip().upper()
        if s == "T":
            return 0.0
        if s in ("", "S/D", "SD", "NULL", "-999", "-999.0", "NA", "N/A"):
            return None
        try:
            num = float(s)
        except ValueError:
            return None
    else:
        try:
            num = float(v)
        except (TypeError, ValueError):
            return None
    if num <= -900:
        return None
    if -890 <= num < 0:
        return max(0.0, num + 888.0)
    return max(0.0, num)


def fmt_dt_es(dt_obj: dt.datetime) -> str:
    return f"{dt_obj.day:02d} {MONTH_ES[dt_obj.month]} · {dt_obj.strftime('%H:%M')} h"


def parse_iso_local(s: Any) -> dt.datetime | None:
    if not s:
        return None
    s_clean = str(s).strip().replace("Z", "")
    if len(s_clean) > 19 and s_clean[19] in "+-":
        s_clean = s_clean[:19]
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return dt.datetime.strptime(s_clean, fmt)
        except ValueError:
            continue
    return None


def parse_peru_reading_dt(date_str: str, time_str: str) -> dt.datetime | None:
    """Parsea fecha/hora local Perú (DD/MM/YYYY o YYYY-MM-DD + HH:MM) a datetime con PERU_TZ."""
    d = str(date_str or "").strip()
    t = str(time_str or "").strip()
    if not d:
        return None
    base_date: dt.date | None = None
    for fmt in ("%d/%m/%Y", "%Y-%m-%d"):
        try:
            base_date = dt.datetime.strptime(d[:10], fmt).date()
            break
        except ValueError:
            continue
    if base_date is None:
        return None
    hour, minute = 0, 0
    if t:
        parts = t.split(":")
        if len(parts) >= 2 and parts[0].isdigit() and parts[1][:2].isdigit():
            hour = int(parts[0])
            minute = int(parts[1][:2])
    return dt.datetime(base_date.year, base_date.month, base_date.day, hour, minute, tzinfo=PERU_TZ)


def apply_station_migrations(distritos: list[dict[str, Any]]) -> None:
    """
    Aplica y garantiza las asignaciones curadas de estaciones automáticas en Lambayeque:
    1. Mochumí (140305): LAMBAYEQUE automática (106148, EMA) en lugar de 106108.
    2. Reque (140113), Etén (140103), Etén Puerto (140104), Monsefú (140108) y
       Santa Rosa (140114): REQUE automática (106147, EMA) en las mismas coordenadas
       que 106046, preservando las series históricas Normal + Niño 97–98.
    3. Motupe (140307): normaliza nombre/coordenadas oficiales de 106142 -> MOTUPE (EAMA).
    4. Salas (140310): migra de 47201542 (Tongorrape) a MOTUPE automática (106142, EAMA).
    """
    # 1. Mochumí -> 106148 LAMBAYEQUE automática
    ema_lambayeque = next(
        (
            d.get("estacion_referencia")
            for d in distritos
            if str((d.get("estacion_referencia") or {}).get("stationId", "")).strip() == "106148"
        ),
        None,
    )
    if ema_lambayeque:
        for d in distritos:
            if str(d.get("ubigeo", "")).strip() != "140305":
                continue
            est = d.get("estacion_referencia") or {}
            if str(est.get("stationId", "")).strip() != "106148":
                migrated = copy.deepcopy(ema_lambayeque)
                migrated["distancia_km"] = est.get("distancia_km", 19.2)
                migrated["distancia_capital_km"] = est.get("distancia_capital_km", 21.3)
                migrated["capital_distrital"] = est.get("capital_distrital", "MOCHUMI")
                d["estacion_referencia"] = migrated
                print("[GEO] Estación de Mochumí (140305) migrada a LAMBAYEQUE automática (106148)")

    # 2. Reque + Etén + Etén Puerto + Monsefú + Santa Rosa -> 106147 REQUE automática
    reque_ubigeos = {"140103", "140104", "140108", "140113", "140114"}
    reque_migrated_count = 0
    for d in distritos:
        ub = str(d.get("ubigeo", "")).strip()
        if ub not in reque_ubigeos:
            continue
        est = d.get("estacion_referencia") or {}
        if str(est.get("stationId", "")).strip() != "106147" or est.get("subTypeId") != "A":
            est["stationId"] = "106147"
            est["nombre"] = "REQUE"
            est["tipo"] = "Automática"
            est["subTypeId"] = "A"
            est["categoria"] = "EMA"
            est["latitud"] = -6.88613
            est["longitud"] = -79.8355
            est["altitud_m"] = 13
            d["estacion_referencia"] = est
            reque_migrated_count += 1
    if reque_migrated_count > 0:
        print(f"[GEO] {reque_migrated_count} distritos de la zona Reque migrados a REQUE automática (106147)")

    # 3. Normalizar 106142 -> MOTUPE (EAMA, coordenadas oficiales -6.16236, -79.7129, 132 m)
    motupe_template = None
    for d in distritos:
        est = d.get("estacion_referencia") or {}
        if str(est.get("stationId", "")).strip() == "106142":
            if est.get("nombre") != "MOTUPE" or est.get("latitud") != -6.16236:
                est["nombre"] = "MOTUPE"
                est["tipo"] = "Automática"
                est["subTypeId"] = "A"
                est["categoria"] = "EAMA"
                est["latitud"] = -6.16236
                est["longitud"] = -79.7129
                est["altitud_m"] = 132
                if str(d.get("ubigeo", "")).strip() == "140307":
                    est["distancia_km"] = 0.9
                    est["distancia_capital_km"] = 1.1
                d["estacion_referencia"] = est
                print(f"[GEO] Estación 106142 normalizada a MOTUPE oficial en {d.get('distrito')}")
            if motupe_template is None:
                motupe_template = est

    # 4. Salas (140310) -> 106142 MOTUPE automática (17.4 km de la capital)
    if motupe_template:
        for d in distritos:
            if str(d.get("ubigeo", "")).strip() != "140310":
                continue
            est = d.get("estacion_referencia") or {}
            if str(est.get("stationId", "")).strip() != "106142":
                migrated = copy.deepcopy(motupe_template)
                migrated["distancia_km"] = 19.4
                migrated["distancia_capital_km"] = 17.4
                migrated["capital_distrital"] = est.get("capital_distrital", "SALAS")
                d["estacion_referencia"] = migrated
                print("[GEO] Estación de Salas (140310) migrada a MOTUPE automática (106142)")


def parse_iso_utc(s: Any) -> dt.datetime | None:
    if not s:
        return None
    try:
        raw = str(s).strip().replace("Z", "+00:00")
        parsed = dt.datetime.fromisoformat(raw)
        if parsed.tzinfo is None:
            return parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(dt.timezone.utc)
    except Exception:
        return None


def to_utm17s(geom: Any) -> Any:
    projected = shapely_transform(TO_UTM17S, geom)
    return projected.buffer(0)


def project_to_map_svg(lon: float, lat: float) -> tuple[float, float]:
    x = (lon - MAP_LON_MIN) / (MAP_LON_MAX - MAP_LON_MIN) * MAP_VIEW_W
    y = (MAP_LAT_MAX - lat) / (MAP_LAT_MAX - MAP_LAT_MIN) * MAP_VIEW_H
    return round(x, 1), round(y, 1)


def ring_to_svg_path(coords: Any) -> str:
    pts = [project_to_map_svg(c[0], c[1]) for c in coords]
    dedup: list[tuple[float, float]] = []
    for p in pts:
        if not dedup or p != dedup[-1]:
            dedup.append(p)
    if len(dedup) < 3:
        return ""
    if dedup[0] == dedup[-1]:
        dedup = dedup[:-1]
    if len(dedup) < 3:
        return ""
    parts = [f"M{dedup[0][0]:.1f} {dedup[0][1]:.1f}"]
    for x, y in dedup[1:]:
        parts.append(f"L{x:.1f} {y:.1f}")
    parts.append("Z")
    return "".join(parts)


def geom_to_svg_path(geom: Any, simplify_tol: float = 0.004) -> str:
    """Convierte una geometría WGS84 (recortada al viewport Lambayeque) a un SVG path compacto."""
    if geom is None or geom.is_empty:
        return ""
    clipped = geom.buffer(0).intersection(MAP_VIEWPORT_BOX)
    if clipped.is_empty:
        return ""
    simplified = clipped.simplify(simplify_tol, preserve_topology=True)
    polys: list[Polygon] = []
    if isinstance(simplified, Polygon):
        polys = [simplified]
    elif isinstance(simplified, MultiPolygon):
        polys = list(simplified.geoms)
    else:
        for sub in getattr(simplified, "geoms", []):
            if isinstance(sub, Polygon):
                polys.append(sub)
            elif isinstance(sub, MultiPolygon):
                polys.extend(sub.geoms)

    out: list[str] = []
    for p in polys:
        if p.area < 1e-5:
            continue
        ext = ring_to_svg_path(p.exterior.coords)
        if ext:
            out.append(ext)
        for hole in p.interiors:
            if Polygon(hole).area >= 2e-5:
                hp = ring_to_svg_path(hole.coords)
                if hp:
                    out.append(hp)
    return " ".join(out)


def load_district_geometries() -> dict[str, dict[str, Any]]:
    """Carga los 38 polígonos distritales de Lambayeque proyectados a UTM 17S."""
    if DISTRICTS_GEOJSON_PATH.exists():
        gj = json.loads(DISTRICTS_GEOJSON_PATH.read_text(encoding="utf-8"))
    else:
        cql = urllib.parse.quote("iddist LIKE '14%'")
        u = (
            f"{IDESEP_BASE}/g_carto_fundamento/ows?"
            "service=WFS&version=1.0.0&request=GetFeature&typeName=g_carto_fundamento:distritos"
            f"&outputFormat=application/json&srsName=EPSG:4326&CQL_FILTER={cql}"
        )
        gj = http_get_json(u, timeout=35)

    geoms: dict[str, dict[str, Any]] = {}
    for feat in gj.get("features", []):
        props = feat.get("properties") or {}
        ubigeo = str(props.get("iddist") or props.get("ubigeo") or "").strip()
        if not ubigeo or not feat.get("geometry"):
            continue
        g_utm = to_utm17s(shape(feat["geometry"]).buffer(0))
        area = float(g_utm.area)
        if area > 0:
            geoms[ubigeo] = {"geom": g_utm, "area_m2": area}
    print(f"[GEO] {len(geoms)} polígonos distritales UTM 17S cargados")
    return geoms


def fetch_aviso_24h(
    dist_geoms: dict[str, dict[str, Any]],
    previous_aviso_sample: dict[str, Any] | None = None,
) -> tuple[dict[str, dict[str, Any]], dict[str, Any]] | None:
    """[1/4] Aviso 24h desde WFS g_prono_pp_24h:view_aviso24h + metadatos + mapa SVG."""
    print("[1/4] Consultando WFS + metadatos Aviso 24 horas...")
    try:
        u = (
            f"{IDESEP_BASE}/g_prono_pp_24h/ows?"
            "service=WFS&version=1.0.0&request=GetFeature&typeName=g_prono_pp_24h:view_aviso24h"
            "&outputFormat=application/json&srsName=EPSG:4326"
        )
        gj = http_get_json(u, timeout=30)
    except Exception as exc:
        print(f"  [WARN] Falló WFS Aviso 24h: {exc}", file=sys.stderr)
        return None

    feats = gj.get("features", [])
    fecha = ""
    by_level: dict[int, list[Any]] = {}
    for f in feats:
        props = f.get("properties") or {}
        if not fecha and props.get("fecha"):
            fecha = str(props["fecha"]).replace("Z", "")
        lvl = parse_nivel_int(props.get("nivel"))
        if lvl < 1 or not f.get("geometry"):
            continue
        try:
            by_level.setdefault(lvl, []).append(shape(f["geometry"]).buffer(0))
        except Exception:
            continue

    now_pe = dt.datetime.now(PERU_TZ).replace(tzinfo=None)
    aviso_num = None
    aviso_year = fecha[:4] if len(fecha) >= 4 else str(now_pe.year)
    emitted_dt = None
    valid_from_dt = None
    valid_to_dt = None

    # Consultar rain-advisories/current con timeout corto (servicios.senamhi.gob.pe puede bloquear IPs cloud US)
    cur: dict[str, Any] = {}
    servicios_reachable = False
    try:
        cur = (http_get_json(f"{SERVICIOS_BASE}/risks/rain-advisories/current", timeout=5, retries=1).get("data") or {})
        servicios_reachable = True
    except Exception as exc:
        print(f"  [WARN] Metadatos current Aviso 24h no accesibles ({exc}); usando WFS/previo", file=sys.stderr)

    if cur and (cur.get("isoDate") == fecha or not fecha):
        if not fecha and cur.get("isoDate"):
            fecha = str(cur["isoDate"])
        aviso_num = cur.get("number")
        aviso_year = str(cur.get("year") or aviso_year)
        emitted_dt = parse_iso_local(cur.get("emittedAt"))
    elif servicios_reachable:
        if len(fecha) == 10:
            try:
                dls = (http_get_json(f"{SERVICIOS_BASE}/risks/rain-advisories/downloads", timeout=6, retries=1).get("data") or [])
                ddmmyyyy = f"{fecha[8:10]}/{fecha[5:7]}/{fecha[0:4]}"
                match_dl = next((x for x in dls if x.get("date") == ddmmyyyy), None)
                if match_dl:
                    aviso_num = match_dl.get("number")
            except Exception as exc:
                print(f"  [WARN] Metadatos downloads Aviso 24h: {exc}", file=sys.stderr)
        if aviso_num is None and cur.get("number"):
            aviso_num = cur.get("number")
        try:
            cat = http_get_json(f"{SERVICIOS_BASE}/tiles/avisos/lluvia-24h/catalogo.json", timeout=6, retries=1)
            cat_act = parse_iso_local(cat.get("actualizado"))
            if cat_act and cat_act.strftime("%Y-%m-%d") == fecha:
                emitted_dt = cat_act
        except Exception as exc:
            print(f"  [WARN] Metadatos catalogo Aviso 24h: {exc}", file=sys.stderr)

    if emitted_dt:
        valid_from_dt = emitted_dt
        valid_to_dt = emitted_dt + dt.timedelta(hours=24)

    # Si servicios.senamhi.gob.pe no respondió pero ya teníamos metadatos oficiales para la misma fecha, preservarlos
    prev_ok = (
        isinstance(previous_aviso_sample, dict)
        and fecha
        and str(previous_aviso_sample.get("fecha") or "") == fecha
        and "N°" in str(previous_aviso_sample.get("aviso_numero") or "")
    )
    if aviso_num:
        aviso_ref = f"Aviso N° {aviso_num}-{aviso_year}"
    elif prev_ok:
        aviso_ref = str(previous_aviso_sample["aviso_numero"])
    else:
        # El Aviso de lluvias 24h del SENAMHI es estrictamente diario (1 por día del año: N° 1 el 01/01 .. N° 361 el 27/12)
        try:
            f_date_num = dt.date.fromisoformat((fecha or now_pe.strftime("%Y-%m-%d"))[:10])
            aviso_ref = f"Aviso N° {f_date_num.timetuple().tm_yday}-{f_date_num.year}"
        except Exception:
            aviso_ref = f"Aviso {fecha or now_pe.strftime('%Y-%m-%d')}"

    if valid_from_dt and valid_to_dt:
        vigencia_texto = f"Vigente: {fmt_dt_es(valid_from_dt)} → {fmt_dt_es(valid_to_dt)} (24 h)"
        emision_texto = fmt_dt_es(emitted_dt)
        vig_inicio_str = fmt_dt_es(valid_from_dt)
        vig_fin_str = fmt_dt_es(valid_to_dt)
    elif prev_ok and previous_aviso_sample.get("vigencia_fin"):
        vigencia_texto = str(previous_aviso_sample.get("vigencia_texto") or f"Emisión {fecha} · Vigencia 24 h")
        emision_texto = str(previous_aviso_sample.get("fecha_emision") or fecha)
        vig_inicio_str = str(previous_aviso_sample.get("vigencia_inicio") or "")
        vig_fin_str = str(previous_aviso_sample.get("vigencia_fin") or "")
    else:
        # Emisión estándar diaria SENAMHI 24h (12:00 → día siguiente 12:00) si solo tenemos fecha WFS
        try:
            f_date = dt.date.fromisoformat(fecha[:10])
            std_from = dt.datetime(f_date.year, f_date.month, f_date.day, 12, 0)
            std_to = std_from + dt.timedelta(hours=24)
            vigencia_texto = f"Vigente: {fmt_dt_es(std_from)} → {fmt_dt_es(std_to)} (24 h)"
            emision_texto = fmt_dt_es(std_from)
            vig_inicio_str = fmt_dt_es(std_from)
            vig_fin_str = fmt_dt_es(std_to)
        except Exception:
            vigencia_texto = f"Emisión {fecha} · Vigencia 24 h"
            emision_texto = fecha
            vig_inicio_str = ""
            vig_fin_str = ""
    print(f"  -> {aviso_ref} | {vigencia_texto} ({len(feats)} polígonos WFS)")

    level_geoms_wgs84 = {lvl: unary_union(geoms).buffer(0) for lvl, geoms in by_level.items()}
    level_geoms_utm = {lvl: to_utm17s(g) for lvl, g in level_geoms_wgs84.items()}

    # Construir polígonos SVG del Mapa de Intensidad de Lambayeque (niveles 2, 3, 4)
    zonas_svg: dict[str, str] = {}
    for lvl in (2, 3, 4):
        if lvl in level_geoms_wgs84:
            path_d = geom_to_svg_path(level_geoms_wgs84[lvl], simplify_tol=0.004)
            if path_d:
                zonas_svg[str(lvl)] = path_d

    mapa_aviso_24h = {
        "viewBox": f"0 0 {int(MAP_VIEW_W)} {int(MAP_VIEW_H)}",
        "aviso_numero": aviso_ref,
        "fecha": fecha,
        "zonas": zonas_svg,
    }
    print(f"  -> Mapa SVG Aviso 24h generado (niveles con cobertura en viewport: {sorted(zonas_svg.keys())})")

    out: dict[str, dict[str, Any]] = {}
    for ubigeo, info in dist_geoms.items():
        dgeom = info["geom"]
        darea = info["area_m2"]
        remaining = dgeom
        cov = []
        for lvl in (4, 3, 2, 1):
            if lvl not in level_geoms_utm or remaining.is_empty:
                continue
            inter = remaining.intersection(level_geoms_utm[lvl])
            if not inter.is_empty:
                pct = (inter.area / darea) * 100.0
                if pct >= 0.5:
                    cov.append({
                        "nivel": lvl,
                        "categoria": AVISO_24H_META[lvl]["label"],
                        "categoria_corta": AVISO_24H_META[lvl]["short"],
                        "badge": AVISO_24H_META[lvl]["badge"],
                        "porcentaje": round(pct, 1),
                    })
                    remaining = remaining.difference(inter)

        rem_pct = (remaining.area / darea) * 100.0 if not remaining.is_empty else 0.0
        if rem_pct >= 0.5:
            existing_n1 = next((c for c in cov if c["nivel"] == 1), None)
            if existing_n1:
                existing_n1["porcentaje"] = round(existing_n1["porcentaje"] + rem_pct, 1)
            else:
                cov.append({
                    "nivel": 1,
                    "categoria": AVISO_24H_META[1]["label"],
                    "categoria_corta": AVISO_24H_META[1]["short"],
                    "badge": AVISO_24H_META[1]["badge"],
                    "porcentaje": round(rem_pct, 1),
                })

        total_p = sum(c["porcentaje"] for c in cov)
        if total_p > 0 and cov:
            scale = 100.0 / total_p
            for c in cov:
                c["porcentaje"] = round(c["porcentaje"] * scale, 1)

        max_lvl = max((c["nivel"] for c in cov), default=1)
        parts = [f"{c['categoria']} ({c['porcentaje']:.0f}% del territorio)" for c in cov]
        out[ubigeo] = {
            "aviso_numero": aviso_ref,
            "fecha": fecha,
            "fecha_emision": emision_texto,
            "vigencia_inicio": vig_inicio_str,
            "vigencia_fin": vig_fin_str,
            "vigencia_texto": vigencia_texto,
            "nivel_maximo": max_lvl,
            "categoria_maxima": AVISO_24H_META[max_lvl]["label"],
            "badge": AVISO_24H_META[max_lvl]["badge"],
            "cobertura_territorio": cov,
            "texto_resumen": " · ".join(parts) if parts else "Nivel 1 · Sin peligro (100% del territorio)",
        }
    return out, mapa_aviso_24h


def parse_precip_bound(val: Any, is_max: bool = False) -> tuple[float | None, bool]:
    """Parsea ppmin/ppmax del WFS Nowcasting. En Nivel 3, ppmax >= 900 (ej. 999) indica límite abierto (> ppmin)."""
    if val is None or val == "":
        return None, False
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None, False
    if num < 0:
        return None, False
    if is_max and num >= 900.0:
        return None, True
    return round(num, 1), False


def _extract_nowcast_report_lambayeque(forecast_obj: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Extrae niveles y rangos de precipitación por ubigeo desde `affectedZones` como respaldo si falla WFS."""
    by_ubigeo: dict[str, dict[str, Any]] = {}
    for dep in forecast_obj.get("affectedZones") or []:
        if str(dep.get("id") or "").strip() != "14" and str(dep.get("name") or "").strip().upper() != "LAMBAYEQUE":
            continue
        for prov in dep.get("provinces") or []:
            for dist in prov.get("districts") or []:
                ub = str(dist.get("id") or "").strip()
                lvl_obj = dist.get("level") or {}
                lvl = parse_nivel_int(lvl_obj.get("code") if isinstance(lvl_obj, dict) else lvl_obj)
                if not ub or lvl < 1:
                    continue
                lvl_clamped = min(3, lvl)
                pmin, _ = parse_precip_bound(dist.get("minimumPrecipitation"), is_max=False)
                pmax, unbounded = parse_precip_bound(dist.get("maximumPrecipitation"), is_max=True)
                cur = by_ubigeo.setdefault(
                    ub,
                    {"nivel": 0, "pp_min": None, "pp_max": None, "unbounded": False, "by_lvl": {}},
                )
                cur["nivel"] = max(cur["nivel"], lvl_clamped)
                lst = cur["by_lvl"].setdefault(lvl_clamped, {"pp_min": None, "pp_max": None, "unbounded": False})
                if pmin is not None:
                    lst["pp_min"] = pmin if lst["pp_min"] is None else min(lst["pp_min"], pmin)
                    cur["pp_min"] = pmin if cur["pp_min"] is None else min(cur["pp_min"], pmin)
                if unbounded:
                    lst["unbounded"] = True
                    cur["unbounded"] = True
                elif pmax is not None:
                    lst["pp_max"] = pmax if lst["pp_max"] is None else max(lst["pp_max"], pmax)
                    cur["pp_max"] = pmax if cur["pp_max"] is None else max(cur["pp_max"], pmax)
    return by_ubigeo


def discover_latest_nowcast_from_idesep() -> tuple[dict[str, str], str, str, dict[str, dict[str, str]]] | None:
    """
    Descubre directamente en IDESEP WFS (`g_nowcasting:view_nowcasting`) la corrida GOES-19
    más reciente probando bloques de 10 min hacia atrás sin depender de `servicios.senamhi.gob.pe`.
    """
    now_pe = dt.datetime.now(PERU_TZ).replace(tzinfo=None, second=0, microsecond=0)
    base_min = (now_pe.minute // 10) * 10
    base_dt = now_pe.replace(minute=base_min)

    for step in range(0, 12):  # Hasta 2 horas atrás en pasos de 10 min
        em_dt = base_dt - dt.timedelta(minutes=10 * step)
        v1_dt = em_dt + dt.timedelta(hours=1)
        v2_dt = em_dt + dt.timedelta(hours=2)
        em_code = em_dt.strftime("%Y%m%d-%H%M")
        fich_actual = f"nowcasting_{em_code}_analysis_{em_code}_web"
        fich_1h = f"nowcasting_{em_code}_forecast_{v1_dt.strftime('%Y%m%d-%H%M')}_web"
        fich_2h = f"nowcasting_{em_code}_forecast_{v2_dt.strftime('%Y%m%d-%H%M')}_web"
        probe_u = (
            f"{IDESEP_BASE}/g_nowcasting/ows?"
            "service=WFS&version=1.0.0&request=GetFeature&typeName=g_nowcasting:view_nowcasting"
            "&outputFormat=application/json&propertyName=fichero&maxFeatures=1"
            f"&viewparams=fichero:{urllib.parse.quote(fich_1h)}"
        )
        try:
            gj = http_get_json(probe_u, timeout=10, retries=1)
            if gj.get("features"):
                start_hhmm = em_dt.strftime("%H:%M")
                end1 = v1_dt.strftime("%H:%M")
                end2 = v2_dt.strftime("%H:%M")
                emission_label = em_dt.strftime("%d/%m/%Y %H:%M")
                run_short = f"{em_dt.strftime('%d/%m')} · {start_hhmm} h"
                valid_labels = {
                    "1h": {"end_hhmm": end1, "vigencia_texto": f"Vigente: {start_hhmm} → {end1} h"},
                    "2h": {"end_hhmm": end2, "vigencia_texto": f"Vigente: {start_hhmm} → {end2} h"},
                }
                print(f"  -> Descubrimiento directo IDESEP OK: corrida {emission_label} | actual={fich_actual} | 1h={fich_1h}")
                return {"actual": fich_actual, "1h": fich_1h, "2h": fich_2h}, emission_label, run_short, valid_labels
        except Exception:
            continue
    return None


def fetch_nowcasting_1h_2h(
    dist_geoms: dict[str, dict[str, Any]],
) -> tuple[dict[str, dict[str, Any]], dict[str, Any] | None] | None:
    """[2/4] Tiempo actual (`analysis`) + Nowcasting 1h y 2h (IDESEP WFS / servicios)."""
    print("[2/4] Consultando Tiempo actual + Nowcasting 1h y 2h (IDESEP WFS / servicios)...")
    files_by_key: dict[str, str] = {}
    fallback_by_key: dict[str, dict[str, dict[str, Any]]] = {}
    emission_label = ""
    run_short = ""
    valid_labels: dict[str, dict[str, str]] = {}

    try:
        rep = (http_get_json(f"{SERVICIOS_BASE}/risks/nowcasting/report", timeout=5, retries=1).get("data") or {})
        em_raw = str(rep.get("emissionDate") or "").replace(" horas", "").strip()
        emission_label = em_raw
        if len(em_raw) >= 16:
            run_short = f"{em_raw[0:5]} · {em_raw[11:16]} h"
            start_hhmm = em_raw[11:16]
        else:
            start_hhmm = ""

        cur_cond = rep.get("currentConditions") or {}
        if cur_cond.get("file"):
            files_by_key["actual"] = str(cur_cond["file"])

        for h_key, field in (("1h", "oneHourForecast"), ("2h", "twoHourForecast")):
            obj = rep.get(field) or {}
            if obj.get("file"):
                files_by_key[h_key] = str(obj["file"])
            fallback_by_key[h_key] = _extract_nowcast_report_lambayeque(obj)
            vd = str(obj.get("validDate") or "").replace(" horas", "").strip()
            end_hhmm = vd[11:16] if len(vd) >= 16 else vd
            valid_labels[h_key] = {
                "end_hhmm": end_hhmm,
                "vigencia_texto": (
                    f"Vigente: {start_hhmm} → {end_hhmm} h"
                    if start_hhmm and end_hhmm
                    else f"Válido hasta {end_hhmm} h"
                ),
            }
        if not files_by_key.get("actual") and files_by_key.get("1h"):
            parts = files_by_key["1h"].split("_forecast_")
            if len(parts) == 2 and parts[0].startswith("nowcasting_"):
                em_code_fb = parts[0].replace("nowcasting_", "", 1)
                files_by_key["actual"] = f"nowcasting_{em_code_fb}_analysis_{em_code_fb}_web"
        print(
            f"  -> Corrida {emission_label} | actual={files_by_key.get('actual')} "
            f"| 1h={files_by_key.get('1h')} | 2h={files_by_key.get('2h')}"
        )
    except Exception as exc:
        print(f"  [WARN] servicios.senamhi.gob.pe no respondió ({exc}); descubriendo corrida directa en IDESEP...", file=sys.stderr)
        discovered = discover_latest_nowcast_from_idesep()
        if not discovered:
            print("  [WARN] No se encontró corrida GOES-19 vigente en IDESEP.", file=sys.stderr)
            return None
        files_by_key, emission_label, run_short, valid_labels = discovered

    results: dict[str, dict[str, Any]] = {ub: {} for ub in dist_geoms}
    if not files_by_key:
        for ub in results:
            for h_key in ("1h", "2h"):
                results[ub][h_key] = {
                    "aviso_numero": "Corrida GOES-19",
                    "fuente": NOWCAST_SOURCE_LABEL,
                    "corrida_peru": emission_label,
                    "validez_peru": "",
                    "vigencia_texto": "Sin corrida satelital vigente",
                    "nivel_maximo": 0,
                    "categoria": NOWCAST_META[0]["label"],
                    "badge": "blanco",
                    "porcentaje_territorio": 0.0,
                    "pp_min_mm": None,
                    "pp_max_mm": None,
                    "cobertura_territorio": [],
                    "texto_resumen": "Sin lluvias intensas previstas en el distrito",
                }
        return results, None

    for h_key in ("1h", "2h"):
        fich = files_by_key.get(h_key, "")
        vmeta = valid_labels.get(h_key, {"end_hhmm": "", "vigencia_texto": ""})
        val_disp = vmeta["end_hhmm"]
        vig_txt = vmeta["vigencia_texto"]

        wfs_ok = False
        feats = []
        if fich:
            u = (
                f"{IDESEP_BASE}/g_nowcasting/ows?"
                "service=WFS&version=1.0.0&request=GetFeature&typeName=g_nowcasting:view_nowcasting"
                "&outputFormat=application/json&srsName=EPSG:4326&bbox=-80.7,-7.3,-79.0,-5.4,EPSG:4326"
                f"&viewparams=fichero:{urllib.parse.quote(fich)}"
            )
            try:
                gj = http_get_json(u, timeout=30)
                feats = gj.get("features", [])
                wfs_ok = True
            except Exception as exc:
                print(
                    f"  [WARN] WFS Nowcasting {h_key} falló ({exc}); usando respaldo affectedZones del reporte",
                    file=sys.stderr,
                )

        if wfs_ok:
            print(f"  Nowcasting {h_key} ({vig_txt}): {len(feats)} polígonos en bbox Lambayeque")
            by_lvl: dict[int, list[dict[str, Any]]] = {}
            for f in feats:
                props = f.get("properties") or {}
                lvl = min(3, parse_nivel_int(props.get("nivel")))
                if lvl <= 0 or not f.get("geometry"):
                    continue
                try:
                    g_utm = to_utm17s(shape(f["geometry"]).buffer(0))
                    pmin, _ = parse_precip_bound(props.get("ppmin"), is_max=False)
                    pmax, unbounded = parse_precip_bound(props.get("ppmax"), is_max=True)
                    by_lvl.setdefault(lvl, []).append({
                        "geom": g_utm,
                        "pp_min": pmin,
                        "pp_max": pmax,
                        "unbounded": unbounded,
                    })
                except Exception:
                    continue

            lvl_geoms_utm = {
                lvl: unary_union([item["geom"] for item in items]).buffer(0)
                for lvl, items in by_lvl.items()
            }

            for ubigeo, info in dist_geoms.items():
                dgeom = info["geom"]
                darea = info["area_m2"]
                remaining = dgeom
                cov = []
                unbounded_by_lvl: dict[int, bool] = {}
                for lvl in (3, 2, 1):
                    if lvl not in lvl_geoms_utm or remaining.is_empty:
                        continue
                    inter = remaining.intersection(lvl_geoms_utm[lvl])
                    if not inter.is_empty:
                        pct = (inter.area / darea) * 100.0
                        if pct >= 0.5:
                            lvl_mins: list[float] = []
                            lvl_maxs: list[float] = []
                            lvl_unbounded = False
                            for item in by_lvl.get(lvl, []):
                                if item["geom"].intersects(inter):
                                    if item["pp_min"] is not None:
                                        lvl_mins.append(item["pp_min"])
                                    if item["unbounded"]:
                                        lvl_unbounded = True
                                    elif item["pp_max"] is not None:
                                        lvl_maxs.append(item["pp_max"])
                            unbounded_by_lvl[lvl] = lvl_unbounded
                            cov.append({
                                "nivel": lvl,
                                "categoria": NOWCAST_META[lvl]["label"],
                                "badge": NOWCAST_META[lvl]["badge"],
                                "porcentaje": round(pct, 1),
                                "pp_min_mm": min(lvl_mins) if lvl_mins else None,
                                "pp_max_mm": None if lvl_unbounded else (max(lvl_maxs) if lvl_maxs else None),
                            })
                            remaining = remaining.difference(inter)

                if cov:
                    max_lvl = max(c["nivel"] for c in cov)
                    cov_tot = round(min(100.0, sum(c["porcentaje"] for c in cov)), 1)
                    top_cov = next((c for c in cov if c["nivel"] == max_lvl), cov[0])
                    if unbounded_by_lvl.get(max_lvl):
                        pp_min_mm = top_cov.get("pp_min_mm")
                        pp_max_mm = None
                    else:
                        mins = [c["pp_min_mm"] for c in cov if c.get("pp_min_mm") is not None]
                        maxs = [c["pp_max_mm"] for c in cov if c.get("pp_max_mm") is not None]
                        pp_min_mm = min(mins) if mins else None
                        pp_max_mm = max(maxs) if maxs else None
                    parts = [f"{c['categoria']} ({c['porcentaje']:.0f}% del territorio)" for c in cov]
                    texto = " · ".join(parts)
                else:
                    max_lvl = 0
                    cov_tot = 0.0
                    pp_min_mm = None
                    pp_max_mm = None
                    texto = "Sin lluvias intensas previstas en el distrito"

                results[ubigeo][h_key] = {
                    "aviso_numero": f"Corrida {run_short}" if run_short else "Corrida GOES-19",
                    "fuente": NOWCAST_SOURCE_LABEL,
                    "corrida_peru": emission_label,
                    "validez_peru": val_disp,
                    "vigencia_texto": vig_txt,
                    "nivel_maximo": max_lvl,
                    "categoria": NOWCAST_META[max_lvl]["label"],
                    "badge": NOWCAST_META[max_lvl]["badge"],
                    "porcentaje_territorio": cov_tot,
                    "pp_min_mm": pp_min_mm,
                    "pp_max_mm": pp_max_mm,
                    "cobertura_territorio": cov,
                    "texto_resumen": texto,
                }
        else:
            # Respaldo determinístico desde `affectedZones` de servicios.senamhi.gob.pe
            fb_map = fallback_by_key.get(h_key, {})
            print(f"  Nowcasting {h_key} respaldo JSON ({vig_txt}): {len(fb_map)} distritos afectados en Lambayeque")
            for ubigeo in dist_geoms:
                fb_info = fb_map.get(ubigeo)
                max_lvl = fb_info["nivel"] if fb_info else 0
                if max_lvl > 0 and fb_info:
                    top_st = (fb_info.get("by_lvl") or {}).get(max_lvl) or {}
                    if top_st.get("unbounded"):
                        pp_min_mm = top_st.get("pp_min")
                        pp_max_mm = None
                    else:
                        pp_min_mm = fb_info.get("pp_min")
                        pp_max_mm = fb_info.get("pp_max")
                    cov = [{
                        "nivel": max_lvl,
                        "categoria": NOWCAST_META[max_lvl]["label"],
                        "badge": NOWCAST_META[max_lvl]["badge"],
                        "porcentaje": 100.0,
                        "pp_min_mm": pp_min_mm,
                        "pp_max_mm": pp_max_mm,
                    }]
                    texto = NOWCAST_META[max_lvl]["label"]
                    cov_tot = 100.0
                else:
                    cov = []
                    pp_min_mm = None
                    pp_max_mm = None
                    texto = "Sin lluvias intensas previstas en el distrito"
                    cov_tot = 0.0

                results[ubigeo][h_key] = {
                    "aviso_numero": f"Corrida {run_short}" if run_short else "Corrida GOES-19",
                    "fuente": NOWCAST_SOURCE_LABEL,
                    "corrida_peru": emission_label,
                    "validez_peru": val_disp,
                    "vigencia_texto": vig_txt,
                    "nivel_maximo": max_lvl,
                    "categoria": NOWCAST_META[max_lvl]["label"],
                    "badge": NOWCAST_META[max_lvl]["badge"],
                    "porcentaje_territorio": cov_tot,
                    "pp_min_mm": pp_min_mm,
                    "pp_max_mm": pp_max_mm,
                    "cobertura_territorio": cov,
                    "texto_resumen": texto,
                }

    # Mapa estático SVG de lluvia satelital en tiempo actual (`analysis`)
    mapa_lluvia_actual: dict[str, Any] | None = None
    fich_actual = files_by_key.get("actual", "")
    if fich_actual:
        u_act = (
            f"{IDESEP_BASE}/g_nowcasting/ows?"
            "service=WFS&version=1.0.0&request=GetFeature&typeName=g_nowcasting:view_nowcasting"
            "&outputFormat=application/json&srsName=EPSG:4326&bbox=-80.85,-7.30,-78.90,-5.35,EPSG:4326"
            f"&viewparams=fichero:{urllib.parse.quote(fich_actual)}"
        )
        try:
            gj_act = http_get_json(u_act, timeout=30)
            feats_act = gj_act.get("features", [])
            act_by_lvl_wgs84: dict[int, list[Any]] = {}
            for f in feats_act:
                props = f.get("properties") or {}
                lvl = parse_nivel_int(props.get("nivel"))
                if lvl < 1 or lvl > 3 or not f.get("geometry"):
                    continue
                try:
                    act_by_lvl_wgs84.setdefault(lvl, []).append(shape(f["geometry"]).buffer(0))
                except Exception:
                    continue

            zonas_actual: dict[str, str] = {}
            dept_union_utm = unary_union([info["geom"] for info in dist_geoms.values()]).buffer(0)
            nivel_max_region = 0

            for lvl in (1, 2, 3):
                if lvl not in act_by_lvl_wgs84:
                    continue
                u_wgs84 = unary_union(act_by_lvl_wgs84[lvl]).buffer(0)
                path_d = geom_to_svg_path(u_wgs84, simplify_tol=0.003)
                if path_d:
                    zonas_actual[str(lvl)] = path_d
                u_utm = to_utm17s(u_wgs84)
                inter = dept_union_utm.intersection(u_utm)
                if not inter.is_empty and inter.area >= 1e4:
                    nivel_max_region = max(nivel_max_region, lvl)

            fecha_ddmm = emission_label[0:5] if len(emission_label) >= 5 else ""
            hora_peru = emission_label[11:16] if len(emission_label) >= 16 else ""
            mapa_lluvia_actual = {
                "viewBox": f"0 0 {int(MAP_VIEW_W)} {int(MAP_VIEW_H)}",
                "fuente": NOWCAST_SOURCE_LABEL,
                "fichero": fich_actual,
                "fecha_hora_peru": emission_label,
                "fecha_ddmm": fecha_ddmm,
                "hora_peru": hora_peru,
                "tiene_lluvia_region": nivel_max_region >= 1,
                "nivel_maximo_region": nivel_max_region,
                "zonas": zonas_actual,
            }
            print(
                f"  -> Mapa SVG Lluvia actual GOES-19 ({emission_label}): "
                f"niveles viewport={sorted(zonas_actual.keys())} | nivel_max_region={nivel_max_region}"
            )
        except Exception as exc:
            print(f"  [WARN] Falló WFS Tiempo actual GOES-19 ({exc})", file=sys.stderr)

    return results, mapa_lluvia_actual


def fetch_quebradas(dist_geoms: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]] | None:
    """[3/4] Activación de Quebradas (servicios.senamhi.gob.pe + WFS g_acti_quebrada)."""
    print("[3/4] Consultando API + WFS Activación de Quebradas...")
    now_pe = dt.datetime.now(PERU_TZ).replace(tzinfo=None)
    aviso_num = None
    aviso_year = str(now_pe.year)
    vfrom_dt = None
    vto_dt = None
    q_date = ""
    api_has_warning: bool | None = None

    try:
        qcur = (http_get_json(f"{SERVICIOS_BASE}/hydrology/ravines/current", timeout=5, retries=1).get("data") or {})
        if "hasWarning" in qcur:
            api_has_warning = bool(qcur.get("hasWarning"))
        aviso_num = qcur.get("number")
        aviso_year = str(qcur.get("year") or aviso_year)
        q_date = str(qcur.get("date") or "")
        vfrom_dt = parse_iso_local(qcur.get("validFrom"))
        vto_dt = parse_iso_local(qcur.get("validTo"))
    except Exception as exc:
        print(f"  [WARN] Metadatos Quebradas (servicios no accesible): {exc}", file=sys.stderr)

    try:
        cql = urllib.parse.quote("nombdep='LAMBAYEQUE'")
        u = (
            f"{IDESEP_BASE}/g_acti_quebrada/ows?"
            "service=WFS&version=1.0.0&request=GetFeature&typeName=g_acti_quebrada:view_av_activ_qdra"
            f"&outputFormat=application/json&srsName=EPSG:4326&CQL_FILTER={cql}"
        )
        gj = http_get_json(u, timeout=30)
    except Exception as exc:
        print(f"  [WARN] Falló WFS Quebradas: {exc}", file=sys.stderr)
        return None

    feats = gj.get("features", [])
    fecha = q_date
    wfs_fecha = ""
    by_lvl: dict[int, list[Any]] = {}
    for f in feats:
        props = f.get("properties") or {}
        if not wfs_fecha and props.get("fecha"):
            wfs_fecha = str(props["fecha"]).replace("Z", "")
        lvl = parse_quebrada_nivel(props)
        if lvl < 2 or not f.get("geometry"):
            continue
        try:
            by_lvl.setdefault(lvl, []).append(shape(f["geometry"]).buffer(0))
        except Exception:
            continue

    if not fecha and wfs_fecha:
        fecha = wfs_fecha

    # Si ravines/current indica sin aviso Y la fecha WFS es antigua (> 1 día atrás), evitar falsos positivos caducos
    if api_has_warning is False and wfs_fecha:
        try:
            wfs_date_obj = dt.date.fromisoformat(wfs_fecha[:10])
            if (now_pe.date() - wfs_date_obj).days > 1:
                print(f"  -> WFS Quebradas tiene fecha caduca ({wfs_fecha}) y API indica hasWarning=False; limpiando.")
                by_lvl = {}
        except ValueError:
            pass

    aviso_ref = f"Aviso N° {aviso_num}-{aviso_year}" if aviso_num else f"Aviso {fecha or now_pe.strftime('%Y-%m-%d')}"
    if vfrom_dt and vto_dt:
        vigencia_texto = f"Vigente: {fmt_dt_es(vfrom_dt)} → {fmt_dt_es(vto_dt)} (24 h)"
    else:
        vigencia_texto = f"Emisión diaria SENAMHI ({fecha or now_pe.strftime('%Y-%m-%d')})"
    lvl_summary = {k: len(v) for k, v in sorted(by_lvl.items())}
    print(f"  -> {aviso_ref} | {vigencia_texto} ({len(feats)} polígonos WFS, por nivel: {lvl_summary})")

    lvl_geoms_utm = {lvl: to_utm17s(unary_union(geoms)) for lvl, geoms in by_lvl.items()}

    out: dict[str, dict[str, Any]] = {}
    for ubigeo, info in dist_geoms.items():
        dgeom = info["geom"]
        darea = info["area_m2"]
        remaining = dgeom
        cov = []
        for lvl in (4, 3, 2):
            if lvl not in lvl_geoms_utm or remaining.is_empty:
                continue
            inter = remaining.intersection(lvl_geoms_utm[lvl])
            if not inter.is_empty:
                pct = (inter.area / darea) * 100.0
                if pct >= 0.1:
                    cov.append({
                        "nivel": lvl,
                        "categoria": QUEBRADA_META[lvl]["label"],
                        "badge": QUEBRADA_META[lvl]["badge"],
                        "porcentaje": round(pct, 1),
                    })
                    remaining = remaining.difference(inter)

        if cov:
            max_lvl = max(c["nivel"] for c in cov)
            parts = [f"{c['categoria']} ({c['porcentaje']:.1f}% del distrito)" for c in cov]
            texto = " · ".join(parts)
        else:
            max_lvl = 0
            texto = "Sin aviso de activación de quebradas"

        out[ubigeo] = {
            "aviso_numero": aviso_ref,
            "fecha": fecha,
            "vigencia_inicio": fmt_dt_es(vfrom_dt) if vfrom_dt else "",
            "vigencia_fin": fmt_dt_es(vto_dt) if vto_dt else "",
            "vigencia_texto": vigencia_texto,
            "nivel_maximo": max_lvl,
            "categoria": QUEBRADA_META[max_lvl]["label"],
            "badge": QUEBRADA_META[max_lvl]["badge"],
            "cobertura_territorio": cov,
            "texto_resumen": texto,
        }
    return out


def refresh_active_stations(
    distritos: list[dict[str, Any]],
    api_key: str,
    refresh_monthly: bool,
) -> int:
    """
    [4/4] Refresca en vivo estaciones de referencia de Lambayeque:
    - Corrida normal (cada 30 min): las 6 estaciones automáticas (`subTypeId == "A"`),
      sin depender de `/stations/reporting` (que omitía 105138 La Estancia y 106142 El Cholocal).
    - Corrida completa (cada >= 6 h o REFRESH_MONTHLY=1): las 14 estaciones + acumulado mensual.
    """
    print("[4/4] Consultando estaciones de Lambayeque (API Interoperabilidad)...")
    ref_stations: dict[str, str] = {}
    for d in distritos:
        est = d.get("estacion_referencia") or {}
        sid = str(est.get("stationId", "")).strip()
        sub = str(est.get("subTypeId", "A")).strip() or "A"
        if sid:
            ref_stations[sid] = sub

    if refresh_monthly:
        target_sids = sorted(ref_stations.keys())
        print(f"  Modo refresco completo (>= 6 h): consultando las {len(target_sids)} estaciones de referencia + mensual")
    else:
        target_sids = sorted(sid for sid, sub in ref_stations.items() if sub == "A")
        print(f"  Modo corrida normal: consultando las {len(target_sids)} estaciones automáticas -> {target_sids}")

    now_pe = dt.datetime.now(PERU_TZ)
    cur_year = now_pe.year
    cur_ym = now_pe.strftime("%Y%m")
    cur_month_idx = now_pe.month - 1
    year_key = f"precipitacion_{cur_year}_mm"
    station_updates: dict[str, dict[str, Any]] = {}

    for sid in target_sids:
        sub = ref_stations[sid]
        rain_col = "N_LLUVIA" if sub == "A" else "PRECIPITACION"
        time.sleep(0.35)
        ts_json = interop_get_json(f"/stations/{urllib.parse.quote(sid)}/time-series", api_key)
        readings = ((ts_json or {}).get("data") or {}).get("readings") or []

        valid_pts: list[dict[str, Any]] = []
        for r in readings:
            raw_v = None
            for v in r.get("values") or []:
                if v.get("column") == rain_col:
                    raw_v = v.get("value")
                    break
            val = parse_rain_val(raw_v)
            if val is not None:
                d_str = str(r.get("date") or "").strip()
                t_str = str(r.get("time") or "").strip()
                rdt = parse_peru_reading_dt(d_str, t_str)
                valid_pts.append({"date": d_str, "time": t_str, "dt": rdt, "val": val})

        if not valid_pts:
            continue

        if sub == "A":
            # Ventana pluviométrica oficial SENAMHI/OMM en curso: 7:00 am a 7:00 am del día siguiente
            # - Desde 07:00 am hoy: hoy 07:00 -> mañana 07:00 (captura lluvia en tiempo real durante el día)
            # - Antes de 07:00 am (madrugada): ayer 07:00 -> hoy 07:00 (sigue acumulando hasta las 7:00 am)
            today_7am = now_pe.replace(hour=7, minute=0, second=0, microsecond=0)
            window_start = today_7am if now_pe >= today_7am else (today_7am - dt.timedelta(days=1))
            window_end = window_start + dt.timedelta(hours=24)
            start_ddmm = window_start.strftime("%d/%m")
            end_ddmm = window_end.strftime("%d/%m")
            dated_pts = [x for x in valid_pts if x["dt"] is not None]
            dated_pts.sort(key=lambda x: x["dt"])
            in_24h = [x for x in dated_pts if window_start < x["dt"] <= window_end]
            if in_24h:
                pp_24h = round(sum(x["val"] for x in in_24h), 1)
                last_ts = f"{in_24h[-1]['date']} {in_24h[-1]['time']}".strip()
                detalle_24h = f"7:00 am – 7:00 am ({start_ddmm} → {end_ddmm} · {len(in_24h)}/24 lecturas)"
            else:
                latest_pt = dated_pts[-1] if dated_pts else valid_pts[-1]
                pp_24h = 0.0
                last_ts = f"{latest_pt['date']} {latest_pt['time']}".strip()
                detalle_24h = f"Sin lecturas aún en ventana 7:00 am – 7:00 am ({start_ddmm} → {end_ddmm}; último corte {last_ts})"
        else:
            last_pt = valid_pts[-1]
            pp_24h = round(last_pt["val"], 1)
            last_ts = last_pt["date"]
            detalle_24h = f"Acumulado diario 24 h (último registro {last_ts})"

        monthly_sum: float | None = None
        if refresh_monthly:
            time.sleep(0.35)
            m_json = interop_get_json(
                f"/stations/{urllib.parse.quote(sid)}/readings?period={cur_ym}",
                api_key,
            )
            m_rows = ((m_json or {}).get("data") or {}).get("readings") or []
            msum = 0.0
            valid_cnt = 0
            for r in m_rows:
                raw_v = None
                for v in r.get("values") or []:
                    if v.get("column") == rain_col:
                        raw_v = v.get("value")
                        break
                val = parse_rain_val(raw_v)
                if val is not None:
                    msum += val
                    valid_cnt += 1
            if valid_cnt > 0:
                monthly_sum = round(msum, 1)

        station_updates[sid] = {
            "pp24h": pp_24h,
            "last_ts": last_ts,
            "detalle_24h": detalle_24h,
            "monthly_sum": monthly_sum,
        }

    for d in distritos:
        est = d.get("estacion_referencia") or {}
        sid = str(est.get("stationId", "")).strip()
        if sid in station_updates:
            upd = station_updates[sid]
            est["precipitacion_24h_mm"] = upd["pp24h"]
            est["ultima_actualizacion"] = upd["last_ts"]
            est["detalle_24h"] = upd["detalle_24h"]
            if upd["monthly_sum"] is not None:
                mensual = est.setdefault("mensual", {})
                # Preserva precipitacion_2026_mm intacto y crea precipitacion_2027_mm (etc.) al cambiar de año
                arr = mensual.get(year_key)
                if not isinstance(arr, list) or len(arr) < 12:
                    arr = [None] * 12
                    mensual[year_key] = arr
                arr[cur_month_idx] = upd["monthly_sum"]
                mensual["anio"] = cur_year

    return len(station_updates)


def fetch_latest_supabase_snapshot(supabase_url: str, service_key: str) -> dict[str, Any] | None:
    url = f"{supabase_url.rstrip('/')}/rest/v1/senamhi_snapshots?id=eq.lambayeque_latest&select=payload"
    req = urllib.request.Request(
        url,
        headers={
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            rows = json.loads(resp.read().decode("utf-8"))
            if isinstance(rows, list) and rows and isinstance(rows[0].get("payload"), dict):
                return rows[0]["payload"]
    except Exception as exc:
        print(f"[Supabase] No se pudo leer snapshot previo (se usará base local): {exc}")
    return None


def upsert_supabase_snapshot(
    supabase_url: str,
    service_key: str,
    payload: dict[str, Any],
    calls_used: int,
    status_label: str,
    stations_refreshed: bool = False,
    nowcast_refreshed: bool = False,
    advisories_refreshed: bool = False,
) -> None:
    url = f"{supabase_url.rstrip('/')}/rest/v1/senamhi_snapshots?on_conflict=id"
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    row_obj: dict[str, Any] = {
        "id": "lambayeque_latest",
        "actualizado_en": payload["actualizado_en"],
        "payload": payload,
        "api_calls_used": calls_used,
        "source_status": status_label,
        "updated_at": now_iso,
    }
    if stations_refreshed:
        row_obj["stations_refreshed_at"] = now_iso
        row_obj["stations_lock_until"] = None
    if nowcast_refreshed:
        row_obj["nowcast_refreshed_at"] = now_iso
        row_obj["nowcast_lock_until"] = None
    if advisories_refreshed:
        row_obj["advisories_refreshed_at"] = now_iso
        row_obj["advisories_lock_until"] = None

    body = json.dumps(row_obj, ensure_ascii=False).encode("utf-8")

    last_exc: Exception | None = None
    for attempt in (1, 2, 3):
        req = urllib.request.Request(
            url,
            data=body,
            headers={
                "apikey": service_key,
                "Authorization": f"Bearer {service_key}",
                "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates,return=minimal",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                print(f"[Supabase] UPSERT senamhi_snapshots -> HTTP {resp.status}")
                return
        except Exception as exc:
            last_exc = exc
            print(f"[Supabase] Intento {attempt} de UPSERT falló: {exc}", file=sys.stderr)
            if attempt < 3:
                time.sleep(2.0 * attempt)
    assert last_exc is not None
    raise last_exc


def cleanup_old_rate_limits(supabase_url: str, service_key: str) -> None:
    url = f"{supabase_url.rstrip('/')}/rest/v1/rpc/cleanup_old_rate_limits"
    req = urllib.request.Request(
        url,
        data=json.dumps({"p_older_than_hours": 24}).encode("utf-8"),
        headers={
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            deleted = resp.read().decode("utf-8").strip()
            print(f"[Supabase] cleanup_old_rate_limits -> {deleted} filas purgadas")
    except Exception as exc:
        print(f"[Supabase] Advertencia en cleanup_old_rate_limits: {exc}", file=sys.stderr)


def should_run_full_refresh(payload: dict[str, Any], now_utc: dt.datetime) -> bool:
    """Determina si corresponde refresco completo (14 estaciones + mensual) sin depender del minuto exacto."""
    if os.environ.get("REFRESH_MONTHLY", "").strip() == "1":
        return True
    last_full = parse_iso_utc(payload.get("ultimo_refresco_completo_utc"))
    if last_full is None:
        return True
    elapsed_hours = (now_utc - last_full).total_seconds() / 3600.0
    return elapsed_hours >= FULL_REFRESH_INTERVAL_HOURS


def main() -> int:
    senamhi_api_key = os.environ.get("SENAMHI_API_KEY", "").strip()
    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    supabase_service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    dry_run = os.environ.get("DRY_RUN", "").strip() == "1"

    if not senamhi_api_key:
        print("[ERROR] Falta SENAMHI_API_KEY.", file=sys.stderr)
        return 1

    if not dry_run and (not supabase_url or not supabase_service_key):
        print("[ERROR] Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY.", file=sys.stderr)
        return 1

    if not BASE_JSON_PATH.exists():
        print(f"[ERROR] No se encontró el archivo base {BASE_JSON_PATH}", file=sys.stderr)
        return 1

    base_payload = json.loads(BASE_JSON_PATH.read_text(encoding="utf-8"))
    previous_payload = (
        fetch_latest_supabase_snapshot(supabase_url, supabase_service_key)
        if not dry_run
        else None
    )
    payload = copy.deepcopy(previous_payload or base_payload)
    distritos = payload.get("distritos", [])
    if len(distritos) != 38:
        payload = copy.deepcopy(base_payload)
        distritos = payload.get("distritos", [])

    apply_station_migrations(distritos)
    payload["total_estaciones_referencia"] = len(
        {str((d.get("estacion_referencia") or {}).get("stationId", "")).strip() for d in distritos} - {""}
    )

    now_utc = dt.datetime.now(dt.timezone.utc)
    refresh_monthly = should_run_full_refresh(payload, now_utc)

    global MAX_API_CALLS_PER_RUN
    if refresh_monthly:
        MAX_API_CALLS_PER_RUN = 32

    dist_geoms = load_district_geometries()

    # 1-3: Avisos y pronósticos reales desde IDESEP WFS (+ metadatos opcionales servicios.senamhi.gob.pe, 0 cuota API)
    prev_a24_sample = ((distritos[0].get("avisos") or {}).get("lluvias_24h")) if distritos else None
    aviso_24h_res = fetch_aviso_24h(dist_geoms, previous_aviso_sample=prev_a24_sample)
    aviso_24h = aviso_24h_res[0] if aviso_24h_res else None
    mapa_aviso_24h = aviso_24h_res[1] if aviso_24h_res else None

    nowcast_res = fetch_nowcasting_1h_2h(dist_geoms)
    nowcasting = nowcast_res[0] if nowcast_res else None
    mapa_lluvia_actual = nowcast_res[1] if nowcast_res else None
    quebradas = fetch_quebradas(dist_geoms)

    warnings_updated = 0
    for d in distritos:
        ub = str(d.get("ubigeo", "")).strip()
        avisos = d.setdefault("avisos", {})
        if aviso_24h and ub in aviso_24h:
            avisos["lluvias_24h"] = aviso_24h[ub]
            warnings_updated += 1
        if nowcasting and ub in nowcasting:
            avisos["nowcasting_1h_2h"] = nowcasting[ub]
        if quebradas and ub in quebradas:
            avisos["activacion_quebradas"] = quebradas[ub]

    if mapa_aviso_24h:
        payload["mapa_aviso_24h"] = mapa_aviso_24h
    if mapa_lluvia_actual:
        payload["mapa_lluvia_actual"] = mapa_lluvia_actual

    # 4: Estaciones activas en vivo (API Interoperabilidad con presupuesto estricto)
    stations_updated = refresh_active_stations(distritos, senamhi_api_key, refresh_monthly=refresh_monthly)

    ok_parts = sum(1 for x in (aviso_24h, nowcasting, quebradas) if x is not None)
    if ok_parts == 0 and stations_updated == 0:
        print(
            "[ERROR] No se logró actualizar ninguna fuente de SENAMHI; abortando sin sobrescribir actualizado_en.",
            file=sys.stderr,
        )
        return 1

    now_peru = dt.datetime.now(PERU_TZ)
    payload["actualizado_en"] = now_peru.strftime("%Y-%m-%d %H:%M:%S")
    if refresh_monthly and stations_updated >= 6:
        payload["ultimo_refresco_completo_utc"] = now_utc.isoformat()

    if len(payload.get("distritos", [])) != 38:
        print("[ERROR] Validación fallida: el payload no tiene 38 distritos.", file=sys.stderr)
        return 1

    status_label = "ok" if ok_parts >= 2 else "partial"
    print(
        f"[RESUMEN] Distritos: 38 | Avisos WFS OK: {ok_parts}/3 (distritos actualizados: {warnings_updated}) | "
        f"Estaciones actualizadas: {stations_updated} (completo={'SÍ' if refresh_monthly else 'NO'}) | "
        f"Llamadas API cuota: {api_calls_count}/{MAX_API_CALLS_PER_RUN} | "
        f"Cuota restante: {last_rate_limit_remaining or 'n/d'}"
    )

    if dry_run:
        sample = next((d for d in distritos if d["distrito"] == "OLMOS"), distritos[0])
        print(
            "[DRY_RUN] Muestra:",
            sample["distrito"],
            "| 24h:", sample["avisos"]["lluvias_24h"]["aviso_numero"], sample["avisos"]["lluvias_24h"]["badge"],
            "| 1h:", sample["avisos"]["nowcasting_1h_2h"]["1h"]["categoria"],
            "| Quebradas:", sample["avisos"]["activacion_quebradas"]["aviso_numero"], sample["avisos"]["activacion_quebradas"]["badge"],
            "| Estación:", sample["estacion_referencia"]["ultima_actualizacion"], f"{sample['estacion_referencia']['precipitacion_24h_mm']}mm",
        )
        return 0

    upsert_supabase_snapshot(
        supabase_url=supabase_url,
        service_key=supabase_service_key,
        payload=payload,
        calls_used=api_calls_count,
        status_label=status_label,
        stations_refreshed=(stations_updated > 0),
        nowcast_refreshed=(nowcasting is not None),
        advisories_refreshed=(aviso_24h is not None or quebradas is not None),
    )
    cleanup_old_rate_limits(supabase_url, supabase_service_key)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
