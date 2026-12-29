import { NextResponse, after } from "next/server";
import fs from "fs";
import path from "path";
import { createSupabasePublicServerClient } from "@/lib/supabase/server";
import {
  isSenamhiSnapshotStale,
  maybeRefreshSenamhiLive,
  type SenamhiPayloadLike,
} from "@/lib/senamhiLive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60 s en Vercel (Fluid Compute / Hobby soporta hasta 300 s) con presupuesto interno estricto de 20 s en IDESEP
export const maxDuration = 60;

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
        .select("payload, actualizado_en, updated_at")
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
        const isRefreshing = isSenamhiSnapshotStale(
          typeof data.updated_at === "string" ? data.updated_at : null,
          currentPayload
        );

        // Dispara refresco en segundo plano (after) protegido por candado atómico Postgres:
        // - Respuesta instantánea al usuario (sin esperar a servidores SENAMHI)
        // - Nowcasting + mapa actual cada 5 min (0 cuota), Aviso 24h + Quebradas cada 15 min (0 cuota)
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

        // Cuando el snapshot está vencido y se dispara `after()`, acortamos el caché Edge a 10s
        // sin `stale-while-revalidate` (colapsa tráfico concurrente sin cache-busting y garantiza
        // que la reconsulta única del navegador a los 16s reciba directo el snapshot ya actualizado).
        return NextResponse.json(currentPayload, {
          headers: {
            "Cache-Control": isRefreshing
              ? "public, max-age=0, s-maxage=10"
              : "public, max-age=0, s-maxage=120, stale-while-revalidate=600",
            "X-Senamhi-Source": "supabase-snapshot",
            "X-Senamhi-Refreshing": isRefreshing ? "1" : "0",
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
