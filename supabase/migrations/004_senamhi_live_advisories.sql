-- ============================================================================
-- FEN Lambayeque — Migración 004: Candado atómico y parcheo en vivo para
-- Aviso 24h (lluvias_24h + mapa_aviso_24h SVG) y Activación de Quebradas.
-- Permite que /api/senamhi (Capa 1, Vercel after()) refresque avisos diarios
-- directamente desde IDESEP WFS cada 15 min (0 cuota SENAMHI), eliminando la
-- dependencia exclusiva del cron programado de GitHub Actions.
-- ============================================================================

ALTER TABLE public.senamhi_snapshots
  ADD COLUMN IF NOT EXISTS advisories_refreshed_at timestamptz,
  ADD COLUMN IF NOT EXISTS advisories_lock_until timestamptz;

-- 1. Candado atómico extendido: soporta 'stations', 'nowcast' y 'advisories'
CREATE OR REPLACE FUNCTION public.try_acquire_senamhi_refresh_lock(
  p_kind text,
  p_min_interval_seconds integer DEFAULT 1200,
  p_lock_lease_seconds integer DEFAULT 45
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_min_sec integer := GREATEST(60, COALESCE(p_min_interval_seconds, 1200));
  v_lease_sec integer := GREATEST(15, LEAST(180, COALESCE(p_lock_lease_seconds, 45)));
BEGIN
  IF p_kind = 'stations' THEN
    UPDATE public.senamhi_snapshots
    SET stations_lock_until = v_now + make_interval(secs => v_lease_sec)
    WHERE id = 'lambayeque_latest'
      AND (
        stations_refreshed_at IS NULL
        OR stations_refreshed_at <= (v_now - make_interval(secs => v_min_sec))
      )
      AND (
        stations_lock_until IS NULL
        OR stations_lock_until <= v_now
      );
    RETURN FOUND;

  ELSIF p_kind = 'nowcast' THEN
    UPDATE public.senamhi_snapshots
    SET nowcast_lock_until = v_now + make_interval(secs => v_lease_sec)
    WHERE id = 'lambayeque_latest'
      AND (
        nowcast_refreshed_at IS NULL
        OR nowcast_refreshed_at <= (v_now - make_interval(secs => v_min_sec))
      )
      AND (
        nowcast_lock_until IS NULL
        OR nowcast_lock_until <= v_now
      );
    RETURN FOUND;

  ELSIF p_kind = 'advisories' THEN
    UPDATE public.senamhi_snapshots
    SET advisories_lock_until = v_now + make_interval(secs => v_lease_sec)
    WHERE id = 'lambayeque_latest'
      AND (
        advisories_refreshed_at IS NULL
        OR advisories_refreshed_at <= (v_now - make_interval(secs => v_min_sec))
      )
      AND (
        advisories_lock_until IS NULL
        OR advisories_lock_until <= v_now
      );
    RETURN FOUND;

  ELSE
    RETURN false;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.try_acquire_senamhi_refresh_lock(text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_acquire_senamhi_refresh_lock(text, integer, integer)
  TO service_role;

-- 2. Liberación con enfriamiento (cooldown) ante error de red
CREATE OR REPLACE FUNCTION public.release_senamhi_refresh_lock(
  p_kind text,
  p_cooldown_seconds integer DEFAULT 60
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_until timestamptz := CASE
    WHEN COALESCE(p_cooldown_seconds, 0) > 0
      THEN now() + make_interval(secs => LEAST(300, p_cooldown_seconds))
    ELSE NULL
  END;
BEGIN
  IF p_kind = 'stations' THEN
    UPDATE public.senamhi_snapshots
    SET stations_lock_until = v_until
    WHERE id = 'lambayeque_latest';
  ELSIF p_kind = 'nowcast' THEN
    UPDATE public.senamhi_snapshots
    SET nowcast_lock_until = v_until
    WHERE id = 'lambayeque_latest';
  ELSIF p_kind = 'advisories' THEN
    UPDATE public.senamhi_snapshots
    SET advisories_lock_until = v_until
    WHERE id = 'lambayeque_latest';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.release_senamhi_refresh_lock(text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_senamhi_refresh_lock(text, integer)
  TO service_role;

-- 3. Parcheo atómico unificado (retrocompatible con llamadas de 3 parámetros)
DROP FUNCTION IF EXISTS public.apply_senamhi_live_patch(jsonb, jsonb, text);

CREATE OR REPLACE FUNCTION public.apply_senamhi_live_patch(
  p_nowcast_by_ubigeo jsonb DEFAULT NULL,
  p_stations_by_id jsonb DEFAULT NULL,
  p_actualizado_en text DEFAULT NULL,
  p_aviso_24h_by_ubigeo jsonb DEFAULT NULL,
  p_mapa_aviso_24h jsonb DEFAULT NULL,
  p_quebradas_by_ubigeo jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_payload jsonb;
  v_new_distritos jsonb;
  v_now timestamptz := now();
  v_act text;
BEGIN
  SELECT payload, actualizado_en
  INTO v_payload, v_act
  FROM public.senamhi_snapshots
  WHERE id = 'lambayeque_latest'
  FOR UPDATE;

  IF v_payload IS NULL OR jsonb_typeof(v_payload -> 'distritos') <> 'array' THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_agg(s4.e ORDER BY ord)
  INTO v_new_distritos
  FROM jsonb_array_elements(v_payload -> 'distritos') WITH ORDINALITY AS t(elem, ord)
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN p_nowcast_by_ubigeo IS NOT NULL
           AND (elem ->> 'ubigeo') IS NOT NULL
           AND (p_nowcast_by_ubigeo ? (elem ->> 'ubigeo'))
      THEN jsonb_set(
        elem,
        '{avisos,nowcasting_1h_2h}',
        p_nowcast_by_ubigeo -> (elem ->> 'ubigeo'),
        true
      )
      ELSE elem
    END AS e
  ) s1
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN p_aviso_24h_by_ubigeo IS NOT NULL
           AND (s1.e ->> 'ubigeo') IS NOT NULL
           AND (p_aviso_24h_by_ubigeo ? (s1.e ->> 'ubigeo'))
      THEN jsonb_set(
        s1.e,
        '{avisos,lluvias_24h}',
        p_aviso_24h_by_ubigeo -> (s1.e ->> 'ubigeo'),
        true
      )
      ELSE s1.e
    END AS e
  ) s2
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN p_quebradas_by_ubigeo IS NOT NULL
           AND (s2.e ->> 'ubigeo') IS NOT NULL
           AND (p_quebradas_by_ubigeo ? (s2.e ->> 'ubigeo'))
      THEN jsonb_set(
        s2.e,
        '{avisos,activacion_quebradas}',
        p_quebradas_by_ubigeo -> (s2.e ->> 'ubigeo'),
        true
      )
      ELSE s2.e
    END AS e
  ) s3
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN p_stations_by_id IS NOT NULL
           AND (s3.e -> 'estacion_referencia' ->> 'stationId') IS NOT NULL
           AND (p_stations_by_id ? (s3.e -> 'estacion_referencia' ->> 'stationId'))
      THEN jsonb_set(
        s3.e,
        '{estacion_referencia}',
        (s3.e -> 'estacion_referencia') || (p_stations_by_id -> (s3.e -> 'estacion_referencia' ->> 'stationId')),
        true
      )
      ELSE s3.e
    END AS e
  ) s4;

  v_payload := jsonb_set(v_payload, '{distritos}', v_new_distritos, true);

  IF p_mapa_aviso_24h IS NOT NULL THEN
    v_payload := jsonb_set(v_payload, '{mapa_aviso_24h}', p_mapa_aviso_24h, true);
  END IF;

  IF p_actualizado_en IS NOT NULL AND char_length(trim(p_actualizado_en)) > 0 THEN
    v_act := trim(p_actualizado_en);
    v_payload := jsonb_set(v_payload, '{actualizado_en}', to_jsonb(v_act), true);
  END IF;

  UPDATE public.senamhi_snapshots
  SET
    payload = v_payload,
    actualizado_en = v_act,
    updated_at = v_now,
    nowcast_refreshed_at = CASE WHEN p_nowcast_by_ubigeo IS NOT NULL THEN v_now ELSE nowcast_refreshed_at END,
    nowcast_lock_until = CASE WHEN p_nowcast_by_ubigeo IS NOT NULL THEN NULL ELSE nowcast_lock_until END,
    stations_refreshed_at = CASE WHEN p_stations_by_id IS NOT NULL THEN v_now ELSE stations_refreshed_at END,
    stations_lock_until = CASE WHEN p_stations_by_id IS NOT NULL THEN NULL ELSE stations_lock_until END,
    advisories_refreshed_at = CASE
      WHEN (p_aviso_24h_by_ubigeo IS NOT NULL OR p_quebradas_by_ubigeo IS NOT NULL) THEN v_now
      ELSE advisories_refreshed_at
    END,
    advisories_lock_until = CASE
      WHEN (p_aviso_24h_by_ubigeo IS NOT NULL OR p_quebradas_by_ubigeo IS NOT NULL) THEN NULL
      ELSE advisories_lock_until
    END
  WHERE id = 'lambayeque_latest';

  RETURN v_payload;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_senamhi_live_patch(jsonb, jsonb, text, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_senamhi_live_patch(jsonb, jsonb, text, jsonb, jsonb, jsonb)
  TO service_role;
