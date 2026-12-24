import { z } from "zod";
import {
  DISTRICTS_LAMBAYEQUE,
  parseDDMMYYYY,
  type CitizenReport,
  type FloodSeverity,
} from "@/data/mockGeoData";

export interface StoredPhotoRef {
  key: string;
  url: string;
}

export interface CitizenReportDbRow {
  id: string;
  autor: string;
  nivel: FloodSeverity;
  fecha_evento: string; // YYYY-MM-DD
  distrito_id: string;
  distrito_nombre: string;
  referencia: string;
  lng: number;
  lat: number;
  fotos: Array<StoredPhotoRef | string> | null;
  estado: "pendiente" | "aprobado" | "rechazado";
  rejection_reason?: string | null;
  created_at: string;
  reviewed_at?: string | null;
}

const VALID_DISTRICT_IDS = new Set(DISTRICTS_LAMBAYEQUE.map((d) => d.id));
const AUTOR_REGEX = /^@[a-zA-Z0-9._]{2,20}$/;

function stripControlChars(input: string): string {
  return input.replace(/[\u0000-\u001F\u007F]/g, "").trim();
}

export function ddmmyyyyToIsoDate(str: string): string | null {
  const parsed = parseDDMMYYYY(str);
  if (!parsed) return null;
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const dd = String(parsed.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function isoDateToDdmmyyyy(isoDate: string): string {
  const match = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function isNotFutureDate(ddmmyyyy: string): boolean {
  const parsed = parseDDMMYYYY(ddmmyyyy);
  if (!parsed) return false;
  // Tolerancia de +1 día por diferencia horaria UTC vs America/Lima (UTC-5)
  const maxAllowed = Date.now() + 24 * 3600 * 1000;
  return parsed.getTime() <= maxAllowed;
}

export const createReportPayloadSchema = z.object({
  autor: z
    .string()
    .trim()
    .transform((v) => (v.startsWith("@") ? v : `@${v}`))
    .refine((v) => AUTOR_REGEX.test(v), {
      message:
        "El autor debe tener entre 2 y 20 caracteres válidos (letras, números, punto o guion bajo).",
    }),
  nivel: z.enum(["tobillo", "rodilla", "cintura"], {
    message: "Nivel de agua inválido.",
  }),
  fechaEvento: z
    .string()
    .trim()
    .refine((v) => parseDDMMYYYY(v) !== null, {
      message: "Fecha del evento inválida. Usa el formato DD/MM/AAAA.",
    })
    .refine((v) => isNotFutureDate(v), {
      message: "La fecha del evento no puede estar en el futuro.",
    }),
  lng: z.coerce
    .number()
    .finite()
    .min(-80.7, "Longitud fuera de la región Lambayeque.")
    .max(-79.1, "Longitud fuera de la región Lambayeque."),
  lat: z.coerce
    .number()
    .finite()
    .min(-7.25, "Latitud fuera de la región Lambayeque.")
    .max(-5.45, "Latitud fuera de la región Lambayeque."),
  referencia: z
    .string()
    .optional()
    .default("")
    .transform((v) => stripControlChars(v).slice(0, 180)),
});

export const listReportsQuerySchema = z.object({
  range: z.enum(["todas", "48h", "mes"]).default("todas"),
  distritoId: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || VALID_DISTRICT_IDS.has(v), {
      message: "Distrito inválido.",
    }),
  limit: z.coerce.number().int().min(1).max(200).default(150),
});

export const adminListQuerySchema = z.object({
  estado: z.enum(["pendiente", "aprobado", "rechazado"]).default("pendiente"),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const moderateReportSchema = z.object({
  action: z.enum(["approve", "reject"]),
  reason: z
    .string()
    .optional()
    .transform((v) => (v ? stripControlChars(v).slice(0, 250) : undefined)),
});

export const reportIdParamSchema = z.string().uuid("ID de reporte inválido.");

export function extractStoredPhotos(
  fotos: Array<StoredPhotoRef | string> | null | undefined
): StoredPhotoRef[] {
  if (!Array.isArray(fotos)) return [];
  const result: StoredPhotoRef[] = [];
  for (const item of fotos) {
    if (typeof item === "string" && item.trim()) {
      result.push({ key: "", url: item.trim() });
    } else if (
      item &&
      typeof item === "object" &&
      typeof item.url === "string" &&
      item.url.trim()
    ) {
      result.push({
        key: typeof item.key === "string" ? item.key.trim() : "",
        url: item.url.trim(),
      });
    }
  }
  return result;
}

export function mapDbRowToCitizenReport(row: CitizenReportDbRow): CitizenReport {
  const photos = extractStoredPhotos(row.fotos).map((p) => p.url);
  return {
    id: row.id,
    autor: row.autor,
    nivel: row.nivel,
    fotos: photos,
    fechaEvento: isoDateToDdmmyyyy(row.fecha_evento),
    createdAt: row.created_at,
    distritoId: row.distrito_id,
    distritoNombre: row.distrito_nombre,
    referencia:
      row.referencia ||
      `Punto reportado (${Number(row.lat).toFixed(4)}, ${Number(row.lng).toFixed(4)})`,
    coordinates: [Number(row.lng), Number(row.lat)],
    estado: row.estado,
  };
}
