-- ============================================================================
-- FEN Lambayeque — Migración 006: Persistencia atómica del Mapa Satelital de
-- Lluvia en Tiempo Actual (`mapa_lluvia_actual` — GOES-19 `analysis` vía IDESEP).
-- Extiende `apply_senamhi_live_patch` con un 7.º parámetro retrocompatible
-- (`DEFAULT NULL`) para almacenar el mapa estático SVG de lluvia actual junto
-- con el ciclo Nowcasting cada 5 min (0 cuota API).
-- ============================================================================

DROP FUNCTION IF EXISTS public.apply_senamhi_live_patch(jsonb, jsonb, text, jsonb, jsonb, jsonb);

CREATE OR REPLACE FUNCTION public.apply_senamhi_live_patch(
  p_nowcast_by_ubigeo jsonb DEFAULT NULL,
  p_stations_by_id jsonb DEFAULT NULL,
  p_actualizado_en text DEFAULT NULL,
  p_aviso_24h_by_ubigeo jsonb DEFAULT NULL,
  p_mapa_aviso_24h jsonb DEFAULT NULL,
  p_quebradas_by_ubigeo jsonb DEFAULT NULL,
  p_mapa_lluvia_actual jsonb DEFAULT NULL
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

  IF p_mapa_lluvia_actual IS NOT NULL THEN
    v_payload := jsonb_set(v_payload, '{mapa_lluvia_actual}', p_mapa_lluvia_actual, true);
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
    nowcast_refreshed_at = CASE
      WHEN (p_nowcast_by_ubigeo IS NOT NULL OR p_mapa_lluvia_actual IS NOT NULL) THEN v_now
      ELSE nowcast_refreshed_at
    END,
    nowcast_lock_until = CASE
      WHEN (p_nowcast_by_ubigeo IS NOT NULL OR p_mapa_lluvia_actual IS NOT NULL) THEN NULL
      ELSE nowcast_lock_until
    END,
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

REVOKE ALL ON FUNCTION public.apply_senamhi_live_patch(jsonb, jsonb, text, jsonb, jsonb, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_senamhi_live_patch(jsonb, jsonb, text, jsonb, jsonb, jsonb, jsonb)
  TO service_role;
