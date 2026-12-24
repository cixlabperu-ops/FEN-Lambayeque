"use client";

import { motion } from "framer-motion";
import {
  AlertTriangle,
  Cross,
  GraduationCap,
  Home,
  MapPin,
  Waves,
} from "lucide-react";

export type HazardLevelKey = "medio" | "alto" | "muy_alto";

export type ExposedFeatureDetail =
  | {
      kind: "zona";
      id: string;
      label: string;
      origen: string;
      distrito: string;
      viviendas: number;
      poblacion: number;
      manzanas: number;
      colegios: number;
      hospitales: number;
    }
  | {
      kind: "colegio";
      id: string;
      nombre: string;
      distrito: string;
      direccion: string;
      alumnos: number;
      docentes: number;
      origenZona: string;
    }
  | {
      kind: "hospital";
      id: string;
      nombre: string;
      distrito: string;
      direccion: string;
      categoria: string;
      institucion: string;
      internamiento: boolean;
      origenZona: string;
    }
  | {
      kind: "peligro";
      id: string;
      nivel: HazardLevelKey;
      distrito: string;
      lugar: string;
      origen: "sigrid_exposicion" | "sigrid_huellas";
      tipoInundacion: string;
      fuente: string;
      alsoFlooded2017: boolean;
    }
  | {
      kind: "gore2017";
      id: string;
      zoneNumber: number;
      areaHa: number;
      distrito: string;
      overlappingHazard?: HazardLevelKey;
    };

interface ExposedDetailCardProps {
  item: ExposedFeatureDetail;
  onClose: () => void;
}

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.34,
};

const HAZARD_META: Record<
  HazardLevelKey,
  {
    label: string;
    colorName: string;
    hex: string;
    badgeBg: string;
    badgeText: string;
    meaning: string;
  }
> = {
  medio: {
    label: "Peligro Medio",
    colorName: "Amarillo",
    hex: "#eab308",
    badgeBg: "rgba(254, 240, 138, 0.82)",
    badgeText: "text-amber-900",
    meaning:
      "Susceptibilidad moderada a encharcamientos o escorrentía superficial durante lluvias prolongadas.",
  },
  alto: {
    label: "Peligro Alto",
    colorName: "Naranja",
    hex: "#f59e0b",
    badgeBg: "rgba(254, 215, 170, 0.85)",
    badgeText: "text-orange-900",
    meaning:
      "Zona con alta exposición a acumulación de agua (aniegos urbanos) o saturación del drenaje ante lluvias intensas.",
  },
  muy_alto: {
    label: "Peligro Muy Alto",
    colorName: "Rojo",
    hex: "#ef4444",
    badgeBg: "rgba(254, 202, 202, 0.88)",
    badgeText: "text-rose-900",
    meaning:
      "Zona crítica con probabilidad de aniego profundo o desborde severo. Riesgo elevado para viviendas de adobe/quincha y tránsito.",
  },
};

const HAZARD_SCALE_ORDER: { key: HazardLevelKey; short: string; color: string }[] = [
  { key: "medio", short: "Medio", color: "#fde047" },
  { key: "alto", short: "Alto", color: "#f59e0b" },
  { key: "muy_alto", short: "Muy alto", color: "#ef4444" },
];

/**
 * Tarjeta flotante Liquid Glass para inspeccionar zonas de peligro (CENEPRED),
 * zonas inundadas 2017 (GORE), grupos de viviendas, colegios o establecimientos de salud.
 * Sin botón "X": se cierra al tocar fuera.
 */
