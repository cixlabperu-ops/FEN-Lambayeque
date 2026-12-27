"use client";

import { motion } from "framer-motion";
import { CloudRain, Layers, Plus } from "lucide-react";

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
        className={`pointer-events-auto liquid-glass-dock rounded-full h-[68px] p-[5px] grid grid-cols-3 gap-[4px] items-center w-full max-w-[312px] ${
          splashKey > 0 ? "animate-dock-splash" : ""
        }`}
      >
        {/* Col 1: Capas */}
        <button
          type="button"
          onClick={onPressLayers}
          aria-label="Capas del mapa"
          aria-pressed={layersOpen}
          className="relative h-[58px] w-full rounded-full flex flex-col items-center justify-center gap-[3px] liquid-press"
        >
          {isMapTab && (
            <motion.span
              layoutId="dock-active-pill"
              transition={APPLE_SPRING}
              className="absolute inset-0 rounded-full bg-slate-900/12 border border-white/55 shadow-[inset_0_1px_2px_rgba(255,255,255,0.65)]"
            />
          )}
          <Layers
            className={`relative z-10 w-[20px] h-[20px] transition-colors ${
              layersOpen ? "text-cyan-700" : "text-slate-950"
            }`}
            strokeWidth={2.2}
          />
          <span
            className={`relative z-10 text-[10.5px] font-bold leading-none tracking-[-0.01em] transition-colors ${
              layersOpen ? "text-cyan-800" : "text-slate-900"
            }`}
          >
            Capas
          </span>
        </button>

        {/* Col 2: Reportar (prominent cyan pill) */}
        <button
          type="button"
          onClick={onPressAddReport}
          aria-label="Reportar inundación"
          aria-pressed={isReporting}
          className={`relative h-[58px] w-full rounded-full liquid-glass-cyan liquid-press flex flex-col items-center justify-center gap-[3px] ${
            isReporting ? "ring-4 ring-cyan-300/60" : ""
          }`}
        >
          <motion.span
            animate={{ rotate: isReporting ? 45 : 0 }}
            transition={APPLE_SPRING}
            className="flex items-center justify-center"
          >
            <Plus
              className="w-[21px] h-[21px] text-slate-950"
              strokeWidth={2.7}
            />
          </motion.span>
          <span className="text-[10.5px] font-bold leading-none tracking-[-0.01em] text-slate-950">
            Reportar
          </span>
        </button>

        {/* Col 3: Lluvia (Clima SENAMHI & Bitácora) */}
        <button
          type="button"
          onClick={onPressBitacora}
          aria-label="Monitoreo de lluvia y bitácora del distrito"
          aria-pressed={isBitacoraTab}
          className="relative h-[58px] w-full rounded-full flex flex-col items-center justify-center gap-[3px] liquid-press"
        >
          {isBitacoraTab && (
            <motion.span
              layoutId="dock-active-pill"
              transition={APPLE_SPRING}
              className="absolute inset-0 rounded-full bg-slate-900/14 border border-white/55 shadow-[inset_0_1px_2px_rgba(255,255,255,0.65)]"
            />
          )}
          <CloudRain
            className="relative z-10 w-[20px] h-[20px] text-slate-950"
            strokeWidth={2.2}
          />
          <span className="relative z-10 text-[10.5px] font-bold leading-none tracking-[-0.01em] text-slate-900">
            Lluvia
          </span>
        </button>
      </div>
    </nav>
  );
}
