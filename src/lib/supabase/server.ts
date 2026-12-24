import "server-only";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export class AdminAuthError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getSupabaseUrl(): string {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!url) {
    throw new Error("Falta configurar NEXT_PUBLIC_SUPABASE_URL.");
  }
  return url;
}

export function getSupabaseAnonKey(): string {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!key) {
    throw new Error("Falta configurar NEXT_PUBLIC_SUPABASE_ANON_KEY.");
  }
  return key;
}

/**
 * Cliente con clave pública (anon) para lecturas públicas en servidor,
 * aplicando RLS directamente en PostgreSQL como defensa en profundidad.
 */
export function createSupabasePublicServerClient() {
  return createClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Cliente administrativo con Service Role (SOLO servidor).
 * Úsalo únicamente tras validar Turnstile, rate-limit, Zod o sesión admin.
 */
export function createSupabaseAdminClient() {
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceRoleKey) {
    throw new Error("Falta configurar SUPABASE_SERVICE_ROLE_KEY en el servidor.");
  }
  return createClient(getSupabaseUrl(), serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Cliente con cookies HttpOnly para verificar sesión del moderador en /admin y /api/admin/*.
 */
export async function createSupabaseAuthServerClient() {
  const cookieStore = await cookies();
  return createServerClient(getSupabaseUrl(), getSupabaseAnonKey(), {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Ignorar cuando se invoca desde un Server Component de solo lectura
        }
      },
    },
  });
}

export interface AuthenticatedAdmin {
  id: string;
  email: string;
}

/**
 * Verifica sesión activa contra Supabase Auth (getUser valida JWT en servidor)
 * y comprueba pertenencia en public.admin_users.
 */
export async function requireAdminUser(): Promise<AuthenticatedAdmin> {
  const authClient = await createSupabaseAuthServerClient();
  const {
    data: { user },
    error: authError,
  } = await authClient.auth.getUser();

  if (authError || !user || !user.email) {
    throw new AdminAuthError(401, "Debes iniciar sesión para acceder a moderación.");
  }

  const normalizedEmail = user.email.trim().toLowerCase();
  const adminClient = createSupabaseAdminClient();
  const { data: adminRow, error: lookupError } = await adminClient
    .from("admin_users")
    .select("email, user_id")
    .eq("email", normalizedEmail)
    .maybeSingle();

  if (lookupError) {
    console.error("[requireAdminUser] Error verificando admin_users:", lookupError);
    throw new AdminAuthError(500, "No se pudo verificar permisos de moderación.");
  }

  if (!adminRow) {
    throw new AdminAuthError(403, "Tu cuenta no tiene permisos de moderación.");
  }

  // Vincula automáticamente el user_id en el primer ingreso del moderador
  if (!adminRow.user_id) {
    await adminClient
      .from("admin_users")
      .update({ user_id: user.id })
      .eq("email", normalizedEmail);
  }

  return { id: user.id, email: normalizedEmail };
}
