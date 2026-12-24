import { NextRequest, NextResponse } from "next/server";
import {
  AdminAuthError,
  createSupabaseAdminClient,
  requireAdminUser,
  type AuthenticatedAdmin,
} from "@/lib/supabase/server";
import { checkRateLimit } from "@/lib/rateLimit";
import { deleteR2Objects, promotePendingPhotosInR2 } from "@/lib/r2";
import {
  extractStoredPhotos,
  moderateReportSchema,
  reportIdParamSchema,
  type CitizenReportDbRow,
} from "@/lib/validation/reportSchema";

export const runtime = "nodejs";

async function authenticateAdminAndValidateId(
  request: NextRequest,
  rawId: string
): Promise<
  | { ok: true; admin: AuthenticatedAdmin; reportId: string }
  | { ok: false; response: NextResponse }
> {
  let admin: AuthenticatedAdmin;
  try {
    admin = await requireAdminUser();
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return {
        ok: false,
        response: NextResponse.json({ error: err.message }, { status: err.status }),
      };
    }
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Error verificando permisos de moderación." },
        { status: 500 }
      ),
    };
  }

  const idCheck = reportIdParamSchema.safeParse(rawId);
  if (!idCheck.success) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "ID de reporte inválido." },
        { status: 400 }
      ),
    };
  }

  try {
    const rate = await checkRateLimit({
      request,
      action: "admin_moderate",
      maxRequests: 60,
      windowSeconds: 60,
    });
    if (!rate.allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Demasiadas acciones de moderación. Espera unos segundos." },
          {
            status: 429,
            headers: { "Retry-After": String(rate.retryAfterSeconds) },
          }
        ),
      };
    }
  } catch (err) {
    console.error("[admin/reports/[id]] Error en rate-limit:", err);
  }

  return { ok: true, admin, reportId: idCheck.data };
}

