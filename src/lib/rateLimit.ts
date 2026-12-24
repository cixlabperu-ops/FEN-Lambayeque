import "server-only";
import crypto from "crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export interface RateLimitResult {
  allowed: boolean;
  currentCount: number;
  retryAfterSeconds: number;
  ipHash: string;
}

export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  return "unknown";
}

/**
 * Hash irreversible HMAC-SHA256 de la IP con salt en variable de entorno.
 * Nunca almacenamos la IP del ciudadano en texto plano.
 */
export function hashClientIp(ip: string): string {
  const salt = process.env.IP_HASH_SALT?.trim();
  if (!salt) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Falta configurar IP_HASH_SALT en producción.");
    }
    return crypto
      .createHmac("sha256", "fen-lambayeque-dev-only-salt")
      .update(ip)
      .digest("hex");
  }
  return crypto.createHmac("sha256", salt).update(ip).digest("hex");
}

/**
 * Paso 2 de validación en POST /api/reports:
 * Ejecuta la función RPC atómica check_and_increment_rate_limit en Postgres,
 * que además purga ventanas mayores a 24 horas automáticamente.
 */
export async function checkRateLimit(params: {
  request: Request;
  action: string;
  maxRequests: number;
  windowSeconds: number;
}): Promise<RateLimitResult> {
  const ip = extractClientIp(params.request);
  const ipHash = hashClientIp(ip);

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("check_and_increment_rate_limit", {
    p_ip_hash: ipHash,
    p_action: params.action,
    p_max_requests: params.maxRequests,
    p_window_seconds: params.windowSeconds,
  });

  if (error) {
    console.error("[rateLimit] Error invocando RPC check_and_increment_rate_limit:", error);
    throw new Error("No se pudo validar el límite de envíos.");
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    throw new Error("Respuesta vacía del control de límite de envíos.");
  }

  return {
    allowed: Boolean(row.allowed),
    currentCount: Number(row.current_count ?? 1),
    retryAfterSeconds: Number(row.retry_after_seconds ?? params.windowSeconds),
    ipHash,
  };
}
