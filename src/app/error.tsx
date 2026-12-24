"use client";

import { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[FEN Lambayeque] Error no controlado en la aplicación:", error);
  }, [error]);

  return (
    <main className="h-[100dvh] w-screen bg-[#a1fcff] flex items-center justify-center p-5">
      <div
        role="alert"
        className="liquid-glass-card rounded-[30px] max-w-[360px] w-full p-6 text-center space-y-4"
      >
        <div className="w-12 h-12 rounded-2xl bg-amber-500/18 text-amber-800 mx-auto flex items-center justify-center">
          <AlertTriangle className="w-6 h-6" strokeWidth={2.2} />
        </div>

        <div className="space-y-1.5">
          <h1 className="type-heading text-[19px] font-bold text-slate-950">
            Ocurrió un problema inesperado
          </h1>
          <p className="text-[13px] font-light text-slate-700 leading-relaxed">
            La aplicación encontró un error temporal al mostrar esta vista. Puedes
            reintentar sin perder acceso a la plataforma.
          </p>
        </div>

        <button
          type="button"
          onClick={reset}
          className="w-full h-[44px] rounded-full liquid-glass-send liquid-press flex items-center justify-center gap-2 text-[14px] font-bold text-slate-950"
        >
          <RefreshCw className="w-4 h-4" strokeWidth={2.3} />
          <span>Reintentar</span>
        </button>
      </div>
    </main>
  );
}
