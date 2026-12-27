"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Check, Info } from "lucide-react";
import type { LayerVisibility } from "./FloodMap";
import type { ReportDateRange } from "@/data/mockGeoData";

interface LayersModalProps {
  layers: LayerVisibility;
  reportRange: ReportDateRange;
  reportsMatchedCount: number;
  onToggleLayer: (key: keyof LayerVisibility) => void;
  onChangeReportRange: (range: ReportDateRange) => void;
  onClose: () => void;
}

const DATE_RANGES: { id: ReportDateRange; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "48h", label: "48 horas" },
  { id: "mes", label: "Mes" },
];

const LAYER_INFO_ITEMS = [
  {
    id: "peligro",
    title: "Peligro de inundación",
    summary:
      "Huellas de susceptibilidad (medio, alto y muy alto) y áreas de exposición urbana ante lluvias intensas en los 38 distritos de Lambayeque.",
    source: "CENEPRED — SIGRID Lambayeque (PMTiles)",
    dotStyle: {
      background: "linear-gradient(135deg, #fbbf24 0%, #f59e0b 45%, #ef4444 100%)",
    },
  },
  {
    id: "inundadas2017",
    title: "Zonas inundadas 2017 (solo Chiclayo)",
    summary:
      "Disponible solo para Chiclayo Conurbado. Zonas de empozamiento persistente registradas el 08/02/2017 (6 días post-evento). Capa referencial histórica.",
    source: "Gobierno Regional de Lambayeque — OPDT (2017)",
    dotStyle: {
      background: "linear-gradient(135deg, #06b6d4 0%, #4f46e5 100%)",
    },
  },
  {
    id: "elementosExpuestos",
    title: "Elementos expuestos",
    summary:
      "Viviendas en zonas inundables (manzanas en verde), instituciones educativas (azul) y establecimientos de salud (cruz roja).",
    source: "CENEPRED — SIGRID (INEI, MINEDU ESCALE, MINSA RENIPRESS)",
    dotStyle: {
      background: "linear-gradient(135deg, #0d9488 0%, #2563eb 52%, #e11d48 100%)",
    },
  },
  {
    id: "reportes",
    title: "Reportes",
    summary:
      "Puntos colaborativos con nivel de agua, fecha y evidencia fotográfica compartida por ciudadanos.",
    source: "Comunidad / Reportes ciudadanos",
    dotStyle: {
      background: "linear-gradient(135deg, #facc15 0%, #f97316 50%, #ef4444 100%)",
    },
  },
];

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.34,
};

