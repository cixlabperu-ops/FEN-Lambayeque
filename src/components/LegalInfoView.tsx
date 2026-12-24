"use client";

import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  ChevronDown,
  FileText,
  Mail,
  Scale,
  ShieldAlert,
} from "lucide-react";

export type LegalSectionId = "aviso" | "privacidad" | "terminos";

interface LegalInfoViewProps {
  initialSection?: LegalSectionId;
  onBack: () => void;
}

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.34,
};

export default function LegalInfoView({
  initialSection = "aviso",
  onBack,
}: LegalInfoViewProps) {
  const [openSection, setOpenSection] = useState<LegalSectionId | null>(
    initialSection
  );

  const toggleSection = (id: LegalSectionId) => {
    setOpenSection((prev) => (prev === id ? null : id));
  };

  return (
    <motion.section
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 18 }}
      transition={APPLE_SPRING}
      className="fixed inset-0 z-60 bitacora-atmosphere flex flex-col overflow-hidden"
      aria-label="Información Legal, Términos y Privacidad — FEN Lambayeque"
    >
      {/* Encabezado fijo con botón claro "← Volver" */}
      <header className="shrink-0 pt-safe px-4 pb-3 border-b border-white/55 bg-[#a1fcff]/90 backdrop-blur-xl">
        <div className="max-w-[420px] mx-auto pt-2 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full liquid-glass-amber liquid-press text-[13.5px] font-medium text-slate-950"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={2.3} />
            <span>Volver</span>
          </button>

          <span className="text-[12px] font-medium text-slate-700">
            FEN Lambayeque
          </span>
        </div>
      </header>

      {/* Contenido scrollable organizado en acordeones claros */}
      <div className="flex-1 overflow-y-auto no-scrollbar px-5 pt-5 pb-12">
        <div className="max-w-[420px] mx-auto space-y-4">
          <div className="px-0.5">
            <h1 className="type-display text-[28px] font-bold text-slate-950 leading-[1.18]">
              Información Legal
            </h1>
            <p className="text-[13.5px] font-light text-slate-800 mt-1 leading-relaxed">
              Aviso legal, política de privacidad y condiciones de uso de reportes ciudadanos.
            </p>
          </div>

          {/* 1. Descargo de Responsabilidad (Aviso Legal) */}
          <div className="liquid-glass-card rounded-[24px] overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("aviso")}
              aria-expanded={openSection === "aviso"}
              className="w-full px-4 py-4 flex items-center justify-between gap-3 text-left liquid-press"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-2xl bg-[#a1fcff] border border-white/80 flex items-center justify-center text-slate-950 shrink-0 shadow-xs">
                  <ShieldAlert className="w-[18px] h-[18px]" strokeWidth={2.1} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15.5px] font-medium text-slate-950 leading-snug">
                    Descargo de Responsabilidad
                  </h2>
                  <p className="text-[11.5px] font-light text-slate-600">
                    Aviso Legal y carácter referencial
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-700 shrink-0 transition-transform duration-200 ${
                  openSection === "aviso" ? "rotate-180" : ""
                }`}
                strokeWidth={2.2}
              />
            </button>

            <AnimatePresence initial={false}>
              {openSection === "aviso" && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={APPLE_SPRING}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 pt-1 border-t border-slate-900/6 space-y-2.5 text-[13px] font-light text-slate-800 leading-relaxed">
                    <p>
                      <strong className="font-medium text-slate-950">FEN Lambayeque</strong> es una herramienta ciudadana de carácter estrictamente{" "}
                      <strong className="font-medium text-slate-950">referencial e informativo</strong> para la visualización de zonas propensas a inundación y reportes comunitarios en la región Lambayeque, Perú.
                    </p>
                    <p>
                      Esta plataforma <strong className="font-medium text-slate-950">no sustituye</strong> las alertas, comunicados, avisos meteorológicos ni órdenes de evacuación oficiales emitidos por{" "}
                      <strong className="font-medium text-slate-950">INDECI, CENEPRED, SENAMHI ni el COER Lambayeque</strong>.
                    </p>
                    <p>
                      La ausencia de una alerta, capa coloreada o reporte en una calle o sector determinado{" "}
                      <strong className="font-medium text-slate-950">no garantiza que se encuentre libre de inundación</strong>. Cada persona es responsable de evaluar las condiciones reales de su entorno y de las decisiones que adopte respecto a su desplazamiento o seguridad.
                    </p>
                    <p>
                      Los datos de monitoreo y pronóstico meteorológico provienen de los servicios y API de interoperabilidad de{" "}
                      <strong className="font-medium text-slate-950">SENAMHI</strong>. FEN Lambayeque reconoce el crédito correspondiente a dicha entidad y deslinda responsabilidad por retrasos, fallas técnicas, interrupciones del servicio o variaciones del pronóstico original.
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* 2. Política de Privacidad (Ley N.° 29733 - Perú) */}
          <div className="liquid-glass-card rounded-[24px] overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("privacidad")}
              aria-expanded={openSection === "privacidad"}
              className="w-full px-4 py-4 flex items-center justify-between gap-3 text-left liquid-press"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-2xl bg-[#a1fcff] border border-white/80 flex items-center justify-center text-slate-950 shrink-0 shadow-xs">
                  <Scale className="w-[18px] h-[18px]" strokeWidth={2.1} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15.5px] font-medium text-slate-950 leading-snug">
                    Política de Privacidad
                  </h2>
                  <p className="text-[11.5px] font-light text-slate-600">
                    Ley N.° 29733 — Protección de Datos Personales (Perú)
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-700 shrink-0 transition-transform duration-200 ${
                  openSection === "privacidad" ? "rotate-180" : ""
                }`}
                strokeWidth={2.2}
              />
            </button>

            <AnimatePresence initial={false}>
              {openSection === "privacidad" && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={APPLE_SPRING}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 pt-1 border-t border-slate-900/6 space-y-2.5 text-[13px] font-light text-slate-800 leading-relaxed">
                    <p>
                      <strong className="font-medium text-slate-950">Sin cuentas ni perfiles:</strong>{" "}
                      La plataforma no crea cuentas de usuario, no solicita registro ni elabora perfiles personales. Únicamente recopila la ubicación marcada del reporte, la fecha, el nivel de agua, la fotografía adjunta y un nombre o alias proporcionado por quien envía el reporte.
                    </p>
                    <p>
                      <strong className="font-medium text-slate-950">Flujo transfronterizo de datos:</strong>{" "}
                      Conforme a la Ley N.° 29733, se informa expresamente que los reportes ciudadanos y fotografías se almacenan en infraestructura en la nube provista por{" "}
                      <strong className="font-medium text-slate-950">Supabase</strong> y{" "}
                      <strong className="font-medium text-slate-950">Cloudflare R2</strong>, cuyos servidores se encuentran ubicados fuera del territorio peruano.
                    </p>
                    <p>
                      <strong className="font-medium text-slate-950">Moderación y eliminación:</strong>{" "}
                      Todas las fotografías pasan por un proceso de revisión manual antes de su publicación en el mapa. Las imágenes rechazadas son eliminadas de forma permanente de los servidores.
                    </p>
                    <p>
                      <strong className="font-medium text-slate-950">Derechos ARCO y retiro inmediato de contenido:</strong>{" "}
                      Cualquier persona puede ejercer sus derechos de acceso, rectificación, cancelación u oposición, o solicitar el retiro inmediato de su nombre, fotografía o cualquier imagen donde aparezca su rostro, vehículo o propiedad escribiendo al correo oficial:
                    </p>
                    <a
                      href="mailto:cix.labperu@gmail.com?subject=Solicitud%20ARCO%20/%20Retiro%20de%20contenido%20-%20FEN%20Lambayeque"
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full liquid-glass-well text-[13px] font-medium text-slate-950 hover:bg-white/85 liquid-press"
                    >
                      <Mail className="w-4 h-4 text-cyan-800 shrink-0" strokeWidth={2.1} />
                      <span>cix.labperu@gmail.com</span>
                    </a>
                    <p className="text-[12px] text-slate-600 pt-1">
                      Responsable del proyecto:{" "}
                      <strong className="font-medium text-slate-900">FEN Lambayeque</strong>.
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* 3. Términos de Uso de Reportes Ciudadanos */}
          <div className="liquid-glass-card rounded-[24px] overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection("terminos")}
              aria-expanded={openSection === "terminos"}
              className="w-full px-4 py-4 flex items-center justify-between gap-3 text-left liquid-press"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-2xl bg-[#a1fcff] border border-white/80 flex items-center justify-center text-slate-950 shrink-0 shadow-xs">
                  <FileText className="w-[18px] h-[18px]" strokeWidth={2.1} />
                </span>
                <div className="min-w-0">
                  <h2 className="text-[15.5px] font-medium text-slate-950 leading-snug">
                    Términos de Uso de Reportes
                  </h2>
                  <p className="text-[11.5px] font-light text-slate-600">
                    Reglas para compartir evidencia ciudadana
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-700 shrink-0 transition-transform duration-200 ${
                  openSection === "terminos" ? "rotate-180" : ""
                }`}
                strokeWidth={2.2}
              />
            </button>

            <AnimatePresence initial={false}>
              {openSection === "terminos" && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={APPLE_SPRING}
                  className="overflow-hidden"
                >
                  <div className="px-4 pb-4 pt-1 border-t border-slate-900/6 space-y-2.5 text-[13px] font-light text-slate-800 leading-relaxed">
                    <p>
                      Al enviar un reporte ciudadano, declaras que la fotografía corresponde a un evento real de inundación (actual o de cualquier fecha y año histórico), que has indicado fielmente la fecha real de la fotografía en el formulario y que es de tu autoría o cuentas con permiso expreso para compartirla, otorgando autorización gratuita a{" "}
                      <strong className="font-medium text-slate-950">FEN Lambayeque</strong> para mostrarla públicamente en el mapa y en la bitácora comunitaria.
                    </p>
                    <p>
                      <strong className="font-medium text-slate-950">Contenido prohibido:</strong>{" "}
                      Puedes subir fotografías de inundaciones de cualquier fecha o año, siempre colocando la fecha real que corresponde a esa imagen en el formulario de reporte. Queda estrictamente prohibido registrar una fecha falsa que no corresponda a la fotografía, así como subir imágenes donde se muestren rostros de menores de edad o personas en situación de vulnerabilidad, placas vehiculares legibles o cualquier contenido ajeno a eventos de inundación.
                    </p>
                    <p>
                      <strong className="font-medium text-slate-950">Moderación:</strong>{" "}
                      FEN Lambayeque se reserva el derecho de rechazar, ocultar o eliminar cualquier reporte o fotografía sin previo aviso cuando incumpla estas condiciones o a solicitud de terceros afectados.
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </motion.section>
  );
}
