import "server-only";

const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export interface TurnstileVerificationResult {
  ok: boolean;
  error?: string;
}

/**
 * Paso 1 de validación en POST /api/reports:
 * Verifica el token de Cloudflare Turnstile (modo Invisible) antes de tocar Postgres, sharp o R2.
 */
export async function verifyTurnstileToken(
  token: string | null | undefined,
  remoteIp?: string | null
): Promise<TurnstileVerificationResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();

  if (!secret) {
    if (process.env.NODE_ENV !== "production") {
      console.warn(
        "[Turnstile] TURNSTILE_SECRET_KEY no configurada en desarrollo; omitiendo verificación."
      );
      return { ok: true };
    }
    console.error("[Turnstile] Falta TURNSTILE_SECRET_KEY en producción.");
    return {
      ok: false,
      error: "Servicio de verificación de seguridad no configurado.",
    };
  }

  const trimmedToken = token?.trim();
  if (!trimmedToken) {
    return {
      ok: false,
      error: "No se completó la verificación de seguridad. Intenta nuevamente.",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);

  try {
    const body = new URLSearchParams();
    body.set("secret", secret);
    body.set("response", trimmedToken);
    if (remoteIp && remoteIp !== "unknown") {
      body.set("remoteip", remoteIp);
    }

    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      console.error(`[Turnstile] Cloudflare respondió HTTP ${res.status}`);
      return {
        ok: false,
        error: "No se pudo validar la verificación de seguridad. Reintenta.",
      };
    }

    const data = (await res.json()) as {
      success?: boolean;
      "error-codes"?: string[];
    };

    if (!data.success) {
      console.warn("[Turnstile] Token rechazado:", data["error-codes"] ?? []);
      return {
        ok: false,
        error: "Verificación de seguridad expirada o inválida. Intenta otra vez.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("[Turnstile] Error conectando con Cloudflare:", err);
    return {
      ok: false,
      error: "Tiempo agotado al verificar seguridad. Intenta nuevamente.",
    };
  } finally {
    clearTimeout(timer);
  }
}
