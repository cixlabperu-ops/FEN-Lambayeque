-- ============================================================================
-- FEN Lambayeque — Migración 005: Endurecimiento de privilegios en
-- public.rls_auto_enable() (Event Trigger interno de Supabase).
-- Revoca EXECUTE a PUBLIC, anon y authenticated para eliminar los avisos
-- 0028/0029 de Supabase Security Advisors sin afectar su rol como event trigger.
-- ============================================================================

REVOKE ALL ON FUNCTION public.rls_auto_enable()
  FROM PUBLIC, anon, authenticated;