export default function LayersModal({
  layers,
  reportRange,
  reportsMatchedCount,
  onToggleLayer,
  onChangeReportRange,
  onClose,
}: LayersModalProps) {
  const [showInfo, setShowInfo] = useState(false);

  return (
    <>
      {/* Click outside closes card (no X button) */}
      <div
        onPointerDown={onClose}
        aria-hidden="true"
        className="fixed inset-0 z-28"
      />

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.92 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 16, scale: 0.92 }}
        transition={APPLE_SPRING}
        style={{
          transformOrigin: "24% 100%",
          bottom: "calc(max(16px, env(safe-area-inset-bottom) + 10px) + 82px)",
          maxHeight:
            "calc(100dvh - max(14px, env(safe-area-inset-top)) - 74px - max(16px, env(safe-area-inset-bottom) + 10px) - 82px)",
        }}
        className="fixed left-5 right-5 z-30 max-w-[336px] mx-auto flex flex-col"
      >
        <div className="liquid-glass-card rounded-[30px] p-5 flex flex-col max-h-full overflow-hidden">
          {/* Header with top-right Info icon toggle */}
          <div className="flex items-start justify-between gap-2 mb-4 shrink-0">
            <div>
              <h2 className="type-heading text-[21px] font-bold text-slate-950 leading-none">
                {showInfo ? "Sobre las capas" : "Capas"}
              </h2>
              <p className="type-caption text-[11.5px] text-slate-600 mt-1">
                {showInfo
                  ? "Resumen y fuente oficial de cada capa"
                  : "Puedes activar varias capas a la vez"}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowInfo((v) => !v)}
              aria-label={
                showInfo ? "Volver a selección de capas" : "Información y fuentes de las capas"
              }
              aria-pressed={showInfo}
              className={`w-8 h-8 rounded-full liquid-press flex items-center justify-center shrink-0 transition-all ${
                showInfo
                  ? "liquid-glass-cyan text-slate-950"
                  : "liquid-glass-well text-slate-800 hover:bg-white/80"
              }`}
            >
              {showInfo ? (
                <ArrowLeft className="w-4 h-4" strokeWidth={2.4} />
              ) : (
                <Info className="w-[17px] h-[17px]" strokeWidth={2.2} />
              )}
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar pr-0.5">
            <AnimatePresence mode="wait" initial={false}>
            {showInfo ? (
              /* IN-CARD LAYER SUMMARY & SOURCES VIEW */
              <motion.div
                key="layers-info"
                initial={{ opacity: 0, x: 14 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 14 }}
                transition={APPLE_SPRING}
                className="space-y-2.5"
              >
                {LAYER_INFO_ITEMS.map((item) => (
                  <div
                    key={item.id}
                    className="liquid-glass-well rounded-[18px] p-3"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span
                        className="w-3 h-3 rounded-full border border-white/90 shadow-xs shrink-0"
                        style={item.dotStyle}
                      />
                      <h3 className="text-[13.5px] font-bold text-slate-950 leading-tight">
                        {item.title}
                      </h3>
                    </div>
                    <p className="text-[12px] text-slate-700 leading-snug">
                      {item.summary}
                    </p>
                    <p className="type-caption text-[11px] font-bold text-slate-500 mt-1.5">
                      Fuente: {item.source}
                    </p>
                  </div>
                ))}
              </motion.div>
            ) : (
              /* MULTI-SELECT LAYER TOGGLES VIEW */
              <motion.div
                key="layers-controls"
                initial={{ opacity: 0, x: -14 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -14 }}
                transition={APPLE_SPRING}
                className="space-y-2.5"
              >
                {/* 1. Peligro de inundación */}
                <button
                  type="button"
                  onClick={() => onToggleLayer("peligro")}
                  aria-pressed={layers.peligro}
                  className={`w-full h-[42px] px-4 rounded-full flex items-center justify-between text-[14px] font-bold liquid-press transition-all ${
                    layers.peligro
                      ? "liquid-glass-cyan text-slate-950"
                      : "liquid-glass-well text-slate-800 hover:bg-white/75"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span
                      className="w-3 h-3 rounded-full border border-white/90 shadow-xs shrink-0"
                      style={{
                        background:
                          "linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)",
                      }}
                    />
                    Peligro de inundación
                  </span>
                  {layers.peligro && (
                    <Check className="w-4 h-4 text-slate-950" strokeWidth={2.6} />
                  )}
                </button>

                {/* 2. Zonas inundadas 2017 (solo Chiclayo) */}
                <button
                  type="button"
                  onClick={() => onToggleLayer("inundadas2017")}
                  aria-pressed={layers.inundadas2017}
                  className={`w-full min-h-[48px] py-1.5 px-4 rounded-full flex items-center justify-between text-[14px] font-bold liquid-press transition-all ${
                    layers.inundadas2017
                      ? "liquid-glass-cyan text-slate-950"
                      : "liquid-glass-well text-slate-800 hover:bg-white/75"
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3 h-3 rounded-full border border-white/90 shadow-xs shrink-0"
                      style={{
                        background:
                          "linear-gradient(135deg, #06b6d4 0%, #4f46e5 100%)",
                      }}
                    />
                    <span className="flex flex-col items-start text-left leading-tight min-w-0">
                      <span className="text-[14px] font-bold leading-tight">
                        Zonas inundadas 2017
                      </span>
                      <span className="text-[10.5px] font-semibold text-slate-600 leading-tight mt-0.5">
                        Solo Chiclayo
                      </span>
                    </span>
                  </span>
                  {layers.inundadas2017 && (
                    <Check className="w-4 h-4 text-slate-950 shrink-0" strokeWidth={2.6} />
                  )}
                </button>

                {/* 3. Elementos expuestos (viviendas agrupadas + colegios + salud) */}
                <button
                  type="button"
                  onClick={() => onToggleLayer("elementosExpuestos")}
                  aria-pressed={layers.elementosExpuestos}
                  className={`w-full h-[42px] px-4 rounded-full flex items-center justify-between text-[14px] font-bold liquid-press transition-all ${
                    layers.elementosExpuestos
                      ? "liquid-glass-cyan text-slate-950"
                      : "liquid-glass-well text-slate-800 hover:bg-white/75"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span className="flex -space-x-1 shrink-0">
                      <span className="w-2.5 h-2.5 rounded-full bg-teal-600 border border-white" />
                      <span className="w-2.5 h-2.5 rounded-full bg-blue-600 border border-white" />
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-600 border border-white" />
                    </span>
                    Elementos expuestos
                  </span>
                  {layers.elementosExpuestos && (
                    <Check className="w-4 h-4 text-slate-950" strokeWidth={2.6} />
                  )}
                </button>

                {/* 3. Reportes + Segmented "Filtrar fotos" switch */}
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => onToggleLayer("reportes")}
                    aria-pressed={layers.reportes}
                    className={`w-full h-[42px] px-4 rounded-full flex items-center justify-between text-[14px] font-bold liquid-press transition-all ${
                      layers.reportes
                        ? "liquid-glass-cyan text-slate-950"
                        : "liquid-glass-well text-slate-800 hover:bg-white/75"
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <span className="flex -space-x-1 shrink-0">
                        <span className="w-2.5 h-2.5 rounded-full bg-amber-400 border border-white" />
                        <span className="w-2.5 h-2.5 rounded-full bg-orange-500 border border-white" />
                        <span className="w-2.5 h-2.5 rounded-full bg-red-500 border border-white" />
                      </span>
                      Reportes
                      {layers.reportes && (
                        <span className="text-[11px] font-bold bg-white/80 text-slate-900 px-2 py-0.5 rounded-full">
                          {reportsMatchedCount}
                        </span>
                      )}
                    </span>
                    {layers.reportes && (
                      <Check className="w-4 h-4 text-slate-950" strokeWidth={2.6} />
                    )}
                  </button>

                  <AnimatePresence initial={false}>
                    {layers.reportes && (
                      <motion.div
                        initial={{ opacity: 0, height: 0, y: -4 }}
                        animate={{ opacity: 1, height: "auto", y: 0 }}
                        exit={{ opacity: 0, height: 0, y: -4 }}
                        transition={APPLE_SPRING}
                        className="overflow-hidden"
                      >
                        <div className="pt-1">
                          <p className="type-caption text-[11.5px] font-semibold text-slate-600 px-1.5 mb-1.5">
                            Filtrar fotos
                          </p>
                          <div className="liquid-segmented-track rounded-full p-[3px] grid grid-cols-3 relative">
                            {DATE_RANGES.map((opt) => {
                              const active = reportRange === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => onChangeReportRange(opt.id)}
                                  className={`relative h-[30px] rounded-full text-[12px] font-bold liquid-press transition-colors ${
                                    active
                                      ? "text-slate-950"
                                      : "text-slate-600 hover:text-slate-900"
                                  }`}
                                >
                                  {active && (
                                    <motion.span
                                      layoutId="map-report-range-pill"
                                      transition={APPLE_SPRING}
                                      className="absolute inset-0 rounded-full bg-white shadow-[0_2px_8px_rgba(15,23,42,0.12)] border border-white"
                                    />
                                  )}
                                  <span className="relative z-10">{opt.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          </div>
        </div>
      </motion.div>
    </>
  );
}
