import {
  DISTRICT_SPATIAL_ANCHORS,
  REAL_DISTRICTS_LAMBAYEQUE,
  SIGRID_CRITICAL_SECTORS,
} from "./realDistricts.generated";

export interface ExposedElements {
  viviendas: number;
  colegios: number;
  hospitales: number;
}

export interface District {
  id: string;
  name: string;
  province: string;
  coordinates: [number, number]; // [lng, lat]
  zoom: number;
  exposed: ExposedElements;
  totals?: ExposedElements;
}

export interface StreetSearchItem {
  id: string;
  name: string;
  districtId: string;
  districtName: string;
  coordinates: [number, number];
  zoom: number;
  subtitle?: string;
}

/**
 * Categorías de nivel de agua (sin iconos):
 * - tobillo (amarillo)
 * - rodilla (naranja / durazno)
 * - cintura (rojo / coral — "Cintura+")
 */
export type FloodSeverity = "tobillo" | "rodilla" | "cintura";

export type ReportDateRange = "todas" | "48h" | "mes";
export type BitacoraDateFilter = "todas" | "anio" | "mes";

export interface CitizenReport {
  id: string;
  autor?: string; // opcional; cuando existe siempre comienza con "@"
  nivel: FloodSeverity;
  fotos: string[]; // 0 a 3 fotos máximo (opcional)
  fechaEvento: string; // DD/MM/AAAA (obligatorio)
  createdAt: string; // ISO timestamp
  distritoId: string;
  distritoNombre: string;
  referencia: string;
  coordinates: [number, number]; // [lng, lat]
  estado?: "pendiente" | "aprobado" | "rechazado";
}

/**
 * Todos los 38 distritos reales de Lambayeque con elementos expuestos calculados
 * mediante intersección espacial entre capas oficiales SIGRID (CENEPRED) y GORE 2017.
 */
export const DISTRICTS_LAMBAYEQUE: District[] = REAL_DISTRICTS_LAMBAYEQUE;

const CORE_URBAN_STREETS: StreetSearchItem[] = [
  {
    id: "st-balta",
    name: "Av. José Balta (Mercado Modelo)",
    districtId: "chiclayo",
    districtName: "Chiclayo",
    coordinates: [-79.8404, -6.7668],
    zoom: 15.5,
  },
  {
    id: "st-bolognesi",
    name: "Av. Francisco Bolognesi",
    districtId: "chiclayo",
    districtName: "Chiclayo",
    coordinates: [-79.8452, -6.7755],
    zoom: 15.5,
  },
  {
    id: "st-saenz-pena",
    name: "Av. Sáenz Peña",
    districtId: "chiclayo",
    districtName: "Chiclayo",
    coordinates: [-79.8332, -6.7706],
    zoom: 15.5,
  },
  {
    id: "st-elias-aguirre",
    name: "Calle Elías Aguirre (Parque Principal)",
    districtId: "chiclayo",
    districtName: "Chiclayo",
    coordinates: [-79.8401, -6.7717],
    zoom: 16,
  },
  {
    id: "st-santa-victoria",
    name: "Av. Libertad — Urb. Santa Victoria",
    districtId: "chiclayo",
    districtName: "Chiclayo",
    coordinates: [-79.8432, -6.7824],
    zoom: 15.5,
  },
  {
    id: "st-luis-gonzales",
    name: "Av. Luis Gonzales",
    districtId: "chiclayo",
    districtName: "Chiclayo",
    coordinates: [-79.8396, -6.7734],
    zoom: 15.5,
  },
  {
    id: "st-cois",
    name: "Av. José Leonardo Ortiz — Acequia Cois",
    districtId: "jose-leonardo-ortiz",
    districtName: "José Leonardo Ortiz",
    coordinates: [-79.8414, -6.7511],
    zoom: 15.5,
  },
  {
    id: "st-dorado-jlo",
    name: "Av. El Dorado — José Leonardo Ortiz",
    districtId: "jose-leonardo-ortiz",
    districtName: "José Leonardo Ortiz",
    coordinates: [-79.8465, -6.7568],
    zoom: 15.5,
  },
  {
    id: "st-incas",
    name: "Av. Los Incas",
    districtId: "la-victoria",
    districtName: "La Victoria",
    coordinates: [-79.8328, -6.7918],
    zoom: 15.5,
  },
  {
    id: "st-chinchaysuyo",
    name: "Av. Chinchaysuyo — La Victoria",
    districtId: "la-victoria",
    districtName: "La Victoria",
    coordinates: [-79.8421, -6.7952],
    zoom: 15.5,
  },
  {
    id: "st-malecon-pimentel",
    name: "Malecón Seoane — Pimentel",
    districtId: "pimentel",
    districtName: "Pimentel",
    coordinates: [-79.9348, -6.8364],
    zoom: 15.5,
  },
  {
    id: "st-ramon-castilla-lamb",
    name: "Av. Ramón Castilla — Lambayeque",
    districtId: "lambayeque",
    districtName: "Lambayeque",
    coordinates: [-79.9068, -6.7037],
    zoom: 15.5,
  },
];

export const STREETS_LAMBAYEQUE: StreetSearchItem[] = [
  ...CORE_URBAN_STREETS,
  ...SIGRID_CRITICAL_SECTORS,
];

