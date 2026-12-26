import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { createSupabasePublicServerClient } from "@/lib/supabase/server";
import {
  maybeRefreshSenamhiLive,
  type SenamhiPayloadLike,
} from "@/lib/senamhiLive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SenamhiPayload = SenamhiPayloadLike;

let cachedLocalFallback: { mtimeMs: number; data: SenamhiPayload } | null = null;

async function readLocalFallbackPayload(): Promise<SenamhiPayload | null> {
  const filePath = path.join(
    process.cwd(),
    "public",
    "data",
    "senamhi_lambayeque_distritos.json"
  );
  try {
    const stat = await fs.promises.stat(filePath);
    if (!cachedLocalFallback || cachedLocalFallback.mtimeMs !== stat.mtimeMs) {
      const raw = await fs.promises.readFile(filePath, "utf8");
      cachedLocalFallback = {
        mtimeMs: stat.mtimeMs,
        data: JSON.parse(raw) as SenamhiPayload,
      };
    }
    return cachedLocalFallback.data;
  } catch (err) {
    console.error("[/api/senamhi] Error leyendo respaldo local JSON:", err);
    return null;
  }
}

/**
 * GET /api/senamhi
 * Lee el snapshot más reciente guardado en Supabase (`public.senamhi_snapshots`)
 * por el cron de GitHub Actions cada 30 minutos.
 * Nunca golpea directamente la API de SENAMHI ante tráfico de usuarios,
 * protegiendo el 100% de la cuota diaria de 1,000 consultas.
 */
export async function GET() {
  // 1. Intentar leer snapshot fresco desde Supabase (RLS SELECT público)
  if (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()
  ) {
    try {
      const supabase = createSupabasePublicServerClient();
      const { data, error } = await supabase
        .from("senamhi_snapshots")
        .select("payload, actualizado_en")
        .eq("id", "lambayeque_latest")
        .maybeSingle();

      if (error) {
        console.error(
          "[/api/senamhi] Error leyendo snapshot desde Supabase; usando respaldo local:",
          error
        );
      } else if (
        data?.payload &&
        typeof data.payload === "object" &&
        Array.isArray((data.payload as SenamhiPayload).distritos) &&
        (data.payload as SenamhiPayload).distritos.length > 0
      ) {
        let finalPayload = data.payload as SenamhiPayload;
        let liveRefreshed: string[] = [];
        try {
          const liveRes = await maybeRefreshSenamhiLive(finalPayload);
          finalPayload = liveRes.payload;
          liveRefreshed = liveRes.refreshed;
        } catch (liveErr) {
          console.error(
            "[/api/senamhi] Error en refresco en tiempo real; devolviendo snapshot:",
            liveErr
          );
        }

        return NextResponse.json(finalPayload, {
          headers: {
            "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=1500",
            "X-Senamhi-Source":
              liveRefreshed.length > 0
                ? `supabase-live:${liveRefreshed.join("+")}`
                : "supabase-snapshot",
          },
        });
      }
    } catch (err) {
      console.error(
        "[/api/senamhi] Excepción consultando Supabase; usando respaldo local:",
        err
      );
    }
  }

  // 2. Respaldo automático al archivo estático incluido en el build
  const fallback = await readLocalFallbackPayload();
  if (!fallback) {
    return NextResponse.json(
      { error: "Datos SENAMHI no encontrados." },
      { status: 404 }
    );
  }

  return NextResponse.json(fallback, {
    headers: {
      "Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=1500",
      "X-Senamhi-Source": "local-fallback",
    },
  });
}
