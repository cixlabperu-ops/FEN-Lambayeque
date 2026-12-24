import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { findNearestDistrict } from "@/data/mockGeoData";
import {
  createSupabaseAdminClient,
  createSupabasePublicServerClient,
} from "@/lib/supabase/server";
import { verifyTurnstileToken } from "@/lib/turnstile";
import { checkRateLimit, extractClientIp } from "@/lib/rateLimit";
import {
  ImageValidationError,
  MAX_PHOTOS_PER_REPORT,
  sanitizeAndOptimizePhoto,
} from "@/lib/imageValidation";
import { deleteR2Objects, uploadReportPhotoToR2 } from "@/lib/r2";
import {
  createReportPayloadSchema,
  ddmmyyyyToIsoDate,
  listReportsQuerySchema,
  mapDbRowToCitizenReport,
  type CitizenReportDbRow,
  type StoredPhotoRef,
} from "@/lib/validation/reportSchema";

export const runtime = "nodejs";

const PUBLIC_REPORT_COLUMNS =
  "id, autor, nivel, fecha_evento, distrito_id, distrito_nombre, referencia, lng, lat, fotos, estado, created_at";

export async function GET(request: NextRequest) {
  const parsedQuery = listReportsQuerySchema.safeParse({
    range: request.nextUrl.searchParams.get("range") ?? undefined,
    distritoId: request.nextUrl.searchParams.get("distritoId") ?? undefined,
    limit: request.nextUrl.searchParams.get("limit") ?? undefined,
  });

  if (!parsedQuery.success) {
    return NextResponse.json(
      { error: parsedQuery.error.issues[0]?.message ?? "Parámetros inválidos." },
      { status: 400 }
    );
  }

  const { range, distritoId, limit } = parsedQuery.data;

  try {
    const supabase = createSupabasePublicServerClient();
    let query = supabase
      .from("citizen_reports")
      .select(PUBLIC_REPORT_COLUMNS)
      .eq("estado", "aprobado")
      .order("fecha_evento", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);

    if (distritoId) {
      query = query.eq("distrito_id", distritoId);
    }

    if (range === "48h" || range === "mes") {
      const daysBack = range === "48h" ? 2 : 30;
      const cutoff = new Date(Date.now() - daysBack * 24 * 3600 * 1000);
      const isoCutoff = cutoff.toISOString().slice(0, 10);
      query = query.gte("fecha_evento", isoCutoff);
    }

    const { data, error } = await query;

    if (error) {
      console.error("[GET /api/reports] Error consultando Supabase:", error);
      return NextResponse.json(
        { error: "No se pudieron cargar los reportes ciudadanos." },
        { status: 503 }
      );
    }

    const reports = ((data ?? []) as CitizenReportDbRow[]).map(
      mapDbRowToCitizenReport
    );

    return NextResponse.json(
      { reports },
      {
        headers: {
          "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
        },
      }
    );
  } catch (err) {
    console.error("[GET /api/reports] Error inesperado:", err);
    return NextResponse.json(
      { error: "Servicio de reportes no disponible temporalmente." },
      { status: 503 }
    );
  }
}

/**
 * POST /api/reports (multipart/form-data)
 * Orden estricto de defensa:
 * 1. Verificación de Cloudflare Turnstile (modo Invisible)
 * 2. Rate-limit atómico en Postgres (IP hasheada con salt + purga 24h)
 * 3. Validación Zod + cálculo server-side de distrito
 * 4. Validación de magic bytes + sharp().rotate() (elimina EXIF) + subida a R2 (pending/)
 * 5. Inserción en Supabase con estado='pendiente' + rollback automático en R2 si falla
 */
