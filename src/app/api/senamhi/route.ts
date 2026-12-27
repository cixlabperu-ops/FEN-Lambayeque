import { NextResponse, after } from "next/server";
import fs from "fs";
import path from "path";
import { createSupabasePublicServerClient } from "@/lib/supabase/server";
import {
  maybeRefreshSenamhiLive,
  type SenamhiPayloadLike,
} from "@/lib/senamhiLive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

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
        const currentPayload = data.payload as SenamhiPayload;

        // Dispara refresco en segundo plano (after) protegido por candado atómico Postgres:
        // - Respuesta instantánea al usuario (sin esperar 6-11 s a servidores SENAMHI)
        // - Nowcasting cada 5 min (0 cuota), Aviso 24h + Mapa SVG + Quebradas cada 15 min (0 cuota)
        //   y 7 estaciones automáticas cada 20 min (<= 504 req/día)
        after(async () => {
          try {
            await maybeRefreshSenamhiLive(currentPayload);
          } catch (liveErr) {
            console.error(
              "[/api/senamhi] Error en refresco en segundo plano:",
              liveErr
            );
          }
        });

        return NextResponse.json(currentPayload, {
          headers: {
            "Cache-Control": "public, max-age=0, s-maxage=120, stale-while-revalidate=600",
            "X-Senamhi-Source": "supabase-snapshot",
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
