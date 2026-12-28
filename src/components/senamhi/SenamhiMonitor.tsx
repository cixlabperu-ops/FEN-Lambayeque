"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import "./clima-senamhi.css";
import {
  renderSenamhiClima,
  type SenamhiPayload,
} from "./clima-senamhi";

interface SenamhiMonitorProps {
  ubigeo?: string;
  distrito: string;
}

const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const VISIBILITY_REFRESH_MIN_GAP_MS = 4 * 60 * 1000;
const REFRESH_FOLLOWUP_DELAY_MS = 16 * 1000;

const DISTRICT_ALIASES: Record<string, string> = {
  "PUERTO ETEN": "ETEN PUERTO",
  "MESONES MURO": "MANUEL ANTONIO MESONES MURO",
};

function normalizeDistrict(name: string): string {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

export default function SenamhiMonitor({
  ubigeo,
  distrito,
}: SenamhiMonitorProps) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const [payload, setPayload] = useState<SenamhiPayload | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  const handleRetry = useCallback(() => {
    setLoadError(false);
    setIsLoading(true);
    setRetryToken((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    let lastFetchAt = 0;
    let followUpTimer: ReturnType<typeof setTimeout> | null = null;
    let didFollowUp = false;
    const controller = new AbortController();

    function clearFollowUp() {
      if (followUpTimer !== null) {
        clearTimeout(followUpTimer);
        followUpTimer = null;
      }
    }

    async function loadSenamhiData(isFollowUp = false) {
      clearFollowUp();
      lastFetchAt = Date.now();
      if (active && !payload) {
        setIsLoading(true);
      }
      try {
        const apiUrl = "/api/senamhi";
        let res = await fetch(apiUrl, { signal: controller.signal });
        let serverRefreshing = false;
        if (res.ok) {
          serverRefreshing = res.headers.get("X-Senamhi-Refreshing") === "1";
        } else {
          console.error(
            `[SenamhiMonitor] /api/senamhi respondió ${res.status}; usando respaldo local.`
          );
          res = await fetch("/data/senamhi_lambayeque_distritos.json", {
            signal: controller.signal,
          });
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as SenamhiPayload;
        if (active && json?.distritos) {
          setPayload(json);
          setLoadError(false);

          // Si el servidor indicó que disparó refresco en segundo plano (`after()`),
          // realiza como máximo 1 reconsulta silenciosa tras expirar el caché corto (15s).
          if (serverRefreshing && !isFollowUp && !didFollowUp) {
            didFollowUp = true;
            followUpTimer = setTimeout(() => {
              if (active) {
                loadSenamhiData(true);
              }
            }, REFRESH_FOLLOWUP_DELAY_MS);
          } else if (!serverRefreshing) {
            didFollowUp = false;
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error(
          "[SenamhiMonitor] Error al consultar /api/senamhi, intentando respaldo estático:",
          err
        );
        try {
          const fallback = await fetch(
            "/data/senamhi_lambayeque_distritos.json",
            { signal: controller.signal }
          );
          if (!fallback.ok) {
            throw new Error(`Fallback HTTP ${fallback.status}`);
          }
          const json = (await fallback.json()) as SenamhiPayload;
          if (active && json?.distritos) {
            setPayload(json);
            setLoadError(false);
          }
        } catch (fallbackErr) {
          if (controller.signal.aborted) return;
          console.error(
            "[SenamhiMonitor] Falló también el respaldo estático de SENAMHI:",
            fallbackErr
          );
          if (active) {
            setLoadError(true);
          }
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    loadSenamhiData();
    const timer = setInterval(() => loadSenamhiData(false), REFRESH_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastFetchAt >= VISIBILITY_REFRESH_MIN_GAP_MS
      ) {
        loadSenamhiData(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      clearFollowUp();
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryToken]);

  useEffect(() => {
    const slotEl = slotRef.current;
    if (!slotEl || !payload?.distritos) return;

    const normRaw = normalizeDistrict(distrito);
    const normTarget = DISTRICT_ALIASES[normRaw] ?? normRaw;

    const match = payload.distritos.find(
      (d) =>
        (ubigeo && d.ubigeo === String(ubigeo)) ||
        normalizeDistrict(d.distrito) === normTarget
    );

    if (match) {
      renderSenamhiClima(
        slotEl,
        match,
        payload.actualizado_en,
        payload.mapa_aviso_24h,
        payload.distritos,
        payload.mapa_lluvia_actual
      );
    } else {
      slotEl.innerHTML = "";
    }

    return () => {
      document
        .querySelectorAll(".senamhi-flip-backdrop")
        .forEach((el) => el.remove());
    };
  }, [payload, ubigeo, distrito]);

  if (isLoading && !payload) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="liquid-glass-amber rounded-[24px] p-4 space-y-3 animate-pulse"
      >
        <div className="flex items-center justify-between">
          <div className="h-4 w-36 rounded-full bg-slate-900/12" />
          <div className="h-4 w-20 rounded-full bg-slate-900/10" />
        </div>
        <div className="h-8 w-full rounded-full bg-slate-900/8" />
        <div className="grid grid-cols-2 gap-2.5">
          <div className="h-16 rounded-[18px] bg-white/55" />
          <div className="h-16 rounded-[18px] bg-white/55" />
        </div>
        <span className="sr-only">Cargando monitoreo SENAMHI...</span>
      </div>
    );
  }

  if (loadError && !payload) {
    return (
      <div
        role="alert"
        className="liquid-glass-amber rounded-[24px] p-4 text-center space-y-2.5"
      >
        <p className="text-[13.5px] font-semibold text-slate-900">
          No se pudieron cargar los datos de SENAMHI
        </p>
        <p className="text-[12px] font-light text-slate-700">
          Verifica tu conexión a internet e intenta nuevamente.
        </p>
        <button
          type="button"
          onClick={handleRetry}
          className="inline-flex items-center gap-1.5 h-9 px-4 rounded-full liquid-glass-cyan liquid-press text-[12.5px] font-semibold text-slate-950"
        >
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={2.2} />
          <span>Reintentar</span>
        </button>
      </div>
    );
  }

  return <div id="senamhi-slot" ref={slotRef} />;
}