export async function POST(request: NextRequest) {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Formato de envío inválido. Se esperaba multipart/form-data." },
      { status: 400 }
    );
  }

  // PASO 1: Verificar token de Cloudflare Turnstile primero (cero consumo de DB/CPU/R2 si falla)
  const clientIp = extractClientIp(request);
  const turnstileToken = formData.get("turnstileToken");
  const turnstileResult = await verifyTurnstileToken(
    typeof turnstileToken === "string" ? turnstileToken : null,
    clientIp
  );

  if (!turnstileResult.ok) {
    return NextResponse.json(
      { error: turnstileResult.error ?? "Verificación de seguridad inválida." },
      { status: 403 }
    );
  }

  // PASO 2: Rate-limiting atómico en Postgres (IP hasheada SHA-256 + salt)
  let ipHash: string;
  try {
    const rate = await checkRateLimit({
      request,
      action: "report_submit",
      maxRequests: 5,
      windowSeconds: 3600,
    });
    ipHash = rate.ipHash;

    if (!rate.allowed) {
      return NextResponse.json(
        {
          error:
            "Has alcanzado el límite temporal de envíos (5 por hora). Intenta nuevamente más tarde.",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rate.retryAfterSeconds),
          },
        }
      );
    }
  } catch (err) {
    console.error("[POST /api/reports] Fallo en rate-limit:", err);
    return NextResponse.json(
      { error: "Servicio temporalmente ocupado. Intenta en unos segundos." },
      { status: 503 }
    );
  }

  // PASO 3: Validación estricta Zod del payload y cantidad de fotos
  const rawPayload = {
    autor: String(formData.get("autor") ?? ""),
    nivel: String(formData.get("nivel") ?? ""),
    fechaEvento: String(formData.get("fechaEvento") ?? ""),
    lng: formData.get("lng"),
    lat: formData.get("lat"),
    referencia:
      typeof formData.get("referencia") === "string"
        ? String(formData.get("referencia"))
        : "",
  };

  const parsed = createReportPayloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Datos del reporte inválidos." },
      { status: 400 }
    );
  }

  const rawFiles = formData
    .getAll("photos")
    .filter((entry): entry is File => entry instanceof File && entry.size > 0);

  if (rawFiles.length === 0 || rawFiles.length > MAX_PHOTOS_PER_REPORT) {
    return NextResponse.json(
      {
        error: `Debes adjuntar entre 1 y ${MAX_PHOTOS_PER_REPORT} fotografías válidas.`,
      },
      { status: 400 }
    );
  }

  const isoFechaEvento = ddmmyyyyToIsoDate(parsed.data.fechaEvento);
  if (!isoFechaEvento) {
    return NextResponse.json(
      { error: "Fecha del evento inválida." },
      { status: 400 }
    );
  }

  // PASO 4: Validar magic bytes + sharp().rotate() (elimina EXIF) y subir a Cloudflare R2 en paralelo
  let sanitizedImages: Array<{
    buffer: Buffer;
    contentType: string;
    extension: string;
  }>;

  try {
    sanitizedImages = await Promise.all(
      rawFiles.map((file) => sanitizeAndOptimizePhoto(file))
    );
  } catch (err) {
    if (err instanceof ImageValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[POST /api/reports] Error validando imágenes:", err);
    return NextResponse.json(
      { error: "No se pudieron procesar las fotografías adjuntas." },
      { status: 400 }
    );
  }

  const reportId = crypto.randomUUID();
  const uploadSettled = await Promise.allSettled(
    sanitizedImages.map((img, idx) =>
      uploadReportPhotoToR2({
        key: `reports/pending/${reportId}/${idx + 1}.${img.extension}`,
        buffer: img.buffer,
        contentType: img.contentType,
      })
    )
  );

  const uploadedPhotos: StoredPhotoRef[] = [];
  let uploadFailed = false;
  for (const res of uploadSettled) {
    if (res.status === "fulfilled") {
      uploadedPhotos.push(res.value);
    } else {
      uploadFailed = true;
      console.error("[POST /api/reports] Error subiendo foto a R2:", res.reason);
    }
  }

  if (uploadFailed) {
    if (uploadedPhotos.length > 0) {
      await deleteR2Objects(uploadedPhotos.map((p) => p.key)).catch((rbErr) => {
        console.error("[POST /api/reports] Error en rollback R2:", rbErr);
      });
    }
    return NextResponse.json(
      { error: "No se pudieron almacenar las fotografías. Intenta nuevamente." },
      { status: 502 }
    );
  }

  // PASO 5: Inserción en Supabase con distrito calculado en servidor y rollback R2 si falla
  const { autor, nivel, lng, lat, referencia } = parsed.data;
  const detectedDistrict = findNearestDistrict(lng, lat);
  const cleanReferencia =
    referencia || `Punto reportado (${lat.toFixed(4)}, ${lng.toFixed(4)})`;

  try {
    const admin = createSupabaseAdminClient();
    const { error: insertError } = await admin.from("citizen_reports").insert({
      id: reportId,
      autor,
      nivel,
      fecha_evento: isoFechaEvento,
      distrito_id: detectedDistrict.id,
      distrito_nombre: detectedDistrict.name,
      referencia: cleanReferencia,
      lng,
      lat,
      fotos: uploadedPhotos,
      estado: "pendiente",
      ip_hash: ipHash,
    });

    if (insertError) {
      console.error("[POST /api/reports] Error insertando en Supabase:", insertError);
      await deleteR2Objects(uploadedPhotos.map((p) => p.key)).catch((rbErr) => {
        console.error("[POST /api/reports] Error en rollback R2 tras fallo DB:", rbErr);
      });
      return NextResponse.json(
        { error: "No se pudo guardar tu reporte. Intenta nuevamente." },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        id: reportId,
        estado: "pendiente",
        message: "Reporte enviado. Se publicará en el mapa tras revisión manual.",
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/reports] Error inesperado guardando reporte:", err);
    await deleteR2Objects(uploadedPhotos.map((p) => p.key)).catch((rbErr) => {
      console.error("[POST /api/reports] Error en rollback R2:", rbErr);
    });
    return NextResponse.json(
      { error: "Ocurrió un error interno al guardar el reporte." },
      { status: 500 }
    );
  }
}
