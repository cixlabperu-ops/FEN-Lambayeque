import { NextRequest, NextResponse } from "next/server";
import {
  AdminAuthError,
  createSupabaseAdminClient,
  requireAdminUser,
} from "@/lib/supabase/server";
import {
  adminListQuerySchema,
  extractStoredPhotos,
  isoDateToDdmmyyyy,
  type CitizenReportDbRow,
} from "@/lib/validation/reportSchema";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    await requireAdminUser();
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: "Error de autenticación administrativa." },
      { status: 500 }
    );
  }

  const parsedQuery = adminListQuerySchema.safeParse({
    estado: request.nextUrl.searchParams.get("estado") ?? undefined,
    limit: request.nextUrl.searchParams.get("limit") ?? undefined,
  });

  if (!parsedQuery.success) {
    return NextResponse.json(
      { error: parsedQuery.error.issues[0]?.message ?? "Parámetros inválidos." },
      { status: 400 }
    );
  }

  const { estado, limit } = parsedQuery.data;

  try {
    const adminClient = createSupabaseAdminClient();
    const { data, error } = await adminClient
      .from("citizen_reports")
      .select(
        "id, autor, nivel, fecha_evento, distrito_id, distrito_nombre, referencia, lng, lat, fotos, estado, rejection_reason, created_at, reviewed_at"
      )
      .eq("estado", estado)
      .order("created_at", { ascending: estado === "pendiente" })
      .limit(limit);

    if (error) {
      console.error("[GET /api/admin/reports] Error consultando Supabase:", error);
      return NextResponse.json(
        { error: "No se pudieron listar los reportes." },
        { status: 500 }
      );
    }

    const reports = ((data ?? []) as CitizenReportDbRow[]).map((row) => ({
      id: row.id,
      autor: row.autor,
      nivel: row.nivel,
      fechaEvento: isoDateToDdmmyyyy(row.fecha_evento),
      distritoId: row.distrito_id,
      distritoNombre: row.distrito_nombre,
      referencia: row.referencia,
      coordinates: [Number(row.lng), Number(row.lat)] as [number, number],
      fotos: extractStoredPhotos(row.fotos),
      estado: row.estado,
      rejectionReason: row.rejection_reason ?? null,
      createdAt: row.created_at,
      reviewedAt: row.reviewed_at ?? null,
    }));

    return NextResponse.json(
      { reports },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (err) {
    console.error("[GET /api/admin/reports] Error inesperado:", err);
    return NextResponse.json(
      { error: "Error interno consultando reportes." },
      { status: 500 }
    );
  }
}
