"use client";

import { motion } from "framer-motion";
import { Check, Droplets, MapPin, X } from "lucide-react";
import { findNearestDistrict } from "@/data/mockGeoData";

interface ReportPinPickerProps {
  coordinates: [number, number];
  isDragging: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ReportPinPicker({
  coordinates,
  isDragging,
  onCancel,
  onConfirm,
}: ReportPinPickerProps) {
  const [lng, lat] = coordinates;
  const detectedDistrict = findNearestDistrict(lng, lat);

  return (
    <>
      {/* Fixed center droplet pin (Uber / Apple Maps style) */}
      <div className="pointer-events-none fixed inset-0 z-25 flex items-center justify-center">
        <div className="relative flex flex-col items-center -translate-y-7">
          <motion.div
            animate={{
              y: isDragging ? -16 : 0,
              scale: isDragging ? 1.1 : 1,
            }}
            transition={{
              type: "spring",
              stiffness: 440,
              damping: 22,
              mass: 0.7,
            }}
            className="flex flex-col items-center"
          >
            <div className="w-12 h-12 rounded-full liquid-glass-cyan flex items-center justify-center text-slate-950 shadow-[0_12px_28px_rgba(6,182,212,0.45)]">
              <Droplets className="w-6 h-6" strokeWidth={2.2} />
            </div>
            <div className="w-[3px] h-4 bg-gradient-to-b from-cyan-500 to-slate-900 rounded-b-full -mt-0.5 shadow-sm" />
          </motion.div>

          {/* Ground shadow */}
          <motion.div
            animate={{
              scale: isDragging ? 0.6 : 1,
              opacity: isDragging ? 0.3 : 0.65,
            }}
            transition={{ duration: 0.2 }}
            className="w-4 h-1.5 rounded-full bg-slate-950/45 blur-[1.5px] -mt-0.5"
          />
        </div>
      </div>

      {/* Bottom Liquid Glass confirmation card right above Bottom Dock */}
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 20, scale: 0.96 }}
        transition={{ duration: 0.25, ease: [0.32, 0.72, 0, 1] }}
        className="fixed left-4 right-4 z-30 max-w-[360px] mx-auto"
        style={{ bottom: "calc(max(16px, env(safe-area-inset-bottom) + 10px) + 78px)" }}
      >
        <div className="liquid-glass-card rounded-[28px] p-4">
          <div className="flex items-start justify-between gap-2 mb-3">
            <div className="min-w-0">
              <p className="text-[14.5px] font-bold text-slate-950 leading-snug">
                Ubica el punto exacto en el mapa
              </p>
              <div className="flex items-center gap-1.5 mt-1 text-[12px] text-slate-600">
                <MapPin className="w-3.5 h-3.5 text-cyan-600 shrink-0" strokeWidth={2.2} />
                <span className="font-semibold text-slate-800 truncate">
                  {detectedDistrict.name}
                </span>
                <span className="text-slate-400">·</span>
                <span className="font-mono text-[11.5px]">
                  {lat.toFixed(4)}, {lng.toFixed(4)}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onCancel}
              className="h-10 rounded-full liquid-glass-well liquid-press flex items-center justify-center gap-1.5 text-[13.5px] font-bold text-slate-800"
            >
              <X className="w-4 h-4" strokeWidth={2.3} />
              Cancelar
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="h-10 rounded-full liquid-glass-cyan liquid-press flex items-center justify-center gap-1.5 text-[13.5px] font-bold text-slate-950"
            >
              <Check className="w-4 h-4" strokeWidth={2.5} />
              Marcar punto
            </button>
          </div>
        </div>
      </motion.div>
    </>
  );
}