export default function ExposedDetailCard({
  item,
  onClose,
}: ExposedDetailCardProps) {
  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        onPointerDown={onClose}
        aria-hidden="true"
        className="fixed inset-0 z-30 bg-slate-950/10 backdrop-blur-[1.5px]"
      />

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.94 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.94 }}
        transition={APPLE_SPRING}
        style={{
          bottom: "calc(max(16px, env(safe-area-inset-bottom) + 10px) + 78px)",
        }}
        className="fixed left-5 right-5 z-35 max-w-[356px] mx-auto"
      >
        <div className="liquid-glass-card rounded-[28px] p-4 max-h-[calc(100dvh-180px)] overflow-y-auto no-scrollbar">
          {/* 1. ZONA DE PELIGRO CENEPRED (explicación de color + contexto útil) */}
          {item.kind === "peligro" && (() => {
            const meta = HAZARD_META[item.nivel];
            return (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className="w-10 h-10 rounded-2xl text-white flex items-center justify-center shrink-0 shadow-sm"
                      style={{ backgroundColor: meta.hex }}
                    >
                      <AlertTriangle className="w-5 h-5" strokeWidth={2.3} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold ${meta.badgeText}`}
                          style={{ backgroundColor: meta.badgeBg }}
                        >
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: meta.hex }}
                          />
                          {meta.label} ({meta.colorName})
                        </span>
                      </div>
                      <h3 className="type-heading text-[16px] font-extrabold text-slate-950 leading-snug mt-1">
                        {item.distrito}
                      </h3>
                      {item.lugar && (
                        <p className="text-[12px] font-semibold text-slate-600 leading-tight mt-0.5">
                          {item.lugar}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Escala visual de colores para que se entienda de inmediato */}
                <div className="liquid-glass-well rounded-[16px] p-2.5">
                  <p className="type-caption text-[10.5px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Escala de colores · Peligro de inundación
                  </p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {HAZARD_SCALE_ORDER.map((step) => {
                      const active = step.key === item.nivel;
                      return (
                        <div
                          key={step.key}
                          className={`rounded-full px-2 py-1 flex items-center justify-center gap-1.5 text-[11.5px] transition-all ${
                            active
                              ? "bg-white font-extrabold text-slate-950 shadow-xs ring-2 ring-slate-900/80"
                              : "bg-white/40 font-semibold text-slate-600"
                          }`}
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/10"
                            style={{ backgroundColor: step.color }}
                          />
                          <span>{step.short}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Explicación ciudadana del color */}
                <p className="text-[12.5px] font-medium text-slate-800 leading-snug">
                  {meta.meaning}
                </p>

                {/* Contexto técnico adicional */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full bg-slate-900/6 text-[11px] font-bold text-slate-700">
                    {item.origen === "sigrid_exposicion"
                      ? "Área de exposición urbana"
                      : "Huella de susceptibilidad fluvial"}
                  </span>
                  {item.tipoInundacion && (
                    <span className="px-2.5 py-0.5 rounded-full bg-slate-900/6 text-[11px] font-bold text-slate-700">
                      Tipo: {item.tipoInundacion}
                    </span>
                  )}
                  {item.alsoFlooded2017 && (
                    <span className="px-2.5 py-0.5 rounded-full bg-indigo-600/12 text-[11px] font-bold text-indigo-800">
                      También se inundó en 2017
                    </span>
                  )}
                </div>

                <p className="type-caption text-[11px] font-semibold text-slate-500 leading-snug">
                  Fuente: {item.fuente}
                </p>
              </div>
            );
          })()}

          {/* 2. ZONA INUNDADA 2017 (GORE LAMBAYEQUE) */}
          {item.kind === "gore2017" && (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Waves className="w-5 h-5" strokeWidth={2.2} />
                </div>
                <div className="min-w-0">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-cyan-500/15 text-indigo-900 text-[11px] font-extrabold">
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{
                        background:
                          "linear-gradient(135deg, #06b6d4 0%, #4f46e5 100%)",
                      }}
                    />
                    Zona inundada · Febrero 2017
                  </span>
                  <h3 className="type-heading text-[16px] font-extrabold text-slate-950 leading-snug mt-1">
                    {item.distrito}
                  </h3>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="liquid-glass-well rounded-[16px] py-2.5 px-3">
                  <p className="text-[11px] font-semibold text-slate-500">
                    Extensión anegada
                  </p>
                  <p className="text-[16px] font-black text-slate-950 tabular-nums mt-0.5">
                    {item.areaHa >= 1
                      ? `${item.areaHa.toLocaleString("es-PE")} ha`
                      : `${Math.round(item.areaHa * 10000).toLocaleString("es-PE")} m²`}
                  </p>
                </div>
                <div className="liquid-glass-well rounded-[16px] py-2.5 px-3">
                  <p className="text-[11px] font-semibold text-slate-500">
                    Toma aérea
                  </p>
                  <p className="text-[15px] font-black text-slate-950 mt-0.5">
                    08/02/2017
                  </p>
                </div>
              </div>

              <div className="liquid-glass-well rounded-[16px] px-3 py-2.5 space-y-1.5">
                <p className="text-[12px] font-semibold text-slate-800 leading-snug">
                  Los tonos de <span className="text-cyan-700 font-bold">cian</span> a{" "}
                  <span className="text-indigo-700 font-bold">azul índigo</span>{" "}
                  indican mayor extensión del bolson de agua persistente a los{" "}
                  <strong>6 días</strong> de la tormenta.
                </p>
                <p className="text-[11.5px] font-medium text-slate-600 leading-snug">
                  Nota: que una calle vecina no figure pintada no garantiza que sea
                  segura; pudo haberse inundado y drenado antes del vuelo aéreo.
                </p>
              </div>

              {item.overlappingHazard && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/18 text-[11px] font-bold text-amber-900">
                    Coincide con {HAZARD_META[item.overlappingHazard].label} CENEPRED
                  </span>
                </div>
              )}

              <p className="type-caption text-[11px] font-semibold text-slate-500">
                Fuente: Gobierno Regional de Lambayeque — OPDT (Polígono #{item.zoneNumber})
              </p>
            </div>
          )}

          {/* 3. VIVIENDAS AGRUPADAS EN ZONA INUNDABLE */}
          {item.kind === "zona" && (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Home className="w-5 h-5" strokeWidth={2.2} />
                </div>
                <div className="min-w-0">
                  <p className="type-caption text-[11px] font-bold uppercase tracking-wider text-teal-800">
                    Viviendas agrupadas en zona inundable
                  </p>
                  <h3 className="type-heading text-[16px] font-extrabold text-slate-950 leading-snug mt-0.5">
                    {item.distrito}
                  </h3>
                  <p className="text-[12px] font-medium text-slate-600 leading-tight mt-0.5 truncate">
                    {item.label}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="liquid-glass-well rounded-[16px] py-2.5 px-2 text-center">
                  <p className="text-[18px] font-black text-slate-950 tabular-nums leading-tight">
                    {item.viviendas.toLocaleString("es-PE")}
                  </p>
                  <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                    viviendas
                  </p>
                </div>
                <div className="liquid-glass-well rounded-[16px] py-2.5 px-2 text-center">
                  <p className="text-[18px] font-black text-slate-950 tabular-nums leading-tight">
                    {item.poblacion.toLocaleString("es-PE")}
                  </p>
                  <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                    habitantes
                  </p>
                </div>
                <div className="liquid-glass-well rounded-[16px] py-2.5 px-2 text-center">
                  <p className="text-[18px] font-black text-slate-950 tabular-nums leading-tight">
                    {item.manzanas}
                  </p>
                  <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                    manzanas
                  </p>
                </div>
              </div>

              {(item.colegios > 0 || item.hospitales > 0) && (
                <div className="flex items-center gap-2 flex-wrap pt-0.5">
                  {item.colegios > 0 && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-600/12 text-blue-800 text-[12px] font-bold">
                      <span className="w-2 h-2 rounded-full bg-blue-600" />
                      {item.colegios}{" "}
                      {item.colegios === 1
                        ? "inst. educativa"
                        : "inst. educativas"}
                    </span>
                  )}
                  {item.hospitales > 0 && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-600/12 text-rose-800 text-[12px] font-bold">
                      <span className="w-2 h-2 rounded-full bg-rose-600" />
                      {item.hospitales}{" "}
                      {item.hospitales === 1
                        ? "estab. de salud"
                        : "estab. de salud"}
                    </span>
                  )}
                </div>
              )}

              <p className="type-caption text-[11px] font-semibold text-slate-500">
                Cruce espacial: {item.origen} · Manzanas INEI (en SIGRID)
              </p>
            </div>
          )}

          {/* 4. COLEGIO EN ZONA EXPUESTA */}
          {item.kind === "colegio" && (
            <div className="space-y-2.5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <GraduationCap className="w-5 h-5" strokeWidth={2.2} />
                </div>
                <div className="min-w-0">
                  <p className="type-caption text-[11px] font-bold uppercase tracking-wider text-blue-700">
                    Institución educativa expuesta
                  </p>
                  <h3 className="type-heading text-[16px] font-extrabold text-slate-950 leading-snug mt-0.5">
                    {item.nombre}
                  </h3>
                </div>
              </div>

              <div className="liquid-glass-well rounded-[16px] px-3 py-2.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800">
                  <MapPin className="w-3.5 h-3.5 text-blue-600 shrink-0" strokeWidth={2.2} />
                  <span className="truncate">
                    {item.distrito}
                    {item.direccion ? ` · ${item.direccion}` : ""}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[12px] font-bold text-slate-700 pt-0.5">
                  <span>{item.alumnos.toLocaleString("es-PE")} alumnos</span>
                  <span className="text-slate-400">·</span>
                  <span>{item.docentes} docentes</span>
                </div>
              </div>

              <p className="type-caption text-[11px] font-semibold text-slate-500">
                Fuente: MINEDU ESCALE / SIGRID ({item.origenZona})
              </p>
            </div>
          )}

          {/* 5. HOSPITAL / ESTABLECIMIENTO DE SALUD EN ZONA EXPUESTA */}
          {item.kind === "hospital" && (
            <div className="space-y-2.5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Cross className="w-5 h-5" strokeWidth={2.4} />
                </div>
                <div className="min-w-0">
                  <p className="type-caption text-[11px] font-bold uppercase tracking-wider text-rose-700">
                    {item.internamiento
                      ? "Establecimiento de salud con internamiento"
                      : "Establecimiento de salud expuesto"}
                  </p>
                  <h3 className="type-heading text-[16px] font-extrabold text-slate-950 leading-snug mt-0.5">
                    {item.nombre}
                  </h3>
                </div>
              </div>

              <div className="liquid-glass-well rounded-[16px] px-3 py-2.5 space-y-1">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-800">
                  <MapPin className="w-3.5 h-3.5 text-rose-600 shrink-0" strokeWidth={2.2} />
                  <span className="truncate">
                    {item.distrito}
                    {item.direccion ? ` · ${item.direccion}` : ""}
                  </span>
                </div>
                <p className="text-[12px] font-bold text-slate-700 pt-0.5">
                  {item.categoria}
                  {item.institucion ? ` · ${item.institucion}` : ""}
                </p>
              </div>

              <p className="type-caption text-[11px] font-semibold text-slate-500">
                Fuente: MINSA RENIPRESS / SIGRID ({item.origenZona})
              </p>
            </div>
          )}
        </div>
      </motion.div>
    </>
  );
}
