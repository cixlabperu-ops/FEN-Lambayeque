#!/usr/bin/env python3
"""
Actualizador programado de datos SENAMHI -> Supabase (`public.senamhi_snapshots`)
Diseñado para ejecutarse cada 30 min en GitHub Actions (48 corridas/día)
con presupuesto estricto de cuota (5 a 8 llamadas agrupadas por corrida <= 384/1,000 req/día).

Variables de entorno requeridas (GitHub Secrets):
  - SENAMHI_API_KEY
  - SUPABASE_URL
  - SUPABASE_SERVICE_ROLE_KEY

Opcional:
  - DRY_RUN=1 (no escribe en Supabase; imprime resumen y consumo de cuota)
"""

from __future__ import annotations

import copy
import datetime as dt
import json
import os
import sys
import unicodedata
from pathlib import Path
from typing import Any
from urllib import error, request

INTEROP_BASE = "https://interoperabilidad.senamhi.gob.pe/api"
MAX_API_CALLS_PER_RUN = 10  # Tope duro por corrida para proteger cuota diaria de 1,000 req
REQUEST_TIMEOUT_SEC = 18
PERU_TZ = dt.timezone(dt.timedelta(hours=-5))

REPO_ROOT = Path(__file__).resolve().parent.parent
BASE_JSON_PATH = REPO_ROOT / "public" / "data" / "senamhi_lambayeque_distritos.json"

api_calls_count = 0
last_rate_limit_remaining: str | None = None


def normalize_text(value: Any) -> str:
    raw = str(value or "").strip()
    nfkd = unicodedata.normalize("NFD", raw)
    stripped = "".join(ch for ch in nfkd if unicodedata.category(ch) != "Mn")
    return " ".join(stripped.upper().split())


def parse_rain_val(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, str):
        s = value.strip().upper()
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
            num = float(value)
        except (TypeError, ValueError):
            return None

    if num <= -900:
        return None
    if -890 <= num < 0:
        return max(0.0, round(num + 888.0, 1))
    return max(0.0, round(num, 1))


def senamhi_get(path: str, api_key: str) -> Any | None:
    """Realiza un GET controlado contra la API de Interoperabilidad SENAMHI."""
    global api_calls_count, last_rate_limit_remaining

    if api_calls_count >= MAX_API_CALLS_PER_RUN:
        print(
            f"[SENAMHI] Tope de {MAX_API_CALLS_PER_RUN} llamadas alcanzado; omitiendo {path}",
            file=sys.stderr,
        )
        return None

    url = f"{INTEROP_BASE}{path}"
    req = request.Request(
        url,
        headers={
            "Accept": "application/json",
            "apikey": api_key,
            "User-Agent": "FEN-Lambayeque-Sync/1.0",
        },
        method="GET",
    )
    api_calls_count += 1

    try:
        with request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
            remaining = resp.headers.get("x-ratelimit-remaining")
            limit = resp.headers.get("x-ratelimit-limit")
            if remaining is not None:
                last_rate_limit_remaining = f"{remaining}/{limit or '?'}"
            raw = resp.read().decode("utf-8", errors="replace")
            print(
                f"[SENAMHI] #{api_calls_count} GET {path} -> {resp.status} "
                f"(cuota restante: {last_rate_limit_remaining or 'n/d'})"
            )
            return json.loads(raw)
    except error.HTTPError as exc:
        print(f"[SENAMHI] #{api_calls_count} GET {path} -> HTTP {exc.code}", file=sys.stderr)
        return None
    except Exception as exc:
        print(f"[SENAMHI] #{api_calls_count} GET {path} -> Error: {exc}", file=sys.stderr)
        return None


