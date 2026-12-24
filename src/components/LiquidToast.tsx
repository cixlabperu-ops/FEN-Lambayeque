"use client";

import { AnimatePresence, motion } from "framer-motion";
import { CheckCircle2, Info } from "lucide-react";

export interface ToastMessage {
  id: number;
  text: string;
  tone?: "success" | "info";
}

interface LiquidToastProps {
  toast: ToastMessage | null;
}

export default function LiquidToast({ toast }: LiquidToastProps) {
  return (
    <div className="pointer-events-none fixed left-4 right-4 top-0 pt-safe z-50 flex justify-center">
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: -18, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -14, scale: 0.96 }}
            transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
            className="liquid-glass-card rounded-full px-4 py-2.5 flex items-center gap-2.5 max-w-sm shadow-lg"
          >
            {toast.tone === "success" ? (
              <CheckCircle2
                className="w-4 h-4 text-emerald-600 shrink-0"
                strokeWidth={2.3}
              />
            ) : (
              <Info
                className="w-4 h-4 text-cyan-600 shrink-0"
                strokeWidth={2.3}
              />
            )}
            <span className="text-[13px] font-bold text-slate-900 leading-tight">
              {toast.text}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
