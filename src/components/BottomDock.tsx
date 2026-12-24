"use client";

import { motion } from "framer-motion";
import { Cloud, Layers, Plus } from "lucide-react";

export type AppTab = "map" | "bitacora";

interface BottomDockProps {
  activeTab: AppTab;
  layersOpen: boolean;
  isReporting: boolean;
  splashKey: number;
  onPressLayers: () => void;
  onPressAddReport: () => void;
  onPressBitacora: () => void;
}

const APPLE_SPRING = {
  type: "spring" as const,
  bounce: 0,
  duration: 0.36,
};

export default function BottomDock({
  activeTab,
  layersOpen,
  isReporting,
  splashKey,
  onPressLayers,
  onPressAddReport,
  onPressBitacora,
}: BottomDockProps) {
  const isMapTab = activeTab === "map" && !isReporting;
  const isBitacoraTab = activeTab === "bitacora" && !isReporting;

  return (
    <nav
      aria-label="Barra inferior de comandos"
      className="fixed left-4 right-4 bottom-dock-safe z-40 flex justify-center pointer-events-none"
    >
      <div
        key={splashKey > 0 ? `dock-${splashKey}` : "dock-static"}
        className={`pointer-events-auto liquid-glass-dock rounded-full h-[64px] p-[6px] grid grid-cols-3 items-center w-full max-w-[292px] ${
          splashKey > 0 ? "animate-dock-splash" : ""
        }`}
      >
        {/* Col 1: Capas (mathematically centered inside its own pill cell) */}
        <button
          type="button"
          onClick={onPressLayers}
          aria-label="Capas del mapa"
          aria-pressed={layersOpen}
          className="relative h-[52px] w-full rounded-full flex items-center justify-center liquid-press"
        >
          {isMapTab && (
            <motion.span
              layoutId="dock-active-pill"
              transition={APPLE_SPRING}
              className="absolute inset-0 rounded-full bg-slate-900/12 border border-white/55 shadow-[inset_0_1px_2px_rgba(255,255,255,0.65)]"
            />
          )}
          <Layers
            className={`relative z-10 w-[23px] h-[23px] transition-colors ${
              layersOpen ? "text-cyan-700" : "text-slate-950"
            }`}
            strokeWidth={2.2}
          />
        </button>

        {/* Col 2: Center Add Report (+) prominent cyan circle */}
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={onPressAddReport}
            aria-label="Agregar reporte de inundación"
            className={`relative w-[52px] h-[52px] rounded-full liquid-glass-cyan liquid-press flex items-center justify-center ${
              isReporting ? "ring-4 ring-cyan-300/60" : ""
            }`}
          >
            <motion.span
              animate={{ rotate: isReporting ? 45 : 0 }}
              transition={APPLE_SPRING}
              className="flex items-center justify-center"
            >
              <Plus
                className="w-[26px] h-[26px] text-slate-950"
                strokeWidth={2.6}
              />
            </motion.span>
          </button>
        </div>

        {/* Col 3: Clima / Bitácora & Elementos en riesgo (mathematically centered) */}
        <button
          type="button"
          onClick={onPressBitacora}
          aria-label="Resumen del distrito y bitácora de inundaciones"
          aria-pressed={isBitacoraTab}
          className="relative h-[52px] w-full rounded-full flex items-center justify-center liquid-press"
        >
          {isBitacoraTab && (
            <motion.span
              layoutId="dock-active-pill"
              transition={APPLE_SPRING}
              className="absolute inset-0 rounded-full bg-slate-900/14 border border-white/55 shadow-[inset_0_1px_2px_rgba(255,255,255,0.65)]"
            />
          )}
          <Cloud
            className="relative z-10 w-[24px] h-[24px] text-slate-950 fill-slate-950"
            strokeWidth={1.8}
          />
        </button>
      </div>
    </nav>
  );
}
