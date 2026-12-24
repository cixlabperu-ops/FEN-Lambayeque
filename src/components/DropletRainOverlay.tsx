"use client";

import { useEffect } from "react";
import { motion } from "framer-motion";

interface DropletRainOverlayProps {
  onDockSplash: () => void;
  onComplete: () => void;
}

interface RainDropSpec {
  id: number;
  leftPct: number;
  size: number;
  delay: number;
  duration: number;
  startY: string;
}

const SMALL_DROPS: RainDropSpec[] = [
  { id: 1, leftPct: 24, size: 22, delay: 0.14, duration: 0.72, startY: "36%" },
  { id: 2, leftPct: 38, size: 28, delay: 0.08, duration: 0.76, startY: "32%" },
  { id: 3, leftPct: 50, size: 32, delay: 0.04, duration: 0.7, startY: "34%" },
  { id: 4, leftPct: 62, size: 26, delay: 0.12, duration: 0.74, startY: "30%" },
  { id: 5, leftPct: 75, size: 20, delay: 0.18, duration: 0.78, startY: "38%" },
  { id: 6, leftPct: 31, size: 24, delay: 0.22, duration: 0.72, startY: "42%" },
  { id: 7, leftPct: 45, size: 20, delay: 0.25, duration: 0.68, startY: "44%" },
  { id: 8, leftPct: 57, size: 25, delay: 0.2, duration: 0.7, startY: "40%" },
  { id: 9, leftPct: 68, size: 22, delay: 0.28, duration: 0.74, startY: "45%" },
  { id: 10, leftPct: 41, size: 18, delay: 0.34, duration: 0.65, startY: "48%" },
  { id: 11, leftPct: 53, size: 21, delay: 0.32, duration: 0.68, startY: "46%" },
];

function GlossyDropletSvg({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={Math.round(size * 1.28)}
      viewBox="0 0 32 42"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      style={{ filter: "drop-shadow(0 6px 10px rgba(6, 182, 212, 0.35))" }}
    >
      <defs>
        <linearGradient id="dropGrad" x1="6" y1="4" x2="26" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#67e8f9" />
          <stop offset="55%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#0284c7" />
        </linearGradient>
      </defs>
      <path
        d="M16 2C16 2 3 17.5 3 26.5C3 33.9558 8.8203 40 16 40C23.1797 40 29 33.9558 29 26.5C29 17.5 16 2 16 2Z"
        fill="url(#dropGrad)"
        stroke="rgba(255,255,255,0.85)"
        strokeWidth="1.5"
      />
      {/* Specular liquid highlight */}
      <ellipse
        cx="11.5"
        cy="23"
        rx="2.6"
        ry="5.2"
        transform="rotate(-14 11.5 23)"
        fill="rgba(255,255,255,0.68)"
      />
    </svg>
  );
}

/**
 * Animación de envío (Mockup 2):
 * El botón enviar se transforma en una gota principal que cae verticalmente
 * y desata una cascada de gotas pequeñas cayendo hacia la barra inferior de comandos.
 */
export default function DropletRainOverlay({
  onDockSplash,
  onComplete,
}: DropletRainOverlayProps) {
  useEffect(() => {
    const splashTimer = setTimeout(() => {
      onDockSplash();
    }, 680);

    const endTimer = setTimeout(() => {
      onComplete();
    }, 1220);

    return () => {
      clearTimeout(splashTimer);
      clearTimeout(endTimer);
    };
  }, [onDockSplash, onComplete]);

  return (
    <div className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {/* Main Hero Droplet falling straight down into the bottom dock */}
      <motion.div
        initial={{ top: "58%", opacity: 1, scale: 0.85 }}
        animate={{ top: "89%", opacity: [1, 1, 0], scale: [1.15, 1, 0.55] }}
        transition={{ duration: 0.68, ease: [0.42, 0, 0.85, 0.6] }}
        className="absolute left-1/2 -translate-x-1/2"
      >
        <div className="w-12 h-12 rounded-full liquid-glass-cyan flex items-center justify-center shadow-[0_12px_28px_rgba(6,182,212,0.45)]">
          <GlossyDropletSvg size={22} />
        </div>
      </motion.div>

      {/* Cascade of smaller glossy water droplets raining toward bottom command bar */}
      {SMALL_DROPS.map((drop) => (
        <motion.div
          key={drop.id}
          initial={{
            top: drop.startY,
            left: `${drop.leftPct}%`,
            opacity: 0,
            scale: 0.4,
          }}
          animate={{
            top: "89%",
            opacity: [0, 0.95, 0.95, 0],
            scale: [0.5, 1, 0.95, 0.4],
          }}
          transition={{
            delay: drop.delay,
            duration: drop.duration,
            ease: [0.45, 0, 0.85, 0.65],
          }}
          className="absolute -translate-x-1/2"
        >
          <GlossyDropletSvg size={drop.size} />
        </motion.div>
      ))}
    </div>
  );
}
