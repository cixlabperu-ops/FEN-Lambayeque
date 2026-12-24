#!/usr/bin/env python3
"""
Actualizador oficial de datos SENAMHI -> Supabase (`public.senamhi_snapshots`)
Ejecutado cada 30 min en GitHub Actions (48 corridas/día).

Fuentes reales combinadas:
1. Aviso 24h (WFS `g_prono_pp_24h:view_aviso24h` + `servicios.senamhi.gob.pe`)  -> 0 llamadas de cuota API
2. Nowcasting 1h y 2h (WFS `g_nowcasting:view_nowcasting` + `nowcasting/report`) -> 0 llamadas de cuota API
3. Activación de Quebradas (WFS `g_acti_quebrada:view_av_activ_qdra` + `ravines/current`) -> 0 llamadas de cuota API
4. Estaciones en tiempo real (`interoperabilidad.senamhi.gob.pe/api` con apikey):
   - 1 llamada a `/stations/reporting` para detectar estaciones activas de Lambayeque
   - 4-6 llamadas a `/stations/{sid}/time-series` solo para estaciones de referencia activas
   - Cada 6 horas (o con REFRESH_MONTHLY=1) actualiza también el acumulado mensual del mes actual
   -> Consumo típico: ~5-8 llamadas/corrida (~250-380 req/día << límite 1,000/día).

Variables de entorno requeridas (GitHub Secrets):
  - SENAMHI_API_KEY
  - SUPABASE_URL
  - SUPABASE_SERVICE_ROLE_KEY

Opcional:
  - DRY_RUN=1 (no escribe en Supabase)
  - REFRESH_MONTHLY=1 (fuerza actualización del acumulado mensual del mes en curso)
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
from shapely.geometry import shape
from shapely.ops import transform as shapely_transform
from shapely.ops import unary_union

INTEROP_BASE = "https://interoperabilidad.senamhi.gob.pe/api"
SERVICIOS_BASE = "https://servicios.senamhi.gob.pe/api"
IDESEP_BASE = "https://idesep.senamhi.gob.pe/geoserver"

MAX_API_CALLS_PER_RUN = 12  # Corrida normal cada 30 min (~5 req); sube a 32 cada 6 h para refresco completo de 14 estaciones + mensual
REQUEST_TIMEOUT_SEC = 22
PERU_TZ = dt.timezone(dt.timedelta(hours=-5))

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


def http_get_json(url: str, headers: dict[str, str] | None = None, timeout: int = REQUEST_TIMEOUT_SEC) -> Any:
    hdrs = {
        "Accept": "application/json",
        "User-Agent": "FEN-Lambayeque-Sync/2.0",
    }
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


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
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "apikey": api_key,
            "User-Agent": "FEN-Lambayeque-Sync/2.0",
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
        return None
    except Exception as exc:
        print(f"[INTEROP] #{api_calls_count} GET {path} -> Error: {exc}", file=sys.stderr)
        return None


def parse_nivel_int(val: Any) -> int:
    if val is None:
        return 0
    for ch in str(val).strip().upper():
        if ch.isdigit():
            return int(ch)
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


def to_utm17s(geom: Any) -> Any:
    projected = shapely_transform(TO_UTM17S, geom)
    return projected.buffer(0)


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


def fetch_aviso_24h(dist_geoms: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]] | None:
    """[1/4] Aviso 24h desde WFS g_prono_pp_24h:view_aviso24h + metadatos servicios.senamhi.gob.pe."""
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

    try:
        cur = (http_get_json(f"{SERVICIOS_BASE}/risks/rain-advisories/current", timeout=15).get("data") or {})
        dls = (http_get_json(f"{SERVICIOS_BASE}/risks/rain-advisories/downloads", timeout=15).get("data") or [])
        cat = http_get_json(f"{SERVICIOS_BASE}/tiles/avisos/lluvia-24h/catalogo.json", timeout=15)

        if cur.get("isoDate") == fecha or not fecha:
            if not fecha and cur.get("isoDate"):
                fecha = str(cur["isoDate"])
            aviso_num = cur.get("number")
            aviso_year = str(cur.get("year") or aviso_year)
            emitted_dt = parse_iso_local(cur.get("emittedAt"))
        else:
            if len(fecha) == 10:
                ddmmyyyy = f"{fecha[8:10]}/{fecha[5:7]}/{fecha[0:4]}"
                match_dl = next((x for x in dls if x.get("date") == ddmmyyyy), None)
                if match_dl:
                    aviso_num = match_dl.get("number")
            if aviso_num is None and cur.get("number"):
                aviso_num = cur.get("number")
            cat_act = parse_iso_local(cat.get("actualizado"))
            if cat_act and cat_act.strftime("%Y-%m-%d") == fecha:
                emitted_dt = cat_act

        if emitted_dt:
            valid_from_dt = emitted_dt
            valid_to_dt = emitted_dt + dt.timedelta(hours=24)
    except Exception as exc:
        print(f"  [WARN] Metadatos Aviso 24h: {exc}", file=sys.stderr)

    aviso_ref = f"Aviso N° {aviso_num}-{aviso_year}" if aviso_num else f"Aviso {fecha or now_pe.strftime('%Y-%m-%d')}"
    if valid_from_dt and valid_to_dt:
        vigencia_texto = f"Vigente: {fmt_dt_es(valid_from_dt)} → {fmt_dt_es(valid_to_dt)} (24 h)"
        emision_texto = fmt_dt_es(emitted_dt)
    else:
        vigencia_texto = f"Emisión {fecha} · Vigencia 24 h"
        emision_texto = fecha
    print(f"  -> {aviso_ref} | {vigencia_texto} ({len(feats)} polígonos WFS)")

    level_geoms_utm = {lvl: to_utm17s(unary_union(geoms)) for lvl, geoms in by_level.items()}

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
            "vigencia_inicio": fmt_dt_es(valid_from_dt) if valid_from_dt else "",
            "vigencia_fin": fmt_dt_es(valid_to_dt) if valid_to_dt else "",
            "vigencia_texto": vigencia_texto,
            "nivel_maximo": max_lvl,
            "categoria_maxima": AVISO_24H_META[max_lvl]["label"],
            "badge": AVISO_24H_META[max_lvl]["badge"],
            "cobertura_territorio": cov,
            "texto_resumen": " · ".join(parts) if parts else "Nivel 1 · Sin peligro (100% del territorio)",
        }
    return out


def fetch_nowcasting_1h_2h(dist_geoms: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]] | None:
    """[2/4] Nowcasting corto plazo 1h y 2h (servicios.senamhi.gob.pe + WFS g_nowcasting)."""
    print("[2/4] Consultando API reporte + WFS Nowcasting 1h y 2h...")
    files_by_key: dict[str, str] = {}
    emission_label = ""
    run_short = ""
    valid_labels: dict[str, dict[str, str]] = {}

    try:
        rep = (http_get_json(f"{SERVICIOS_BASE}/risks/nowcasting/report", timeout=15).get("data") or {})
        em_raw = str(rep.get("emissionDate") or "").replace(" horas", "").strip()
        emission_label = em_raw
        if len(em_raw) >= 16:
            run_short = f"{em_raw[0:5]} · {em_raw[11:16]} h"
            start_hhmm = em_raw[11:16]
        else:
            start_hhmm = ""

        for h_key, field in (("1h", "oneHourForecast"), ("2h", "twoHourForecast")):
            obj = rep.get(field) or {}
            if obj.get("file"):
                files_by_key[h_key] = str(obj["file"])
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
        print(f"  -> Corrida {emission_label} | 1h={files_by_key.get('1h')} | 2h={files_by_key.get('2h')}")
    except Exception as exc:
        print(f"  [WARN] Reporte Nowcasting falló: {exc}", file=sys.stderr)
        return None

    results: dict[str, dict[str, Any]] = {ub: {} for ub in dist_geoms}
    if not files_by_key:
        for ub in results:
            for h_key in ("1h", "2h"):
                results[ub][h_key] = {
                    "aviso_numero": "Corrida GOES-19",
                    "corrida_peru": emission_label,
                    "validez_peru": "",
                    "vigencia_texto": "Sin corrida satelital vigente",
                    "nivel_maximo": 0,
                    "categoria": NOWCAST_META[0]["label"],
                    "badge": "blanco",
                    "porcentaje_territorio": 0.0,
                    "cobertura_territorio": [],
                    "texto_resumen": "Sin lluvias intensas previstas en el distrito",
                }
        return results

    for h_key in ("1h", "2h"):
        fich = files_by_key.get(h_key, "")
        vmeta = valid_labels.get(h_key, {"end_hhmm": "", "vigencia_texto": ""})
        val_disp = vmeta["end_hhmm"]
        vig_txt = vmeta["vigencia_texto"]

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
            except Exception as exc:
                print(f"  [WARN] WFS Nowcasting {h_key} falló: {exc}", file=sys.stderr)
                return None

        print(f"  Nowcasting {h_key} ({vig_txt}): {len(feats)} polígonos en bbox Lambayeque")
        by_lvl: dict[int, list[Any]] = {}
        for f in feats:
            props = f.get("properties") or {}
            lvl = parse_nivel_int(props.get("nivel"))
            if lvl <= 0 or not f.get("geometry"):
                continue
            try:
                by_lvl.setdefault(lvl, []).append(shape(f["geometry"]).buffer(0))
            except Exception:
                continue

        lvl_geoms_utm = {lvl: to_utm17s(unary_union(geoms)) for lvl, geoms in by_lvl.items()}

        for ubigeo, info in dist_geoms.items():
            dgeom = info["geom"]
            darea = info["area_m2"]
            remaining = dgeom
            cov = []
            for lvl in (3, 2, 1):
                if lvl not in lvl_geoms_utm or remaining.is_empty:
                    continue
                inter = remaining.intersection(lvl_geoms_utm[lvl])
                if not inter.is_empty:
                    pct = (inter.area / darea) * 100.0
                    if pct >= 0.5:
                        cov.append({
                            "nivel": lvl,
                            "categoria": NOWCAST_META[lvl]["label"],
                            "badge": NOWCAST_META[lvl]["badge"],
                            "porcentaje": round(pct, 1),
                        })
                        remaining = remaining.difference(inter)

            if cov:
                max_lvl = max(c["nivel"] for c in cov)
                cov_tot = round(min(100.0, sum(c["porcentaje"] for c in cov)), 1)
                parts = [f"{c['categoria']} ({c['porcentaje']:.0f}% del territorio)" for c in cov]
                texto = " · ".join(parts)
            else:
                max_lvl = 0
                cov_tot = 0.0
                texto = "Sin lluvias intensas previstas en el distrito"

            results[ubigeo][h_key] = {
                "aviso_numero": f"Corrida {run_short}" if run_short else "Corrida GOES-19",
                "corrida_peru": emission_label,
                "validez_peru": val_disp,
                "vigencia_texto": vig_txt,
                "nivel_maximo": max_lvl,
                "categoria": NOWCAST_META[max_lvl]["label"],
                "badge": NOWCAST_META[max_lvl]["badge"],
                "porcentaje_territorio": cov_tot,
                "cobertura_territorio": cov,
                "texto_resumen": texto,
            }

    return results


def fetch_quebradas(dist_geoms: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]] | None:
    """[3/4] Activación de Quebradas (servicios.senamhi.gob.pe + WFS g_acti_quebrada)."""
    print("[3/4] Consultando API + WFS Activación de Quebradas...")
    now_pe = dt.datetime.now(PERU_TZ).replace(tzinfo=None)
    aviso_num = None
    aviso_year = str(now_pe.year)
    vfrom_dt = None
    vto_dt = None
    q_date = ""

    try:
        qcur = (http_get_json(f"{SERVICIOS_BASE}/hydrology/ravines/current", timeout=15).get("data") or {})
        aviso_num = qcur.get("number")
        aviso_year = str(qcur.get("year") or aviso_year)
        q_date = str(qcur.get("date") or "")
        vfrom_dt = parse_iso_local(qcur.get("validFrom"))
        vto_dt = parse_iso_local(qcur.get("validTo"))
    except Exception as exc:
        print(f"  [WARN] Metadatos Quebradas: {exc}", file=sys.stderr)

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
    by_lvl: dict[int, list[Any]] = {}
    for f in feats:
        props = f.get("properties") or {}
        if not fecha and props.get("fecha"):
            fecha = str(props["fecha"]).replace("Z", "")
        lvl = parse_nivel_int(props.get("nivel"))
        if lvl < 2 or not f.get("geometry"):
            continue
        try:
            by_lvl.setdefault(lvl, []).append(shape(f["geometry"]).buffer(0))
        except Exception:
            continue

    aviso_ref = f"Aviso N° {aviso_num}-{aviso_year}" if aviso_num else f"Aviso {fecha or now_pe.strftime('%Y-%m-%d')}"
    if vfrom_dt and vto_dt:
        vigencia_texto = f"Vigente: {fmt_dt_es(vfrom_dt)} → {fmt_dt_es(vto_dt)} (24 h)"
    else:
        vigencia_texto = f"Emisión diaria SENAMHI ({fecha})"
    print(f"  -> {aviso_ref} | {vigencia_texto} ({len(feats)} polígonos WFS en Lambayeque)")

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
    [4/4] Refresca en vivo únicamente las estaciones de referencia de Lambayeque
    que figuran activas en /stations/reporting (~5-8 llamadas por corrida).
    """
    print("[4/4] Consultando estaciones activas de Lambayeque (/stations/reporting + time-series)...")
    ref_stations: dict[str, str] = {}
    for d in distritos:
        est = d.get("estacion_referencia") or {}
        sid = str(est.get("stationId", "")).strip()
        sub = str(est.get("subTypeId", "A")).strip() or "A"
        if sid:
            ref_stations[sid] = sub

    rep_json = interop_get_json("/stations/reporting", api_key)
    rep_ids = {
        str(row.get("stationId", "")).strip()
        for row in (rep_json.get("data") or [])
        if isinstance(row, dict)
    } if isinstance(rep_json, dict) else set()

    # En corrida normal (cada 30 min): solo las activas en /stations/reporting (~4-6 estaciones automáticas).
    # En corrida de refresco cada 6 h (refresh_monthly): todas las 14 estaciones (incluyendo convencionales como Cayaltí, Reque, Tocmoche).
    if refresh_monthly:
        target_sids = sorted(ref_stations.keys())
        print(f"  Modo refresco completo (cada 6 h): consultando las {len(target_sids)} estaciones de referencia + mensual")
    else:
        target_sids = sorted(sid for sid in ref_stations if sid in rep_ids)
        print(f"  Estaciones de referencia reportando ahora: {len(target_sids)} -> {target_sids}")

    now_pe = dt.datetime.now(PERU_TZ)
    cur_ym = now_pe.strftime("%Y%m")
    cur_month_idx = now_pe.month - 1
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
                valid_pts.append({"date": str(r.get("date") or ""), "time": str(r.get("time") or ""), "val": val})

        if not valid_pts:
            continue

        if sub == "A":
            last_24 = valid_pts[-24:]
            pp_24h = round(sum(x["val"] for x in last_24), 1)
            last_ts = f"{last_24[-1]['date']} {last_24[-1]['time']}".strip()
            detalle_24h = f"Últimas 24 h ({len(last_24)}/24 lecturas horarias · corte {last_ts})"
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

    updated_districts = 0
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
                arr = mensual.get("precipitacion_2026_mm")
                if isinstance(arr, list) and len(arr) > cur_month_idx:
                    arr[cur_month_idx] = upd["monthly_sum"]
            updated_districts += 1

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
) -> None:
    url = f"{supabase_url.rstrip('/')}/rest/v1/senamhi_snapshots?on_conflict=id"
    body = json.dumps(
        {
            "id": "lambayeque_latest",
            "actualizado_en": payload["actualizado_en"],
            "payload": payload,
            "api_calls_used": calls_used,
            "source_status": status_label,
            "updated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        },
        ensure_ascii=False,
    ).encode("utf-8")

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
    with urllib.request.urlopen(req, timeout=25) as resp:
        print(f"[Supabase] UPSERT senamhi_snapshots -> HTTP {resp.status}")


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


def main() -> int:
    senamhi_api_key = os.environ.get("SENAMHI_API_KEY", "").strip()
    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    supabase_service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    dry_run = os.environ.get("DRY_RUN", "").strip() == "1"

    # Refresca el acumulado mensual cada 6 horas (00, 06, 12, 18 UTC en el primer bloque :00-:29) o forzado
    now_utc = dt.datetime.now(dt.timezone.utc)
    refresh_monthly = (
        os.environ.get("REFRESH_MONTHLY", "").strip() == "1"
        or (now_utc.hour % 6 == 0 and now_utc.minute < 30)
    )

    global MAX_API_CALLS_PER_RUN
    if refresh_monthly:
        MAX_API_CALLS_PER_RUN = 32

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

    dist_geoms = load_district_geometries()

    # 1-3: Avisos y pronósticos reales desde IDESEP WFS + servicios.senamhi.gob.pe (0 cuota API)
    aviso_24h = fetch_aviso_24h(dist_geoms)
    nowcasting = fetch_nowcasting_1h_2h(dist_geoms)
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

    # 4: Estaciones activas en vivo (API Interoperabilidad con presupuesto estricto)
    stations_updated = refresh_active_stations(distritos, senamhi_api_key, refresh_monthly=refresh_monthly)

    now_peru = dt.datetime.now(PERU_TZ)
    payload["actualizado_en"] = now_peru.strftime("%Y-%m-%d %H:%M:%S")

    if len(payload.get("distritos", [])) != 38:
        print("[ERROR] Validación fallida: el payload no tiene 38 distritos.", file=sys.stderr)
        return 1

    ok_parts = sum(1 for x in (aviso_24h, nowcasting, quebradas) if x is not None)
    status_label = "ok" if ok_parts >= 2 else "partial"
    print(
        f"[RESUMEN] Distritos: 38 | Avisos WFS OK: {ok_parts}/3 (distritos actualizados: {warnings_updated}) | "
        f"Estaciones activas actualizadas: {stations_updated} (mensual={'SÍ' if refresh_monthly else 'NO'}) | "
        f"Llamadas API cuota: {api_calls_count}/{MAX_API_CALLS_PER_RUN} | "
        f"Cuota restante: {last_rate_limit_remaining or 'n/d'}"
    )

    if dry_run:
        sample = distritos[0]
        print("[DRY_RUN] Muestra:", sample["distrito"], "| 24h:", sample["avisos"]["lluvias_24h"]["aviso_numero"], sample["avisos"]["lluvias_24h"]["badge"], "| Quebradas:", sample["avisos"]["activacion_quebradas"]["aviso_numero"], sample["avisos"]["activacion_quebradas"]["badge"])
        return 0

    upsert_supabase_snapshot(
        supabase_url=supabase_url,
        service_key=supabase_service_key,
        payload=payload,
        calls_used=api_calls_count,
        status_label=status_label,
    )
    cleanup_old_rate_limits(supabase_url, supabase_service_key)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
