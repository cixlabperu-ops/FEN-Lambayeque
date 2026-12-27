"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  CitizenReport,
  FALLBACK_FLOOD_PHOTO,
  SEVERITY_META,
} from "@/data/mockGeoData";

interface ReportDetailCardProps {
  report: CitizenReport;
  backdropVariant?: "map" | "bitacora";
  onClose: () => void;
}

// Apple Design §9: Rubber-band resistance at carousel edges
function rubberband(overshoot: number, dimension: number, constant = 0.45): number {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

// Apple Design §6: Momentum projection (decelerationRate = 0.992 for snappy photo swipe)
function projectMomentum(velocityPxPerSec: number, decelerationRate = 0.992): number {
  return ((velocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate);
}

/**
 * Tarjeta expandida de reporte (compartida entre el Mapa y la Bitácora).
 * - Sin encabezados ni botón "X": se cierra al presionar fuera de la tarjeta.
 * - Sin flechas laterales: desplazamiento fluido 1:1 con drag/swipe o tap en los costados de la foto.
 * - Solo muestra los círculos indicadores cuando hay 2–3 fotos.
 * - Si el reporte NO tiene fotos, muestra únicamente la tarjeta compacta con metadata (fecha + nivel de agua).
 */
export default function ReportDetailCard({
  report,
  backdropVariant = "map",
  onClose,
}: ReportDetailCardProps) {
  const photos = report.fotos.slice(0, 3);
  const hasPhotos = photos.length > 0;
  const meta = SEVERITY_META[report.nivel];

  const [activeIndex, setActiveIndex] = useState(0);
  const [dragOffset, setDragOffset] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [failedIndexes, setFailedIndexes] = useState<Record<number, boolean>>({});
  const [isDropping, setIsDropping] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleRequestClose = () => {
    if (isDropping) return;
    if (backdropVariant === "map" && hasPhotos) {
      setIsDropping(true);
      closeTimerRef.current = setTimeout(() => {
        onClose();
      }, 420);
      return;
    }
    onClose();
  };

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pointerStartXRef = useRef(0);
  const pointerStartTimeRef = useRef(0);
  const lastMoveRef = useRef<{ x: number; t: number }>({ x: 0, t: 0 });
  const prevMoveRef = useRef<{ x: number; t: number }>({ x: 0, t: 0 });
  const activePointerIdRef = useRef<number | null>(null);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (photos.length <= 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerIdRef.current = e.pointerId;
    pointerStartXRef.current = e.clientX;
    const now = performance.now();
    pointerStartTimeRef.current = now;
    lastMoveRef.current = { x: e.clientX, t: now };
    prevMoveRef.current = { x: e.clientX, t: now };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    const width = viewportRef.current?.clientWidth || 300;
    const rawDelta = e.clientX - pointerStartXRef.current;

    prevMoveRef.current = lastMoveRef.current;
    lastMoveRef.current = { x: e.clientX, t: performance.now() };

    const atStartOvershoot = activeIndex === 0 && rawDelta > 0;
    const atEndOvershoot = activeIndex === photos.length - 1 && rawDelta < 0;

    if (atStartOvershoot || atEndOvershoot) {
      setDragOffset(rubberband(rawDelta, width));
    } else {
      setDragOffset(rawDelta);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    setIsDragging(false);

    const width = viewportRef.current?.clientWidth || 300;
    const totalDelta = e.clientX - pointerStartXRef.current;

    // Small movement => Tap on left/right side of photo changes image (Image 2 annotation)
    if (Math.abs(totalDelta) < 10 && viewportRef.current) {
      const rect = viewportRef.current.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / rect.width;
      if (relX < 0.35 && activeIndex > 0) {
        setActiveIndex((i) => i - 1);
      } else if (relX > 0.65 && activeIndex < photos.length - 1) {
        setActiveIndex((i) => i + 1);
      }
      setDragOffset(0);
      return;
    }

    // Calculate release velocity (px/s) and project resting endpoint (Apple Design §5 & §6)
    const dt = Math.max(12, lastMoveRef.current.t - prevMoveRef.current.t);
    const velocity = ((lastMoveRef.current.x - prevMoveRef.current.x) / dt) * 1000;
    const projectedShift = totalDelta + projectMomentum(velocity, 0.99);

    let nextIndex = activeIndex;
    if (projectedShift < -width * 0.28 && activeIndex < photos.length - 1) {
      nextIndex = activeIndex + 1;
    } else if (projectedShift > width * 0.28 && activeIndex > 0) {
      nextIndex = activeIndex - 1;
    }

    setActiveIndex(nextIndex);
    setDragOffset(0);
  };

  const widthPx = viewportRef.current?.clientWidth || 320;
  const trackX = -activeIndex * widthPx + dragOffset;

  return (
    <>
      {/* Fullscreen backdrop: click outside closes card. #a1fcff blurred backdrop in Clima/Bitácora */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: isDropping ? 0 : 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        onPointerDown={handleRequestClose}
        aria-hidden="true"
        className={`fixed inset-0 z-32 ${isDropping ? "pointer-events-none" : ""} ${
          backdropVariant === "bitacora"
            ? "bg-[#a1fcff]/88 backdrop-blur-2xl"
            : "bg-slate-950/12 backdrop-blur-[2px]"
        }`}
      />

      {/* Centered Expanding Liquid Glass Card (morphs into a single falling droplet on close in Map view) */}
      <div
        className="pointer-events-none fixed inset-x-5 z-35 flex items-center justify-center"
        style={{
          top: "max(76px, env(safe-area-inset-top) + 60px)",
          bottom: "calc(max(16px, env(safe-area-inset-bottom) + 10px) + 88px)",
        }}
      >
        {isDropping ? (
          <motion.div
            key="closing-droplet"
            initial={{ scale: 1.4, y: -12, opacity: 1 }}
            animate={{
              scale: [1.35, 0.96, 0.85, 0.55],
              y: [-8, 12, 240, 360],
              opacity: [1, 1, 0.95, 0],
            }}
            transition={{
              duration: 0.42,
              ease: [0.36, 0, 0.85, 0.65],
            }}
            className="flex items-center justify-center"
          >
            <svg
              width={46}
              height={58}
              viewBox="0 0 32 42"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              style={{
                filter: "drop-shadow(0 10px 18px rgba(6, 182, 212, 0.42))",
              }}
            >
              <defs>
                <linearGradient
                  id="closeDropGrad"
                  x1="6"
                  y1="4"
                  x2="26"
                  y2="38"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#d8feff" />
                  <stop offset="48%" stopColor="#a1fcff" />
                  <stop offset="100%" stopColor="#06b6d4" />
                </linearGradient>
              </defs>
              <path
                d="M16 2C16 2 3 17.5 3 26.5C3 33.9558 8.8203 40 16 40C23.1797 40 29 33.9558 29 26.5C29 17.5 16 2 16 2Z"
                fill="url(#closeDropGrad)"
                stroke="rgba(255,255,255,0.92)"
                strokeWidth="1.5"
              />
              <ellipse
                cx="11.5"
                cy="23"
                rx="2.6"
                ry="5.2"
                transform="rotate(-14 11.5 23)"
                fill="rgba(255,255,255,0.78)"
              />
            </svg>
          </motion.div>
        ) : (
          <motion.div
            initial={{ opacity: 0, scale: 0.78, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.84, y: 12 }}
            transition={{ type: "spring", bounce: 0, duration: 0.36 }}
            className="pointer-events-auto w-full max-w-[348px] max-h-full flex flex-col"
          >
          <div className="liquid-glass-card rounded-[30px] p-3.5 flex flex-col max-h-full overflow-hidden">
            {/* PHOTO CAROUSEL (only when report has photos — NO header, NO X, NO arrows) */}
            {hasPhotos && (
              <div
                ref={viewportRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="relative rounded-[22px] overflow-hidden bg-slate-200 touch-pan-y select-none cursor-grab active:cursor-grabbing"
              >
                <motion.div
                  animate={{ x: trackX }}
                  transition={
                    isDragging
                      ? { duration: 0 }
                      : { type: "spring", bounce: 0.14, duration: 0.38 }
                  }
                  className="flex"
                  style={{ width: `${photos.length * 100}%` }}
                >
                  {photos.map((src, idx) => (
                    <div
                      key={`${report.id}-photo-${idx}`}
                      style={{
                        width: `${100 / photos.length}%`,
                        height: "clamp(240px, calc(100dvh - 310px), 400px)",
                      }}
                      className="shrink-0 relative"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={failedIndexes[idx] ? FALLBACK_FLOOD_PHOTO : src}
                        alt={`Evidencia en ${report.distritoNombre} (${idx + 1})`}
                        onError={() =>
                          setFailedIndexes((prev) => ({ ...prev, [idx]: true }))
                        }
                        className="w-full h-full object-cover pointer-events-none select-none"
                        draggable={false}
                      />
                    </div>
                  ))}
                </motion.div>

                {/* Minimal pagination dots only (NO arrow buttons — Image 5) */}
                {photos.length > 1 && (
                  <div className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-950/32 backdrop-blur-md">
                    {photos.map((_, idx) => (
                      <span
                        key={idx}
                        className={`h-[6px] rounded-full transition-all duration-200 ${
                          idx === activeIndex
                            ? "w-[16px] bg-white"
                            : "w-[6px] bg-white/55"
                        }`}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* METADATA BLOCK */}
            <div className={`${hasPhotos ? "mt-3.5" : "py-1"} px-1.5 space-y-1.5`}>
              {/* Row 1: Date (left) + Water level category with its color (right) */}
              <div className="flex items-center justify-between gap-2">
                <span className="type-heading text-[16px] font-extrabold text-slate-950">
                  {report.fechaEvento}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 text-[13px] font-bold px-2.5 py-0.5 rounded-full ${meta.textColorClass}`}
                  style={{ backgroundColor: meta.pillBg }}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: meta.dotColor }}
                  />
                  {meta.label}
                </span>
              </div>

              {/* Row 2: Auto-located Distrito afectado (shown when report has photo or as clean context) */}
              {hasPhotos ? (
                <>
                  <p className="text-[14.5px] font-bold text-slate-900 leading-snug pt-0.5">
                    {report.distritoNombre}
                  </p>
                  {report.autor && (
                    <p className="text-[13px] font-medium text-slate-600 pt-1">
                      {report.autor.startsWith("@")
                        ? report.autor
                        : `@${report.autor}`}
                    </p>
                  )}
                </>
              ) : (
                /* Photo-less report: clean compact metadata (fecha + nivel de agua + distrito) */
                <div className="flex items-center justify-between pt-0.5">
                  <p className="text-[13.5px] font-semibold text-slate-700">
                    {report.distritoNombre}
                  </p>
                  {report.autor && (
                    <p className="text-[12.5px] font-medium text-slate-500">
                      {report.autor.startsWith("@")
                        ? report.autor
                        : `@${report.autor}`}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
          </motion.div>
        )}
      </div>
    </>
  );
}
