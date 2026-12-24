-- ============================================================================
-- FEN Lambayeque — Migración Inicial de Backend (001_init_backend)
-- Tablas: citizen_reports, rate_limits, admin_users, moderation_audit_log, senamhi_snapshots
-- Seguridad: RLS ENABLE + FORCE en todas las tablas, privilegios mínimos,
--            rate-limit atómico con IP hasheada (SHA-256 + salt) y purga 24h.
-- ============================================================================

-- 1. Extensión espacial PostGIS en esquema extensions (buena práctica Supabase)
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;

-- 2. Tabla principal de reportes ciudadanos
CREATE TABLE IF NOT EXISTS public.citizen_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  autor varchar(21) NOT NULL CHECK (autor ~ '^@[a-zA-Z0-9._]{2,20}$'),
  nivel text NOT NULL CHECK (nivel IN ('tobillo', 'rodilla', 'cintura')),
  fecha_evento date NOT NULL CHECK (
    fecha_evento >= DATE '1980-01-01' AND fecha_evento <= DATE '2100-12-31'
  ),
  distrito_id text NOT NULL CHECK (char_length(distrito_id) BETWEEN 1 AND 80),
  distrito_nombre text NOT NULL CHECK (char_length(distrito_nombre) BETWEEN 1 AND 120),
  referencia text NOT NULL DEFAULT '' CHECK (char_length(referencia) <= 180),
  lng double precision NOT NULL CHECK (lng BETWEEN -80.7 AND -79.1),
  lat double precision NOT NULL CHECK (lat BETWEEN -7.25 AND -5.45),
  geom extensions.geometry(Point, 4326) GENERATED ALWAYS AS (
    extensions.ST_SetSRID(extensions.ST_MakePoint(lng, lat), 4326)
  ) STORED,
  fotos jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(fotos) = 'array' AND jsonb_array_length(fotos) <= 3
  ),
  estado text NOT NULL DEFAULT 'pendiente' CHECK (
    estado IN ('pendiente', 'aprobado', 'rechazado')
  ),
  rejection_reason text CHECK (
    rejection_reason IS NULL OR char_length(rejection_reason) <= 300
  ),
  ip_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

-- Índices optimizados para mapa público, bitácora, cola de moderación y consultas espaciales
CREATE INDEX IF NOT EXISTS idx_citizen_reports_approved_fecha
  ON public.citizen_reports (fecha_evento DESC, created_at DESC)
  WHERE estado = 'aprobado';

CREATE INDEX IF NOT EXISTS idx_citizen_reports_approved_distrito_fecha
  ON public.citizen_reports (distrito_id, fecha_evento DESC)
  WHERE estado = 'aprobado';

CREATE INDEX IF NOT EXISTS idx_citizen_reports_pending_created
  ON public.citizen_reports (created_at ASC)
  WHERE estado = 'pendiente';

CREATE INDEX IF NOT EXISTS idx_citizen_reports_geom_gist
  ON public.citizen_reports USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_citizen_reports_reviewed_by
  ON public.citizen_reports (reviewed_by)
  WHERE reviewed_by IS NOT NULL;

-- RLS + privilegios de columna mínimos en citizen_reports
ALTER TABLE public.citizen_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.citizen_reports FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.citizen_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  autor,
  nivel,
  fecha_evento,
  distrito_id,
  distrito_nombre,
  referencia,
  lng,
  lat,
  fotos,
  estado,
  created_at
) ON public.citizen_reports TO anon, authenticated;

DROP POLICY IF EXISTS "public_read_approved_reports" ON public.citizen_reports;
CREATE POLICY "public_read_approved_reports"
  ON public.citizen_reports
  FOR SELECT
  TO anon, authenticated
  USING (estado = 'aprobado');