export const SEVERITY_META: Record<
  FloodSeverity,
  {
    label: string;
    color: string;
    textColorClass: string;
    pillBg: string;
    pillActiveBg: string;
    dotColor: string;
    ringColor: string;
  }
> = {
  tobillo: {
    label: "Tobillo",
    color: "#eab308",
    textColorClass: "text-amber-700",
    pillBg: "rgba(254, 240, 138, 0.78)",
    pillActiveBg: "rgba(250, 204, 21, 0.94)",
    dotColor: "#facc15",
    ringColor: "rgba(234, 179, 8, 0.36)",
  },
  rodilla: {
    label: "Rodilla",
    color: "#f97316",
    textColorClass: "text-orange-600",
    pillBg: "rgba(254, 215, 170, 0.82)",
    pillActiveBg: "rgba(251, 146, 60, 0.94)",
    dotColor: "#f97316",
    ringColor: "rgba(249, 115, 22, 0.36)",
  },
  cintura: {
    label: "Cintura+",
    color: "#ef4444",
    textColorClass: "text-rose-600",
    pillBg: "rgba(254, 202, 202, 0.84)",
    pillActiveBg: "rgba(248, 113, 113, 0.95)",
    dotColor: "#ef4444",
    ringColor: "rgba(239, 68, 68, 0.42)",
  },
};

/**
 * Detección precisa del distrito real entre los 38 distritos de Lambayeque
 * usando 2,298 anclas espaciales de manzanas urbanas y centros poblados SIGRID.
 */
export function findNearestDistrict(lng: number, lat: number): District {
  let bestIdx = 0;
  let minDistSq = Infinity;

  for (let i = 0; i < DISTRICT_SPATIAL_ANCHORS.length; i++) {
    const anchor = DISTRICT_SPATIAL_ANCHORS[i];
    const dlng = anchor[0] - lng;
    const dlat = anchor[1] - lat;
    const distSq = dlng * dlng + dlat * dlat;
    if (distSq < minDistSq) {
      minDistSq = distSq;
      bestIdx = anchor[2];
    }
  }

  return DISTRICTS_LAMBAYEQUE[bestIdx] ?? DISTRICTS_LAMBAYEQUE[0];
}

export const FALLBACK_FLOOD_PHOTO =
  "data:image/svg+xml;charset=UTF-8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420" viewBox="0 0 600 420">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#475569"/>
          <stop offset="55%" stop-color="#94a3b8"/>
          <stop offset="100%" stop-color="#e2e8f0"/>
        </linearGradient>
        <linearGradient id="water" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#06b6d4" stop-opacity="0.78"/>
          <stop offset="100%" stop-color="#0f172a" stop-opacity="0.88"/>
        </linearGradient>
      </defs>
      <rect width="600" height="240" fill="url(#sky)"/>
      <rect y="220" width="600" height="200" fill="url(#water)"/>
      <path d="M0 250 Q150 236 300 250 T600 250 L600 272 Q450 258 300 272 T0 272 Z" fill="#ffffff" fill-opacity="0.22"/>
      <path d="M0 300 Q150 288 300 300 T600 300 L600 318 Q450 306 300 318 T0 318 Z" fill="#ffffff" fill-opacity="0.16"/>
    </svg>`
  );

export function formatDateDDMMYYYY(date: Date): string {
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const yyyy = date.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function parseDDMMYYYY(str: string): Date | null {
  const match = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1980 || year > 2100) {
    return null;
  }
  const candidate = new Date(year, month - 1, day, 12, 0, 0);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate;
}

/**
 * Catálogo inicial vacío: los reportes mostrados en el mapa y la bitácora
 * provienen únicamente de Supabase (reportes ciudadanos reales aprobados).
 */
export const INITIAL_CITIZEN_REPORTS: CitizenReport[] = [];

export function filterReportsByMapRange(
  reports: CitizenReport[],
  range: ReportDateRange
): CitizenReport[] {
  if (range === "todas") return reports;
  const currentMs = Date.now();
  const limitMs =
    range === "48h" ? 48 * 3600 * 1000 : 30 * 24 * 3600 * 1000;
  return reports.filter((r) => {
    const parsed = parseDDMMYYYY(r.fechaEvento);
    const ts = parsed ? parsed.getTime() : new Date(r.createdAt).getTime();
    return currentMs - ts <= limitMs;
  });
}

export function filterReportsByBitacora(
  reports: CitizenReport[],
  districtId: string,
  filter: BitacoraDateFilter
): CitizenReport[] {
  // Bitácora muestra únicamente reportes con fotografías del distrito consultado
  const byDistrict = reports.filter(
    (r) => r.distritoId === districtId && r.fotos.length > 0
  );
  const current = new Date();
  const currentYear = current.getFullYear();
  const currentMonth = current.getMonth();

  return byDistrict.filter((r) => {
    if (filter === "todas") return true;
    const parsed = parseDDMMYYYY(r.fechaEvento) ?? new Date(r.createdAt);
    if (filter === "anio") {
      return parsed.getFullYear() === currentYear;
    }
    return (
      parsed.getFullYear() === currentYear &&
      parsed.getMonth() === currentMonth
    );
  });
}

export function getReportYear(report: CitizenReport): number {
  const parsed = parseDDMMYYYY(report.fechaEvento);
  if (parsed) return parsed.getFullYear();
  return new Date(report.createdAt).getFullYear();
}
