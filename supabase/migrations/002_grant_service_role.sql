-- ============================================================================
-- FEN Lambayeque — Migración 002: Privilegios explícitos para service_role
-- Mantiene intactos los bloqueos RLS y de columnas para anon / authenticated.
-- ============================================================================

GRANT ALL PRIVILEGES ON TABLE public.citizen_reports TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.admin_users TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.moderation_audit_log TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.rate_limits TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.senamhi_snapshots TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