-- 3. Tabla de moderadores autorizados (solo cix.labperu@gmail.com)
CREATE TABLE IF NOT EXISTS public.admin_users (
  email text PRIMARY KEY CHECK (email = lower(trim(email))),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.admin_users (email)
VALUES ('cix.labperu@gmail.com')
ON CONFLICT (email) DO NOTHING;

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_users FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.admin_users FROM PUBLIC, anon, authenticated;
GRANT SELECT (email, user_id, created_at) ON public.admin_users TO authenticated;

DROP POLICY IF EXISTS "self_read_admin_membership" ON public.admin_users;
CREATE POLICY "self_read_admin_membership"
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (lower(COALESCE((SELECT auth.jwt()) ->> 'email', '')) = email);

-- 4. Tabla de auditoría de moderación y cumplimiento de derechos ARCO (Ley N.° 29733)
CREATE TABLE IF NOT EXISTS public.moderation_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id uuid,
  action text NOT NULL CHECK (action IN ('approved', 'rejected', 'arco_deleted')),
  actor_email text NOT NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason text,
  deleted_r2_keys jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_moderation_audit_report_id
  ON public.moderation_audit_log (report_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_moderation_audit_actor_id
  ON public.moderation_audit_log (actor_id)
  WHERE actor_id IS NOT NULL;

ALTER TABLE public.moderation_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_audit_log FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.moderation_audit_log FROM PUBLIC, anon, authenticated;

-- 5. Tabla de rate-limiting en Postgres (solo IP hasheada SHA-256 con salt, nunca IP en claro)
CREATE TABLE IF NOT EXISTS public.rate_limits (
  ip_hash text NOT NULL,
  action text NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 1,
  PRIMARY KEY (ip_hash, action, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window_start
  ON public.rate_limits (window_start);

ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limits FROM PUBLIC, anon, authenticated;

-- Función RPC atómica para validar/incrementar rate-limit con purga automática (> 24h)
CREATE OR REPLACE FUNCTION public.check_and_increment_rate_limit(
  p_ip_hash text,
  p_action text,
  p_max_requests integer,
  p_window_seconds integer
)
RETURNS TABLE (
  allowed boolean,
  current_count integer,
  retry_after_seconds integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_epoch bigint := floor(extract(epoch FROM v_now))::bigint;
  v_bucket_epoch bigint := (v_epoch / p_window_seconds) * p_window_seconds;
  v_window_start timestamptz := to_timestamp(v_bucket_epoch);
  v_window_end timestamptz := to_timestamp(v_bucket_epoch + p_window_seconds);
  v_count integer;
BEGIN
  -- Limpieza oportunista de ventanas antiguas (> 24 horas) para evitar crecimiento indefinido
  DELETE FROM public.rate_limits
  WHERE window_start < (v_now - interval '24 hours');

  INSERT INTO public.rate_limits (ip_hash, action, window_start, request_count)
  VALUES (p_ip_hash, p_action, v_window_start, 1)
  ON CONFLICT (ip_hash, action, window_start)
  DO UPDATE SET request_count = public.rate_limits.request_count + 1
  RETURNING public.rate_limits.request_count INTO v_count;

  allowed := (v_count <= p_max_requests);
  current_count := v_count;
  retry_after_seconds := GREATEST(1, ceil(extract(epoch FROM (v_window_end - v_now)))::integer);
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.check_and_increment_rate_limit(text, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_increment_rate_limit(text, text, integer, integer)
  TO service_role;

-- Función auxiliar para purga periódica explícita desde el cron de GitHub Actions
CREATE OR REPLACE FUNCTION public.cleanup_old_rate_limits(p_older_than_hours integer DEFAULT 24)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.rate_limits
  WHERE window_start < (now() - make_interval(hours => GREATEST(1, p_older_than_hours)));
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_old_rate_limits(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_rate_limits(integer)
  TO service_role;

-- 6. Tabla de snapshots SENAMHI actualizados cada 30 min por GitHub Actions
CREATE TABLE IF NOT EXISTS public.senamhi_snapshots (
  id text PRIMARY KEY,
  actualizado_en text NOT NULL,
  payload jsonb NOT NULL,
  api_calls_used integer NOT NULL DEFAULT 0,
  source_status text NOT NULL DEFAULT 'ok',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.senamhi_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.senamhi_snapshots FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.senamhi_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, actualizado_en, payload, updated_at) ON public.senamhi_snapshots TO anon, authenticated;

DROP POLICY IF EXISTS "public_read_senamhi_snapshots" ON public.senamhi_snapshots;
CREATE POLICY "public_read_senamhi_snapshots"
  ON public.senamhi_snapshots
  FOR SELECT
  TO anon, authenticated
  USING (true);