def extract_items(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [x for x in payload if isinstance(x, dict)]
    if isinstance(payload, dict):
        for key in ("data", "items", "results", "warnings", "stations", "readings"):
            val = payload.get(key)
            if isinstance(val, list):
                return [x for x in val if isinstance(x, dict)]
            if isinstance(val, dict):
                for inner in ("items", "stations", "warnings", "readings", "records"):
                    sub = val.get(inner)
                    if isinstance(sub, list):
                        return [x for x in sub if isinstance(x, dict)]
    return []


def badge_from_level(level: int, short_term: bool = False) -> str:
    if short_term:
        return {0: "blanco", 1: "amarillo", 2: "naranja", 3: "rojo"}.get(level, "blanco")
    return {0: "blanco", 1: "blanco", 2: "amarillo", 3: "naranja", 4: "rojo"}.get(level, "blanco")


def extract_warning_ubigeos(warning: dict[str, Any]) -> set[str]:
    """Extrae códigos UBIGEO o nombres de distritos/departamentos mencionados en un aviso."""
    found: set[str] = set()
    for field in ("ubigeos", "affectedUbigeos", "districts", "distritos", "locations"):
        val = warning.get(field)
        if isinstance(val, list):
            for entry in val:
                if isinstance(entry, str):
                    found.add(normalize_text(entry))
                elif isinstance(entry, dict):
                    for k in ("ubigeo", "code", "id", "distrito", "name", "nombre"):
                        if entry.get(k):
                            found.add(normalize_text(entry[k]))
    for single in ("ubigeo", "distrito", "district"):
        if warning.get(single):
            found.add(normalize_text(warning[single]))
    return found


def warning_covers_lambayeque(warning: dict[str, Any], ubigeo: str, distrito_norm: str) -> bool:
    tokens = extract_warning_ubigeos(warning)
    if ubigeo in tokens or distrito_norm in tokens:
        return True
    # Si el aviso solo trae nivel departamental sin desglose distrital
    raw_blob = normalize_text(json.dumps(warning, ensure_ascii=False))
    if ubigeo in raw_blob:
        return True
    if "LAMBAYEQUE" in raw_blob and distrito_norm in raw_blob:
        return True
    return False


def parse_warning_level(warning: dict[str, Any]) -> int:
    for key in ("level", "nivel", "severityLevel", "nivel_maximo", "riskLevel"):
        val = warning.get(key)
        if val is not None:
            try:
                return int(val)
            except (TypeError, ValueError):
                pass
    color = normalize_text(warning.get("color") or warning.get("severity") or "")
    if "ROJO" in color or "RED" in color or "EXTREM" in color:
        return 4
    if "NARANJA" in color or "ORANGE" in color or "FUERTE" in color:
        return 3
    if "AMARILLO" in color or "YELLOW" in color or "MODERAD" in color:
        return 2
    return 0


def apply_grouped_warnings(
    distritos: list[dict[str, Any]],
    weather_warnings: list[dict[str, Any]],
    short_term_warnings: list[dict[str, Any]],
    hydro_warnings: list[dict[str, Any]],
) -> None:
    """Actualiza avisos 24h, nowcasting 1h/2h y quebradas desde endpoints agrupados."""
    for d in distritos:
        ubigeo = str(d.get("ubigeo", "")).strip()
        distrito_norm = normalize_text(d.get("distrito", ""))
        avisos = d.setdefault("avisos", {})

        # 1. Avisos meteorológicos 24h (/weather-warnings/active)
        if weather_warnings:
            matched_24 = [
                w for w in weather_warnings if warning_covers_lambayeque(w, ubigeo, distrito_norm)
            ]
            if matched_24:
                best = max(matched_24, key=parse_warning_level)
                lvl = max(2, min(4, parse_warning_level(best)))
                a24 = avisos.setdefault("lluvias_24h", {})
                a24["nivel_maximo"] = lvl
                a24["badge"] = badge_from_level(lvl)
                if best.get("number") or best.get("aviso_numero"):
                    a24["aviso_numero"] = str(best.get("number") or best.get("aviso_numero"))
                if best.get("validTo") or best.get("vigencia_fin"):
                    a24["vigencia_fin"] = str(best.get("validTo") or best.get("vigencia_fin"))
                a24["cobertura_territorio"] = [{"nivel": lvl, "badge": badge_from_level(lvl)}]

        # 2. Avisos de corto plazo 1h/2h (/short-term-warnings/active)
        if short_term_warnings:
            matched_st = [
                w for w in short_term_warnings if warning_covers_lambayeque(w, ubigeo, distrito_norm)
            ]
            if matched_st:
                best_st = max(matched_st, key=parse_warning_level)
                raw_lvl = parse_warning_level(best_st)
                st_lvl = max(1, min(3, raw_lvl if raw_lvl <= 3 else raw_lvl - 1))
                st_cat = {1: "Lluvias moderadas", 2: "Lluvias fuertes", 3: "Lluvias extremas"}.get(
                    st_lvl, "Lluvias previstas"
                )
                nowc = avisos.setdefault("nowcasting_1h_2h", {})
                for window in ("1h", "2h"):
                    win_obj = nowc.setdefault(window, {})
                    win_obj["nivel_maximo"] = st_lvl
                    win_obj["badge"] = badge_from_level(st_lvl, short_term=True)
                    win_obj["categoria"] = st_cat
                    win_obj["cobertura_territorio"] = [{"nivel": st_lvl}]

        # 3. Avisos hidrológicos / activación de quebradas (/hydrological-warnings/active)
        if hydro_warnings:
            matched_h = [
                w for w in hydro_warnings if warning_covers_lambayeque(w, ubigeo, distrito_norm)
            ]
            if matched_h:
                best_h = max(matched_h, key=parse_warning_level)
                lvl_h = max(2, min(4, parse_warning_level(best_h)))
                qbr = avisos.setdefault("activacion_quebradas", {})
                qbr["nivel_maximo"] = lvl_h
                qbr["badge"] = badge_from_level(lvl_h)
                if best_h.get("number") or best_h.get("aviso_numero"):
                    qbr["aviso_numero"] = str(best_h.get("number") or best_h.get("aviso_numero"))
                if best_h.get("validTo") or best_h.get("vigencia_fin"):
                    qbr["vigencia_fin"] = str(best_h.get("validTo") or best_h.get("vigencia_fin"))


def index_grouped_station_rain(items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Indexa lecturas de lluvia devueltas por endpoints agrupados de estaciones por stationId."""
    by_station: dict[str, dict[str, Any]] = {}
    for row in items:
        sid = str(
            row.get("stationId")
            or row.get("station_id")
            or row.get("codigo")
            or row.get("id")
            or ""
        ).strip()
        if not sid:
            continue

        rain_val = None
        for key in (
            "precipitacion_24h_mm",
            "precipitation24h",
            "accumulated24h",
            "rain24h",
            "N_LLUVIA",
            "PRECIPITACION",
            "value",
            "lastValue",
        ):
            if key in row:
                rain_val = parse_rain_val(row.get(key))
                if rain_val is not None:
                    break

        if rain_val is None:
            continue

        ts = str(
            row.get("lastReadingAt")
            or row.get("timestamp")
            or row.get("date")
            or row.get("ultima_actualizacion")
            or ""
        ).strip()
        by_station[sid] = {"pp24h": rain_val, "last_ts": ts}

    return by_station


def fetch_latest_supabase_snapshot(supabase_url: str, service_key: str) -> dict[str, Any] | None:
    """Lee el último snapshot guardado en Supabase como base acumulada (preserva historial reciente)."""
    url = f"{supabase_url.rstrip('/')}/rest/v1/senamhi_snapshots?id=eq.lambayeque_latest&select=payload"
    req = request.Request(
        url,
        headers={
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with request.urlopen(req, timeout=12) as resp:
            rows = json.loads(resp.read().decode("utf-8"))
            if isinstance(rows, list) and rows and isinstance(rows[0].get("payload"), dict):
                return rows[0]["payload"]
    except Exception as exc:
        print(f"[Supabase] No se pudo leer snapshot previo (se usará JSON base local): {exc}")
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

    req = request.Request(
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
    with request.urlopen(req, timeout=20) as resp:
        print(f"[Supabase] UPSERT senamhi_snapshots -> HTTP {resp.status}")


def cleanup_old_rate_limits(supabase_url: str, service_key: str) -> None:
    """Invoca la limpieza periódica de ventanas > 24h en public.rate_limits."""
    url = f"{supabase_url.rstrip('/')}/rest/v1/rpc/cleanup_old_rate_limits"
    req = request.Request(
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
        with request.urlopen(req, timeout=12) as resp:
            deleted = resp.read().decode("utf-8").strip()
            print(f"[Supabase] cleanup_old_rate_limits -> {deleted} filas purgadas")
    except Exception as exc:
        print(f"[Supabase] Advertencia en cleanup_old_rate_limits: {exc}", file=sys.stderr)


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

    with BASE_JSON_PATH.open("r", encoding="utf-8") as fh:
        base_payload = json.load(fh)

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

    # Presupuesto estricto: SOLO endpoints agrupados (5 a 8 llamadas por corrida)
    weather_raw = senamhi_get("/weather-warnings/active", senamhi_api_key)
    short_term_raw = senamhi_get("/short-term-warnings/active", senamhi_api_key)
    hydro_raw = senamhi_get("/hydrological-warnings/active", senamhi_api_key)
    reporting_raw = senamhi_get("/stations/reporting", senamhi_api_key)

    weather_items = extract_items(weather_raw)
    short_term_items = extract_items(short_term_raw)
    hydro_items = extract_items(hydro_raw)
    station_rain_map = index_grouped_station_rain(extract_items(reporting_raw))

    # Si /stations/reporting no trajo lecturas de precipitación, intentar endpoint agrupado de variable lluvia
    if not station_rain_map:
        for var_path in ("/variables/PRECIPITACION/stations", "/variables/N_LLUVIA/stations"):
            var_raw = senamhi_get(var_path, senamhi_api_key)
            station_rain_map.update(index_grouped_station_rain(extract_items(var_raw)))
            if station_rain_map:
                break

    apply_grouped_warnings(distritos, weather_items, short_term_items, hydro_items)

    updated_stations = 0
    for d in distritos:
        est = d.get("estacion_referencia") or {}
        sid = str(est.get("stationId", "")).strip()
        if sid and sid in station_rain_map:
            info = station_rain_map[sid]
            est["precipitacion_24h_mm"] = info["pp24h"]
            if info["last_ts"]:
                est["ultima_actualizacion"] = info["last_ts"]
                est["detalle_24h"] = f"Lectura agrupada SENAMHI ({info['last_ts']})"
            updated_stations += 1

    now_peru = dt.datetime.now(PERU_TZ)
    payload["actualizado_en"] = now_peru.strftime("%Y-%m-%d %H:%M:%S")

    if len(payload.get("distritos", [])) != 38:
        print("[ERROR] Validación fallida: el payload no contiene los 38 distritos.", file=sys.stderr)
        return 1

    status_label = "ok" if (weather_raw or short_term_raw or hydro_raw or reporting_raw) else "fallback"
    print(
        f"[RESUMEN] Distritos: 38 | Estaciones actualizadas: {updated_stations} | "
        f"Avisos (24h/corto/hidro): {len(weather_items)}/{len(short_term_items)}/{len(hydro_items)} | "
        f"Llamadas API usadas: {api_calls_count}/{MAX_API_CALLS_PER_RUN} | "
        f"Cuota restante: {last_rate_limit_remaining or 'n/d'}"
    )

    if dry_run:
        print("[DRY_RUN] Omitiendo escritura en Supabase.")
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