/**
 * PATCH /api/admin/reports/[id]
 * - approve: mueve fotos de pending/ a approved/ en R2 y publica el reporte.
 * - reject: elimina permanentemente las fotos de R2 y marca como rechazado.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const auth = await authenticateAdminAndValidateId(request, id);
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const parsedBody = moderateReportSchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: parsedBody.error.issues[0]?.message ?? "Acción inválida." },
      { status: 400 }
    );
  }

  const { action, reason } = parsedBody.data;
  const supabase = createSupabaseAdminClient();

  const { data: existing, error: fetchError } = await supabase
    .from("citizen_reports")
    .select("id, fotos, estado")
    .eq("id", auth.reportId)
    .maybeSingle();

  if (fetchError) {
    console.error("[PATCH /api/admin/reports/[id]] Error leyendo reporte:", fetchError);
    return NextResponse.json(
      { error: "No se pudo consultar el reporte." },
      { status: 500 }
    );
  }

  if (!existing) {
    return NextResponse.json({ error: "Reporte no encontrado." }, { status: 404 });
  }

  const existingPhotos = extractStoredPhotos(
    (existing as Pick<CitizenReportDbRow, "fotos">).fotos
  );
  const nowIso = new Date().toISOString();

  if (action === "approve") {
    try {
      const promotedPhotos = await promotePendingPhotosInR2(existingPhotos);

      const { error: updateError } = await supabase
        .from("citizen_reports")
        .update({
          estado: "aprobado",
          fotos: promotedPhotos,
          rejection_reason: null,
          reviewed_at: nowIso,
          reviewed_by: auth.admin.id,
        })
        .eq("id", auth.reportId);

      if (updateError) {
        console.error("[PATCH approve] Error actualizando Supabase:", updateError);
        return NextResponse.json(
          { error: "No se pudo aprobar el reporte en la base de datos." },
          { status: 500 }
        );
      }

      await supabase.from("moderation_audit_log").insert({
        report_id: auth.reportId,
        action: "approved",
        actor_email: auth.admin.email,
        actor_id: auth.admin.id,
        reason: reason ?? null,
        deleted_r2_keys: [],
      });

      return NextResponse.json(
        { id: auth.reportId, estado: "aprobado", fotos: promotedPhotos },
        { headers: { "Cache-Control": "no-store" } }
      );
    } catch (err) {
      console.error("[PATCH approve] Error promoviendo fotos en R2:", err);
      return NextResponse.json(
        { error: "Error moviendo fotografías aprobadas en Cloudflare R2." },
        { status: 502 }
      );
    }
  }

  // action === "reject": eliminar permanentemente las fotos de R2 (Ley N.° 29733)
  const keysToDelete = existingPhotos.map((p) => p.key).filter(Boolean);
  let deletedKeys: string[] = [];

  try {
    if (keysToDelete.length > 0) {
      deletedKeys = await deleteR2Objects(keysToDelete);
    }
  } catch (err) {
    console.error("[PATCH reject] Error eliminando fotos en R2:", err);
    return NextResponse.json(
      { error: "No se pudieron eliminar las fotografías en Cloudflare R2." },
      { status: 502 }
    );
  }

  const { error: updateError } = await supabase
    .from("citizen_reports")
    .update({
      estado: "rechazado",
      fotos: [],
      rejection_reason: reason ?? null,
      reviewed_at: nowIso,
      reviewed_by: auth.admin.id,
    })
    .eq("id", auth.reportId);

  if (updateError) {
    console.error("[PATCH reject] Error actualizando Supabase:", updateError);
    return NextResponse.json(
      { error: "Las fotos fueron eliminadas, pero falló la actualización en base de datos." },
      { status: 500 }
    );
  }

  await supabase.from("moderation_audit_log").insert({
    report_id: auth.reportId,
    action: "rejected",
    actor_email: auth.admin.email,
    actor_id: auth.admin.id,
    reason: reason ?? "Rechazado en moderación",
    deleted_r2_keys: deletedKeys,
  });

  return NextResponse.json(
    { id: auth.reportId, estado: "rechazado", deletedR2Keys: deletedKeys },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * DELETE /api/admin/reports/[id]
 * Procedimiento de eliminación definitiva por Derechos ARCO (Ley N.° 29733):
 * Borra permanentemente las fotos en R2 y elimina el registro en Supabase dejando constancia en audit_log.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const auth = await authenticateAdminAndValidateId(request, id);
  if (!auth.ok) return auth.response;

  let reason = "Eliminación definitiva por solicitud ARCO";
  try {
    const body = (await request.json()) as { reason?: string };
    if (typeof body?.reason === "string" && body.reason.trim()) {
      reason = body.reason.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 250);
    }
  } catch {
    // Body opcional en DELETE
  }

  const supabase = createSupabaseAdminClient();
  const { data: existing, error: fetchError } = await supabase
    .from("citizen_reports")
    .select("id, fotos")
    .eq("id", auth.reportId)
    .maybeSingle();

  if (fetchError) {
    console.error("[DELETE /api/admin/reports/[id]] Error leyendo reporte:", fetchError);
    return NextResponse.json(
      { error: "No se pudo consultar el reporte." },
      { status: 500 }
    );
  }

  if (!existing) {
    return NextResponse.json({ error: "Reporte no encontrado." }, { status: 404 });
  }

  const keysToDelete = extractStoredPhotos(
    (existing as Pick<CitizenReportDbRow, "fotos">).fotos
  )
    .map((p) => p.key)
    .filter(Boolean);

  let deletedKeys: string[] = [];
  try {
    if (keysToDelete.length > 0) {
      deletedKeys = await deleteR2Objects(keysToDelete);
    }
  } catch (err) {
    console.error("[DELETE ARCO] Error eliminando objetos en R2:", err);
    return NextResponse.json(
      { error: "No se pudieron eliminar las fotografías en Cloudflare R2." },
      { status: 502 }
    );
  }

  const { error: deleteError } = await supabase
    .from("citizen_reports")
    .delete()
    .eq("id", auth.reportId);

  if (deleteError) {
    console.error("[DELETE ARCO] Error eliminando registro en Supabase:", deleteError);
    return NextResponse.json(
      { error: "No se pudo eliminar el registro en base de datos." },
      { status: 500 }
    );
  }

  await supabase.from("moderation_audit_log").insert({
    report_id: auth.reportId,
    action: "arco_deleted",
    actor_email: auth.admin.email,
    actor_id: auth.admin.id,
    reason,
    deleted_r2_keys: deletedKeys,
  });

  return NextResponse.json(
    { id: auth.reportId, deleted: true, deletedR2Keys: deletedKeys },
    { headers: { "Cache-Control": "no-store" } }
  );
}
