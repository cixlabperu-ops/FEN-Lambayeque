"use client";

import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, Camera, ChevronRight, Instagram, Scale, Search } from "lucide-react";
import {
  BitacoraDateFilter,
  CitizenReport,
  DISTRICTS_LAMBAYEQUE,
  District,
  FALLBACK_FLOOD_PHOTO,
  SEVERITY_META,
  filterReportsByBitacora,
  getReportYear,
} from "@/data/mockGeoData";
import SenamhiMonitor from "@/components/senamhi/SenamhiMonitor";
import type { LegalSectionId } from "@/components/LegalInfoView";

interface DistrictBitacoraViewProps {
  district: District;
  reports: CitizenReport[];
  isDetailOpen: boolean;
  onChangeDistrict: (district: District) => void;
  onSelectReport: (report: CitizenReport) => void;
  onRequestAddReport: () => void;
  onOpenLegal: (section?: LegalSectionId) => void;
}

const BITACORA_FILTERS: { id: BitacoraDateFilter; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "anio", label: "Año" },
  { id: "mes", label: "Mes" },
];

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.34,
};

export default function DistrictBitacoraView({
  district,
  reports,
  isDetailOpen,
  onChangeDistrict,
  onSelectReport,
  onRequestAddReport,
  onOpenLegal,
}: DistrictBitacoraViewProps) {
  const [subView, setSubView] = useState<"summary" | "gallery">("summary");
  const [dateFilter, setDateFilter] = useState<BitacoraDateFilter>("todas");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const districtPhotoReports = useMemo(
    () =>
      reports.filter((r) => r.distritoId === district.id && r.fotos.length > 0),
    [reports, district.id]
  );

  const filteredReports = useMemo(
    () => filterReportsByBitacora(reports, district.id, dateFilter),
    [reports, district.id, dateFilter]
  );

  const groupedByYear = useMemo(() => {
    const map = new Map<number, CitizenReport[]>();
    filteredReports.forEach((rep) => {
      const y = getReportYear(rep);
      const list = map.get(y) ?? [];
      list.push(rep);
      map.set(y, list);
    });
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [filteredReports]);

  const filteredDistrictOptions = useMemo(() => {
    const q = searchText
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (!q) return DISTRICTS_LAMBAYEQUE;
    return DISTRICTS_LAMBAYEQUE.filter((d) =>
      d.name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .includes(q)
    );
  }, [searchText]);

  const previewPhotos = useMemo(() => {
    const imgs: string[] = [];
    for (const rep of districtPhotoReports) {
      if (imgs.length < 3 && rep.fotos[0]) {
        imgs.push(rep.fotos[0]);
      }
      if (imgs.length >= 3) break;
    }
    return imgs;
  }, [districtPhotoReports]);

  return (
    <motion.section
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
      className="fixed inset-0 z-25 bitacora-atmosphere overflow-y-auto no-scrollbar"
      aria-label={`Resumen de riesgo y bitácora de ${district.name}`}
    >
      <motion.div
        animate={{
          opacity: isDetailOpen ? 0 : 1,
          scale: isDetailOpen ? 0.96 : 1,
        }}
        transition={APPLE_SPRING}
        className="max-w-[420px] mx-auto px-5 pt-safe pb-28"
      >
        {/* Top Row: Unified Apple Typography District Name + Search far right */}
        <div className="pt-4 mb-6">
          {subView === "gallery" && (
            <button
              type="button"
              onClick={() => setSubView("summary")}
              className="mb-3 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full liquid-glass-amber liquid-press text-[13.5px] font-medium text-slate-950"
            >
              <ArrowLeft className="w-4 h-4" strokeWidth={2.3} />
              <span>Volver</span>
            </button>
          )}

          <div className="flex items-center justify-between gap-3 w-full">
            <h1 className="type-display text-[32px] sm:text-[36px] font-bold leading-[1.16] tracking-[-0.024em] py-1 text-slate-950 min-w-0 break-words">
              {district.name}
            </h1>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              aria-label="Buscar otro distrito"
              className="w-11 h-11 rounded-full liquid-glass-amber liquid-press flex items-center justify-center text-slate-950 shrink-0"
            >
              <Search className="w-[21px] h-[21px]" strokeWidth={2.3} />
            </button>
          </div>
        </div>

        {/* SUB-VIEW A: Elementos en riesgo + Monitoreo SENAMHI + Bitácora + Créditos & Legal */}
        <AnimatePresence mode="wait">
          {subView === "summary" ? (
            <motion.div
              key="summary-view"
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              transition={APPLE_SPRING}
              className="space-y-7"
            >
              {/* Elementos en riesgo */}
              <div>
                <h2 className="type-heading text-[18px] font-medium tracking-[-0.015em] leading-[1.2] text-slate-950 mb-3.5">
                  Elementos en riesgo
                </h2>

                <div className="grid grid-cols-3 gap-2.5">
                  <div className="liquid-glass-amber rounded-[22px] py-3.5 px-2 text-center flex flex-col items-center justify-center min-h-[92px]">
                    <p className="type-display text-[22px] sm:text-[24px] font-bold text-slate-950 leading-[1.15] tabular-nums">
                      {district.exposed.viviendas.toLocaleString("es-PE")}
                    </p>
                    <p className="text-[11px] font-light text-slate-800 mt-1.5 leading-tight">
                      viviendas
                    </p>
                  </div>

                  <div className="liquid-glass-amber rounded-[22px] py-3.5 px-1.5 text-center flex flex-col items-center justify-center min-h-[92px]">
                    <p className="type-display text-[22px] sm:text-[24px] font-bold text-slate-950 leading-[1.15] tabular-nums">
                      {district.exposed.colegios.toLocaleString("es-PE")}
                    </p>
                    <p className="text-[10.5px] font-light text-slate-800 mt-1.5 leading-tight">
                      instituciones educativas
                    </p>
                  </div>

                  <div className="liquid-glass-amber rounded-[22px] py-3.5 px-1.5 text-center flex flex-col items-center justify-center min-h-[92px]">
                    <p className="type-display text-[22px] sm:text-[24px] font-bold text-slate-950 leading-[1.15] tabular-nums">
                      {district.exposed.hospitales.toLocaleString("es-PE")}
                    </p>
                    <p className="text-[10.5px] font-light text-slate-800 mt-1.5 leading-tight">
                      establecimientos de salud
                    </p>
                  </div>
                </div>
              </div>

              {/* Monitoreo SENAMHI (3 pestañas: Resumen · Pronóstico · Estación) */}
              <SenamhiMonitor distrito={district.name} />

              {/* Bitácora ("Bitácora" + "Archivo histórico de inundaciones") */}
              <div>
                <div className="flex items-baseline justify-between mb-1">
                  <h2 className="type-heading text-[18px] font-medium tracking-[-0.015em] leading-[1.2] text-slate-950">
                    Bitácora
                  </h2>
                  <span className="text-[12px] font-light text-slate-800/80">
                    {districtPhotoReports.length}{" "}
                    {districtPhotoReports.length === 1 ? "foto" : "fotos"}
                  </span>
                </div>
                <p className="text-[13.5px] font-light text-slate-900/85 mb-6 leading-snug">
                  Archivo histórico de inundaciones
                </p>

                {previewPhotos.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setSubView("gallery")}
                    aria-label={`Abrir bitácora de ${district.name}`}
                    className="group relative w-full h-[215px] flex items-center justify-center liquid-press focus:outline-none"
                  >
                    {previewPhotos.map((src, idx) => {
                      const count = previewPhotos.length;
                      let rotate = 0;
                      let translateX = 0;
                      let translateY = 0;
                      let zIndex = 2;

                      if (count === 3) {
                        if (idx === 0) {
                          rotate = -11;
                          translateX = -88;
                          translateY = 10;
                          zIndex = 1;
                        } else if (idx === 1) {
                          rotate = 0;
                          translateX = 0;
                          translateY = -6;
                          zIndex = 3;
                        } else {
                          rotate = 11;
                          translateX = 88;
                          translateY = 12;
                          zIndex = 2;
                        }
                      } else if (count === 2) {
                        if (idx === 0) {
                          rotate = -8;
                          translateX = -52;
                          translateY = 6;
                          zIndex = 1;
                        } else {
                          rotate = 7;
                          translateX = 52;
                          translateY = -4;
                          zIndex = 2;
                        }
                      }

                      const imgKey = `preview-${district.id}-${idx}`;
                      return (
                        <div
                          key={imgKey}
                          style={{
                            transform: `translate(${translateX}px, ${translateY}px) rotate(${rotate}deg)`,
                            zIndex,
                          }}
                          className="absolute w-[154px] h-[154px] rounded-[24px] overflow-hidden shadow-[0_18px_36px_rgba(120,53,15,0.28)] transition-transform duration-300 group-hover:scale-105 bg-amber-900/10"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={failedImages[imgKey] ? FALLBACK_FLOOD_PHOTO : src}
                            alt={`Archivo de inundación ${district.name} ${idx + 1}`}
                            onError={() =>
                              setFailedImages((p) => ({ ...p, [imgKey]: true }))
                            }
                            className="w-full h-full object-cover"
                          />
                        </div>
                      );
                    })}
                  </button>
                ) : (
                      <div className="liquid-glass-amber rounded-[28px] p-6 text-center space-y-3">
                        <div className="w-12 h-12 rounded-full bg-white/70 mx-auto flex items-center justify-center text-cyan-900">
                          <Camera className="w-6 h-6" strokeWidth={1.9} />
                        </div>
                        <p className="text-[14px] font-medium text-slate-900">
                          Aún no hay fotos en {district.name}
                        </p>
                        <p className="text-[12.5px] font-light text-slate-700">
                          Agrega la primera fotografía histórica de este distrito.
                        </p>
                        <button
                          type="button"
                          onClick={onRequestAddReport}
                          className="h-9 px-4 rounded-full liquid-glass-cyan liquid-press text-[13px] font-medium text-slate-950"
                        >
                          Agregar reporte
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Crédito CixLab + Acceso discreto a Información Legal */}
                  <div className="pt-2 space-y-3">
                    <div className="flex items-center justify-center gap-1.5 text-[12.5px] font-light text-slate-800">
                      <span>Web construida por</span>
                      <a
                        href="https://www.instagram.com/cixlab___/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-slate-950 hover:underline liquid-press"
                      >
                        <Instagram className="w-3.5 h-3.5 shrink-0" strokeWidth={2.1} />
                        <span>@cixlab___</span>
                      </a>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenLegal("aviso")}
                      className="w-full liquid-glass-amber rounded-[20px] px-4 py-3.5 flex items-center justify-between gap-2.5 text-left liquid-press"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Scale
                          className="w-4 h-4 text-slate-800 shrink-0"
                          strokeWidth={2}
                        />
                        <span className="text-[13px] font-medium text-slate-950 truncate">
                          Información legal, Términos y Privacidad
                        </span>
                      </span>
                      <ChevronRight
                        className="w-4 h-4 text-slate-700 shrink-0"
                        strokeWidth={2.1}
                      />
                    </button>
                  </div>
                </motion.div>
          ) : (
            /* SUB-VIEW B: Full Bitácora Gallery */
            <motion.div
              key="gallery-view"
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 14 }}
              transition={APPLE_SPRING}
              className="space-y-6"
            >
              <div>
                <h2 className="type-heading text-[18px] font-medium tracking-[-0.015em] leading-[1.2] text-slate-950 mb-3">
                  Bitácora
                </h2>

                <div className="liquid-segmented-track rounded-full p-[3px] grid grid-cols-3 bg-slate-950/6">
                  {BITACORA_FILTERS.map((f) => {
                    const active = dateFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setDateFilter(f.id)}
                        aria-pressed={active}
                        className={`relative h-[34px] rounded-full text-[13.5px] font-bold liquid-press transition-colors ${
                          active ? "text-slate-950" : "text-slate-800/75"
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="bitacora-date-pill"
                            transition={APPLE_SPRING}
                            className="absolute inset-0 rounded-full bg-white/90 shadow-[0_2px_10px_rgba(120,53,15,0.14)] border border-white"
                          />
                        )}
                        <span className="relative z-10">{f.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {groupedByYear.length === 0 ? (
                <div className="liquid-glass-amber rounded-[26px] p-6 text-center">
                  <p className="text-[14px] font-bold text-slate-900">
                    Sin fotos para este filtro de fecha
                  </p>
                  <p className="text-[12.5px] text-slate-700 mt-1">
                    Prueba cambiando a &ldquo;Todas&rdquo; o consulta otro distrito.
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  {groupedByYear.map(([year, items]) => (
                    <div key={year}>
                      <h3 className="text-[16px] font-medium tracking-[-0.012em] leading-[1.3] text-slate-900 mb-3 px-0.5">
                        {year}
                      </h3>
                      <div className="grid grid-cols-2 gap-3.5">
                        {items.map((rep) => {
                          const meta = SEVERITY_META[rep.nivel];
                          const imgKey = `gal-${rep.id}`;
                          return (
                            <button
                              key={rep.id}
                              type="button"
                              onClick={() => onSelectReport(rep)}
                              aria-label={`Ver detalle de inundación ${rep.fechaEvento}`}
                              className="group relative aspect-[4/3.6] rounded-[22px] overflow-hidden shadow-[0_12px_26px_rgba(120,53,15,0.2)] liquid-press text-left bg-amber-900/10"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={
                                  failedImages[imgKey]
                                    ? FALLBACK_FLOOD_PHOTO
                                    : rep.fotos[0] || FALLBACK_FLOOD_PHOTO
                                }
                                alt={`Inundación ${rep.distritoNombre} ${rep.fechaEvento}`}
                                onError={() =>
                                  setFailedImages((p) => ({ ...p, [imgKey]: true }))
                                }
                                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                              />
                              <div className="absolute inset-x-2 bottom-2 px-2.5 py-1 rounded-full bg-slate-950/50 backdrop-blur-md flex items-center justify-between gap-1">
                                <span className="text-[10.5px] font-bold text-white truncate">
                                  {rep.fechaEvento}
                                </span>
                                <span
                                  className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/90"
                                  style={{ backgroundColor: meta.dotColor }}
                                />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>

      {/* District Switcher Modal — click outside closes (NO X button) */}
      <AnimatePresence>
        {pickerOpen && (
          <div className="fixed inset-0 z-50 flex items-start justify-center px-5 pt-safe">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onPointerDown={() => setPickerOpen(false)}
              className="absolute inset-0 bg-slate-950/18 backdrop-blur-[4px]"
            />
            <motion.div
              initial={{ opacity: 0, y: -12, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.94 }}
              transition={APPLE_SPRING}
              style={{ transformOrigin: "90% 0%" }}
              className="relative w-full max-w-[370px] mt-4 liquid-glass-card rounded-[28px] p-4"
            >
              <h3 className="type-heading text-[17px] font-medium tracking-[-0.015em] leading-[1.2] text-slate-950 mb-3 px-1">
                Consultar distrito
              </h3>

              <div className="h-10 rounded-full liquid-glass-well px-3.5 flex items-center gap-2 mb-3">
                <Search className="w-4 h-4 text-slate-500 shrink-0" strokeWidth={2} />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Filtrar distrito..."
                  autoFocus
                  className="w-full bg-transparent text-[14px] font-light text-slate-900 placeholder:text-slate-500 outline-none select-text"
                />
              </div>

              <ul className="max-h-[280px] overflow-y-auto space-y-1 no-scrollbar">
                {filteredDistrictOptions.map((d) => {
                  const active = d.id === district.id;
                  return (
                    <li key={d.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onChangeDistrict(d);
                          setPickerOpen(false);
                          setSearchText("");
                        }}
                        className={`w-full px-3.5 py-2.5 rounded-[16px] flex items-center text-left liquid-press ${
                          active
                            ? "bg-[#a1fcff]/65 text-slate-950"
                            : "hover:bg-white/65 text-slate-900"
                        }`}
                      >
                        <p className="text-[14.5px] font-medium leading-tight">
                          {d.name}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </motion.section>
  );
}
