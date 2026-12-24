"use client";

import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface MapErrorBoundaryProps {
  children: React.ReactNode;
}

interface MapErrorBoundaryState {
  hasError: boolean;
  retryKey: number;
}

/**
 * Error Boundary dedicado al canvas WebGL de MapLibre.
 * Si el dispositivo pierde contexto WebGL o falla al inicializar el mapa,
 * la app sigue operativa (Clima, Bitácora e Información Legal siguen accesibles).
 */
export default class MapErrorBoundary extends React.Component<
  MapErrorBoundaryProps,
  MapErrorBoundaryState
> {
  constructor(props: MapErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, retryKey: 0 };
  }

  static getDerivedStateFromError(): Partial<MapErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[MapErrorBoundary] Error en el mapa interactivo:", error, info);
  }

  private handleRetry = () => {
    this.setState((prev) => ({
      hasError: false,
      retryKey: prev.retryKey + 1,
    }));
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="h-full w-full bg-slate-100 flex items-center justify-center p-6"
        >
          <div className="liquid-glass-card rounded-[28px] max-w-[340px] w-full p-5 text-center space-y-3.5">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/18 text-amber-800 mx-auto flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" strokeWidth={2.2} />
            </div>
            <div className="space-y-1">
              <h2 className="type-heading text-[16px] font-bold text-slate-950">
                El mapa no pudo cargarse
              </h2>
              <p className="text-[12.5px] font-light text-slate-600 leading-snug">
                Tu navegador tuvo un problema al iniciar los gráficos del mapa.
                Aún puedes consultar Clima y Bitácora desde la barra inferior.
              </p>
            </div>
            <button
              type="button"
              onClick={this.handleRetry}
              className="w-full h-[40px] rounded-full liquid-glass-send liquid-press flex items-center justify-center gap-2 text-[13.5px] font-bold text-slate-950"
            >
              <RefreshCw className="w-4 h-4" strokeWidth={2.3} />
              <span>Reintentar mapa</span>
            </button>
          </div>
        </div>
      );
    }

    return <React.Fragment key={this.state.retryKey}>{this.props.children}</React.Fragment>;
  }
}
